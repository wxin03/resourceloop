const express = require('express');
const path = require('path');
const db = require('./db');
const uploads = require('./uploads');
const CATEGORIES = require('./categories');
const { fitsWish } = require('./matching');

const TYPES = ['lend', 'sell', 'free'];
const CONDITIONS = ['Like new', 'Good', 'Well used'];
const BLOCKS = ['Blk 408', 'Blk 410', 'Blk 412', 'Blk 415', 'Blk 417'];
const POINTS = { list: 20, borrow: 10, return: 15, buy: 10, sell: 25, claim: 10, giveaway: 25, request: 5, help: 20, rescue: 15 };
const WANTS = ['any', 'borrow', 'buy', 'free'];
const COUNTDOWN_HOURS = [2, 24, 48, 72];
const TZ = process.env.APP_TZ || 'Asia/Singapore'; // due dates are calendar days in the estate's timezone
// wiping the database from a button is handy for demos, not for a real deployment
const CAN_RESET = process.env.ALLOW_RESET ? process.env.ALLOW_RESET === 'true' : process.env.NODE_ENV !== 'production';

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
// photo names are random UUIDs and never change, so browsers can cache them for a long time
app.use('/uploads', express.static(uploads.UPLOAD_DIR, { maxAge: '30d', immutable: true, fallthrough: false }));

// helpers
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
// express 4 doesn't catch rejected promises, so every async route goes through this
const route = fn => (req, res, next) => fn(req, res, next).catch(next);
const kgFor = cat => (CATEGORIES[cat] ? CATEGORIES[cat].kg : 1);
const bool = v => v === true || v === 'true' || v === 'on';

function idParam(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function currentUser(req, c = db) {
  const id = idParam(req.body?.userId ?? req.query.userId);
  const { rows } = id ? await c.query('SELECT id, name, block, points FROM users WHERE id = $1', [id]) : { rows: [] };
  if (!rows[0]) fail(401, 'Please sign in first.');
  return rows[0];
}

const addPoints = (c, userId, n) => c.query('UPDATE users SET points = points + $2 WHERE id = $1', [userId, n]);

function notify(c, userId, kind, text, { listingId = null, requestId = null } = {}) {
  return c.query('INSERT INTO notifications (user_id, kind, text, listing_id, request_id) VALUES ($1, $2, $3, $4, $5)',
    [userId, kind, text, listingId, requestId]);
}

async function record(c, kind, listing, userId, extra = {}) {
  const { rows } = await c.query(
    `INSERT INTO transactions (kind, listing_id, title, user_id, owner_id, amount, saved, kg, days, on_time, rescued)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [kind, listing.id, listing.title, userId, listing.owner_id, extra.amount || 0, extra.saved || 0, extra.kg || 0,
      extra.days ?? null, extra.onTime ?? null, !!extra.rescued]
  );
  return txJson(rows[0]);
}

const txJson = t => ({
  id: t.id, kind: t.kind, listingId: t.listing_id, requestId: t.request_id, title: t.title, userId: t.user_id,
  ownerId: t.owner_id, amount: t.amount, saved: t.saved, kg: t.kg, days: t.days, onTime: t.on_time, rescued: t.rescued, at: t.at
});

// listings come out of the database already shaped the way the frontend wants them
const LISTING_SELECT = `
  SELECT l.id, l.title, l.type, l.category, l.condition, l.description, l.price, l.new_price AS "newPrice",
    l.max_days AS "maxDays", l.owner_id AS "ownerId", l.status, l.borrower_id AS "borrowerId", l.due_date AS "dueDate",
    l.times_shared AS "timesShared", l.expires_at AS "expiresAt", l.plug, l.bulky, l.rescued, l.created_at AS "createdAt",
    o.name AS "ownerName", o.block, b.name AS "borrowerName",
    COALESCE((SELECT json_agg('/uploads/' || i.filename ORDER BY i.position, i.id)
              FROM listing_images i WHERE i.listing_id = l.id), '[]') AS photos
  FROM listings l
  JOIN users o ON o.id = l.owner_id
  LEFT JOIN users b ON b.id = l.borrower_id`;

function publicListing(l) {
  return {
    ...l,
    categoryName: CATEGORIES[l.category]?.name || l.category,
    savingVsNew: l.type === 'sell' ? Math.max(0, l.newPrice - l.price) : l.newPrice
  };
}

async function getListing(c, id) {
  const { rows } = await c.query(`${LISTING_SELECT} WHERE l.id = $1`, [id]);
  return rows[0] ? publicListing(rows[0]) : null;
}

// locks the row until the transaction ends, so two people can't borrow/buy the same thing at once
async function lockListing(c, id) {
  const { rows } = id ? await c.query('SELECT * FROM listings WHERE id = $1 FOR UPDATE', [id]) : { rows: [] };
  if (!rows[0] || rows[0].status === 'removed') fail(404, 'Listing not found.');
  return rows[0];
}

// links a listing to every open wish it fits, and tells both people. Returns how many matched.
async function matchWishes(c, listing, wishes) {
  let n = 0;
  for (const w of wishes) {
    if (!fitsWish(listing, w)) continue;
    const { rowCount } = await c.query('INSERT INTO wish_matches (request_id, listing_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [w.id, listing.id]);
    if (!rowCount) continue;
    n++;
    const ids = { listingId: listing.id, requestId: w.id };
    await notify(c, w.requesterId, 'match',
      `${listing.ownerName} (${listing.block}) just listed "${listing.title}", which matches your wish for "${w.title}".`, ids);
    await notify(c, listing.ownerId, 'wanted',
      `${w.requesterName} (${w.requesterBlock}) is looking for "${w.title}" and your "${listing.title}" fits.`, ids);
  }
  return n;
}

const OPEN_WISHES = `
  SELECT r.id, r.title, r.want, r.budget, r.status, r.requester_id AS "requesterId", u.name AS "requesterName", u.block AS "requesterBlock"
  FROM requests r JOIN users u ON u.id = r.requester_id WHERE r.status = 'open'`;

// countdown items nobody claimed in time. Row locks make this safe if two requests run it together.
app.use('/api', route(async (req, res, next) => {
  await db.query(`
    WITH gone AS (
      UPDATE listings SET status = 'expired'
      WHERE status = 'available' AND expires_at IS NOT NULL AND expires_at <= now()
      RETURNING id, owner_id, title
    )
    INSERT INTO notifications (user_id, kind, text, listing_id)
    SELECT owner_id, 'expired', 'Nobody claimed your "' || title || '" in time. Here''s how to get rid of it properly.', id FROM gone`);
  next();
}));

// meta & auth
app.get('/api/meta', (req, res) => {
  res.json({ categories: CATEGORIES, types: TYPES, wants: WANTS, conditions: CONDITIONS, blocks: BLOCKS, points: POINTS,
    countdownHours: COUNTDOWN_HOURS, maxPhotos: uploads.MAX_FILES, canReset: CAN_RESET });
});

app.get('/api/health', route(async (req, res) => {
  await db.query('SELECT 1');
  res.json({ ok: true });
}));

app.get('/api/notifications', route(async (req, res) => {
  const user = await currentUser(req);
  const { rows } = await db.query(
    `SELECT id, user_id AS "userId", kind, text, read, listing_id AS "listingId", request_id AS "requestId", at
     FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 30`, [user.id]);
  res.json(rows);
}));

app.post('/api/notifications/read', route(async (req, res) => {
  const user = await currentUser(req);
  await db.query('UPDATE notifications SET read = true WHERE user_id = $1 AND NOT read', [user.id]);
  res.json({ ok: true });
}));

app.get('/api/users', route(async (req, res) => {
  const { rows } = await db.query('SELECT id, name, block, points FROM users ORDER BY id');
  res.json(rows);
}));

// no passwords yet: same name + block is the same person, otherwise a new account
app.post('/api/login', route(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 30);
  const block = String(req.body.block || '');
  if (!name) fail(400, 'Name is required.');
  if (!BLOCKS.includes(block)) fail(400, 'Choose a valid block.');
  // the no-op update makes RETURNING give us the existing row on a conflict
  const { rows } = await db.query(
    `INSERT INTO users (name, block) VALUES ($1, $2)
     ON CONFLICT (lower(name), block) DO UPDATE SET name = users.name
     RETURNING id, name, block, points`, [name, block]);
  res.json(rows[0]);
}));

// listings
const SORTS = {
  newest: 'l.created_at DESC',
  cheapest: 'l.price ASC',
  saving: "(CASE WHEN l.type = 'sell' THEN GREATEST(l.new_price - l.price, 0) ELSE l.new_price END) DESC",
  popular: 'l.times_shared DESC'
};

app.get('/api/listings', route(async (req, res) => {
  const { type, category, q, available, sort, ownerId } = req.query;
  const where = ["l.status NOT IN ('removed', 'expired')"];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', '$' + params.length)); };
  if (TYPES.includes(type)) add('l.type = ?', type);
  if (CATEGORIES[category]) add('l.category = ?', category);
  if (idParam(ownerId)) add('l.owner_id = ?', idParam(ownerId));
  if (available === 'true') where.push("l.status = 'available'");
  if (q) add("(position(lower(?) in lower(l.title || ' ' || l.description)) > 0)", String(q).slice(0, 100));

  // anything about to be binned goes to the top, soonest first
  const { rows } = await db.query(`${LISTING_SELECT}
    WHERE ${where.join(' AND ')}
    ORDER BY (l.status = 'available' AND l.expires_at IS NOT NULL) DESC, l.expires_at ASC NULLS LAST,
      ${SORTS[sort] || SORTS.newest}, l.id DESC`, params);
  res.json(rows.map(publicListing));
}));

app.get('/api/listings/:id', route(async (req, res) => {
  const id = idParam(req.params.id);
  const l = id && await getListing(db, id);
  if (!l || l.status === 'removed') fail(404, 'Listing not found.');
  res.json(l);
}));

// writes photos to disk inside the transaction; if anything later fails they get deleted again
async function attachPhotos(c, listingId, files, saved, startAt = 0) {
  for (const [i, f] of files.entries()) {
    const name = await uploads.save(f);
    saved.push(name);
    await c.query('INSERT INTO listing_images (listing_id, filename, position) VALUES ($1, $2, $3)', [listingId, name, startAt + i]);
  }
}

async function withPhotoCleanup(saved, fn) {
  try {
    return await fn();
  } catch (err) {
    await Promise.all(saved.map(uploads.remove));
    throw err;
  }
}

// accepts JSON or multipart/form-data (when photos are attached)
app.post('/api/listings', uploads.parse.array('photos', uploads.MAX_FILES), route(async (req, res) => {
  const b = req.body;
  const files = req.files || [];
  const title = String(b.title || '').trim().slice(0, 60);
  const type = String(b.type || '');
  const category = String(b.category || '');
  const newPrice = Number(b.newPrice);
  const price = type === 'sell' ? Number(b.price) : 0;
  const maxDays = type === 'lend' ? Math.min(Math.max(Number(b.maxDays) || 7, 1), 14) : null;
  const hours = Number(b.hours) || 0;

  if (!title) fail(400, 'Title is required.');
  if (!TYPES.includes(type)) fail(400, 'Type must be lend, sell or free.');
  if (hours && (type !== 'free' || !COUNTDOWN_HOURS.includes(hours))) fail(400, 'Countdowns are only for giveaways (2, 24, 48 or 72 hours).');
  if (!CATEGORIES[category]) fail(400, 'Unknown category.');
  if (!(newPrice > 0 && newPrice <= 10000)) fail(400, 'Price-if-new must be between 1 and 10000.');
  if (type === 'sell' && !(price > 0 && price < newPrice)) fail(400, 'Selling price must be above 0 and below the new price.');
  const badPhoto = uploads.check(files);
  if (badPhoto) fail(400, badPhoto);

  const saved = [];
  const result = await withPhotoCleanup(saved, () => db.tx(async c => {
    const user = await currentUser(req, c);
    const { rows: [row] } = await c.query(
      `INSERT INTO listings (owner_id, title, type, category, condition, description, price, new_price, max_days, expires_at, plug, bulky)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10::int > 0 THEN now() + make_interval(hours => $10::int) END, $11, $12)
       RETURNING *`,
      [user.id, title, type, category, CONDITIONS.includes(b.condition) ? b.condition : 'Good',
        String(b.description || '').trim().slice(0, 300), price, newPrice, maxDays, hours, hours ? bool(b.plug) : false, hours ? bool(b.bulky) : false]
    );
    await attachPhotos(c, row.id, files, saved);
    await addPoints(c, user.id, POINTS.list);
    await record(c, 'list', row, user.id);

    if (hours) {
      const when = hours < 24 ? `${hours} hours` : `${hours / 24} day${hours > 24 ? 's' : ''}`;
      await c.query(
        `INSERT INTO notifications (user_id, kind, text, listing_id) SELECT id, 'leaving', $2, $3 FROM users WHERE id <> $1`,
        [user.id, `${user.name} (${user.block}) is clearing out "${title}". It goes in the bin in ${when} unless someone claims it.`, row.id]);
    }
    const listing = await getListing(c, row.id);
    const { rows: wishes } = await c.query(OPEN_WISHES);
    const matchedWishes = await matchWishes(c, listing, wishes);
    return { ...listing, matchedWishes };
  }));
  res.status(201).json(result);
}));

// add more photos to something already listed
app.post('/api/listings/:id/photos', uploads.parse.array('photos', uploads.MAX_FILES), route(async (req, res) => {
  const files = req.files || [];
  if (!files.length) fail(400, 'Choose at least one photo.');
  const badPhoto = uploads.check(files);
  if (badPhoto) fail(400, badPhoto);

  const saved = [];
  const listing = await withPhotoCleanup(saved, () => db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    if (l.owner_id !== user.id) fail(403, 'Only the owner can add photos.');
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM listing_images WHERE listing_id = $1', [l.id]);
    if (n + files.length > uploads.MAX_FILES) fail(400, `A listing can have up to ${uploads.MAX_FILES} photos (this one has ${n}).`);
    await attachPhotos(c, l.id, files, saved, n);
    return getListing(c, l.id);
  }));
  res.status(201).json(listing);
}));

// owner gives a countdown item more time
app.post('/api/listings/:id/extend', route(async (req, res) => {
  const listing = await db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    if (!l.expires_at) fail(404, 'Listing not found.');
    if (l.owner_id !== user.id) fail(403, 'Only the owner can do that.');
    if (!['available', 'expired'].includes(l.status)) fail(409, 'This item has already gone.');
    await c.query(
      `UPDATE listings SET status = 'available', expires_at = GREATEST(now(), expires_at) + interval '24 hours' WHERE id = $1`, [l.id]);
    return getListing(c, l.id);
  });
  res.json(listing);
}));

app.delete('/api/listings/:id', route(async (req, res) => {
  await db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    if (l.owner_id !== user.id) fail(403, 'Only the owner can remove this listing.');
    if (l.status === 'on_loan') fail(409, 'Item is on loan. Wait until it is returned.');
    await c.query("UPDATE listings SET status = 'removed' WHERE id = $1", [l.id]);
  });
  res.json({ ok: true });
}));

// actions: borrow / return / buy / claim
app.post('/api/listings/:id/borrow', route(async (req, res) => {
  const result = await db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    if (l.type !== 'lend') fail(400, 'This item is not for lending.');
    if (l.status !== 'available') fail(409, 'Someone is already borrowing this.');
    if (l.owner_id === user.id) fail(400, 'You cannot borrow your own item.');
    const days = Math.min(Math.max(Number(req.body.days) || 1, 1), l.max_days || 7);

    await c.query(
      `UPDATE listings SET status = 'on_loan', borrower_id = $2, due_date = (now() AT TIME ZONE $4)::date + $3::int,
         times_shared = times_shared + 1 WHERE id = $1`, [l.id, user.id, days, TZ]);
    await addPoints(c, user.id, POINTS.borrow);
    const transaction = await record(c, 'borrow', l, user.id, { saved: l.new_price, kg: kgFor(l.category), days });
    return { listing: await getListing(c, l.id), transaction };
  });
  res.json(result);
}));

app.post('/api/listings/:id/return', route(async (req, res) => {
  const result = await db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    if (l.status !== 'on_loan') fail(409, 'This item is not on loan.');
    if (l.borrower_id !== user.id && l.owner_id !== user.id) fail(403, 'Only the borrower or owner can mark it returned.');

    const { rows: [{ onTime }] } = await c.query('SELECT (now() AT TIME ZONE $2)::date <= $1::date AS "onTime"', [l.due_date, TZ]);
    if (onTime) await addPoints(c, l.borrower_id, POINTS.return);
    await addPoints(c, l.owner_id, POINTS.return);
    const transaction = await record(c, 'return', l, l.borrower_id, { onTime });
    await c.query("UPDATE listings SET status = 'available', borrower_id = NULL, due_date = NULL WHERE id = $1", [l.id]);
    return { listing: await getListing(c, l.id), transaction };
  });
  res.json(result);
}));

async function transfer(req, res, kind) {
  const result = await db.tx(async c => {
    const user = await currentUser(req, c);
    const l = await lockListing(c, idParam(req.params.id));
    const expected = kind === 'buy' ? 'sell' : 'free';
    if (l.type !== expected) fail(400, kind === 'buy' ? 'This item is not for sale.' : 'This item is not a giveaway.');
    if (l.status !== 'available') fail(409, 'This item has already gone.');
    if (l.owner_id === user.id) fail(400, 'This is your own listing.');

    const rescued = !!l.expires_at;
    await c.query(
      "UPDATE listings SET status = 'sold', borrower_id = $2, times_shared = times_shared + 1, rescued = $3 WHERE id = $1",
      [l.id, user.id, rescued]);
    await addPoints(c, user.id, (kind === 'buy' ? POINTS.buy : POINTS.claim) + (rescued ? POINTS.rescue : 0));
    await addPoints(c, l.owner_id, kind === 'buy' ? POINTS.sell : POINTS.giveaway);
    if (rescued) {
      await notify(c, l.owner_id, 'rescued', `Rescued! ${user.name} (${user.block}) is taking your "${l.title}", so it won't go in the bin.`, { listingId: l.id });
    }
    const transaction = await record(c, kind, l, user.id, {
      amount: l.price, saved: Math.max(0, l.new_price - l.price), kg: kgFor(l.category), rescued
    });
    return { listing: await getListing(c, l.id), transaction };
  });
  res.json(result);
}
app.post('/api/listings/:id/buy', route((req, res) => transfer(req, res, 'buy')));
app.post('/api/listings/:id/claim', route((req, res) => transfer(req, res, 'claim')));

// wishlist
const REQUEST_SELECT = `
  SELECT r.id, r.title, r.category, r.want, r.budget, r.needed_by AS "neededBy", r.description,
    r.requester_id AS "requesterId", r.status, r.helper_id AS "helperId", r.created_at AS "createdAt",
    u.name AS "requesterName", u.block, h.name AS "helperName",
    COALESCE((SELECT json_agg(json_build_object('userId', o.user_id, 'message', o.message, 'at', o.at, 'name', ou.name, 'block', ou.block) ORDER BY o.at)
              FROM offers o JOIN users ou ON ou.id = o.user_id WHERE o.request_id = r.id), '[]') AS offers,
    ARRAY(SELECT m.listing_id FROM wish_matches m JOIN listings ml ON ml.id = m.listing_id
          WHERE m.request_id = r.id AND ml.status = 'available' ORDER BY m.listing_id) AS "matchIds"
  FROM requests r
  JOIN users u ON u.id = r.requester_id
  LEFT JOIN users h ON h.id = r.helper_id`;

// swaps each request's matchIds for the full listings, with one query for the whole page
async function withMatches(c, rows) {
  const ids = [...new Set(rows.flatMap(r => r.matchIds))];
  const { rows: found } = ids.length ? await c.query(`${LISTING_SELECT} WHERE l.id = ANY($1)`, [ids]) : { rows: [] };
  const byId = new Map(found.map(l => [l.id, publicListing(l)]));
  return rows.map(({ matchIds, ...r }) => ({
    ...r,
    categoryName: CATEGORIES[r.category]?.name || r.category,
    matches: matchIds.map(id => byId.get(id)).filter(Boolean)
  }));
}

async function getRequest(c, id) {
  const { rows } = await c.query(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  return rows[0] ? (await withMatches(c, rows))[0] : null;
}

async function lockRequest(c, id) {
  const { rows } = id ? await c.query('SELECT * FROM requests WHERE id = $1 FOR UPDATE', [id]) : { rows: [] };
  if (!rows[0] || rows[0].status === 'closed') fail(404, 'Request not found.');
  return rows[0];
}

app.get('/api/requests', route(async (req, res) => {
  const { category, q, open, requesterId } = req.query;
  const where = ["r.status <> 'closed'"];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', '$' + params.length)); };
  if (CATEGORIES[category]) add('r.category = ?', category);
  if (idParam(requesterId)) add('r.requester_id = ?', idParam(requesterId));
  if (open === 'true') where.push("r.status = 'open'");
  if (q) add("(position(lower(?) in lower(r.title || ' ' || r.description)) > 0)", String(q).slice(0, 100));
  const { rows } = await db.query(`${REQUEST_SELECT} WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC`, params);
  res.json(await withMatches(db, rows));
}));

app.post('/api/requests', route(async (req, res) => {
  const b = req.body;
  const title = String(b.title || '').trim().slice(0, 60);
  const category = String(b.category || '');
  const want = WANTS.includes(b.want) ? b.want : 'any';
  const budget = want === 'buy' || want === 'any' ? Math.max(0, Number(b.budget) || 0) : 0;
  const neededBy = /^\d{4}-\d{2}-\d{2}$/.test(String(b.neededBy || '')) ? b.neededBy : null;

  if (!title) fail(400, 'Tell neighbours what you are looking for.');
  if (!CATEGORIES[category]) fail(400, 'Unknown category.');
  if (budget > 10000) fail(400, 'Budget must be 10000 or less.');

  const request = await db.tx(async c => {
    const user = await currentUser(req, c);
    // lock the user row so two quick submits can't both slip under the limit
    await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const { rows: [{ n }] } = await c.query("SELECT count(*)::int AS n FROM requests WHERE requester_id = $1 AND status = 'open'", [user.id]);
    if (n >= 10) fail(409, 'You already have 10 open requests. Close one first.');

    const { rows: [r] } = await c.query(
      `INSERT INTO requests (requester_id, title, category, want, budget, needed_by, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [user.id, title, category, want, budget, neededBy, String(b.description || '').trim().slice(0, 300)]);
    await addPoints(c, user.id, POINTS.request);

    // check what's already listed, in case the thing they want is up right now
    const wish = { id: r.id, title, want, budget, status: 'open', requesterId: user.id, requesterName: user.name, requesterBlock: user.block };
    const { rows: listings } = await c.query(`${LISTING_SELECT} WHERE l.status = 'available' AND l.owner_id <> $1`, [user.id]);
    for (const l of listings) await matchWishes(c, publicListing(l), [wish]);
    return getRequest(c, r.id);
  });
  res.status(201).json(request);
}));

// someone offers to help
app.post('/api/requests/:id/offer', route(async (req, res) => {
  const message = String(req.body.message || '').trim().slice(0, 200);
  const request = await db.tx(async c => {
    const user = await currentUser(req, c);
    const r = await lockRequest(c, idParam(req.params.id));
    if (r.status !== 'open') fail(409, 'This request has already been fulfilled.');
    if (r.requester_id === user.id) fail(400, 'You cannot answer your own request.');
    if (!message) fail(400, 'Add a short message, e.g. "I can lend mine this weekend".');
    const { rowCount } = await c.query(
      'INSERT INTO offers (request_id, user_id, message) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [r.id, user.id, message]);
    if (!rowCount) fail(409, 'You have already offered to help.');
    await notify(c, r.requester_id, 'offer', `${user.name} (${user.block}) offered to help with "${r.title}": ${message}`, { requestId: r.id });
    return getRequest(c, r.id);
  });
  res.json(request);
}));

// requester picks one offer, helper gets the points
app.post('/api/requests/:id/accept', route(async (req, res) => {
  const request = await db.tx(async c => {
    const user = await currentUser(req, c);
    const r = await lockRequest(c, idParam(req.params.id));
    if (r.requester_id !== user.id) fail(403, 'Only the person who asked can accept an offer.');
    if (r.status !== 'open') fail(409, 'This request has already been fulfilled.');
    const helperId = idParam(req.body.helperId);
    const { rowCount } = helperId ? await c.query('SELECT 1 FROM offers WHERE request_id = $1 AND user_id = $2', [r.id, helperId]) : { rowCount: 0 };
    if (!rowCount) fail(400, 'That neighbour has not offered to help.');

    await c.query("UPDATE requests SET status = 'fulfilled', helper_id = $2 WHERE id = $1", [r.id, helperId]);
    await addPoints(c, helperId, POINTS.help);
    await c.query('INSERT INTO transactions (kind, request_id, title, user_id, owner_id) VALUES ($1, $2, $3, $4, $5)',
      ['help', r.id, r.title, user.id, helperId]);
    await notify(c, helperId, 'accepted', `${user.name} accepted your offer for "${r.title}". +${POINTS.help} pts`, { requestId: r.id });
    return getRequest(c, r.id);
  });
  res.json(request);
}));

// requester closes their own request
app.delete('/api/requests/:id', route(async (req, res) => {
  await db.tx(async c => {
    const user = await currentUser(req, c);
    const r = await lockRequest(c, idParam(req.params.id));
    if (r.requester_id !== user.id) fail(403, 'Only the person who asked can close this request.');
    await c.query("UPDATE requests SET status = 'closed' WHERE id = $1", [r.id]);
  });
  res.json({ ok: true });
}));

// stats
app.get('/api/stats', route(async (req, res) => {
  const [totals, blocks, top] = await Promise.all([
    db.query(`
      SELECT COALESCE(b.reuses, 0) + i.n AS reuses, COALESCE(b.saved, 0) + i.saved AS saved,
        round(COALESCE(b.kg, 0) + i.kg, 1) AS kg,
        (SELECT count(*)::int FROM listings WHERE status <> 'removed') AS listings,
        (SELECT count(*)::int FROM requests WHERE status = 'open') AS "openRequests",
        (SELECT count(*)::int FROM listings WHERE rescued) AS rescued
      FROM (SELECT count(*)::int AS n, COALESCE(sum(saved), 0) AS saved, COALESCE(sum(kg), 0) AS kg
            FROM transactions WHERE kind IN ('borrow', 'buy', 'claim')) i
      LEFT JOIN baseline b ON true`),
    db.query('SELECT block, sum(points)::int AS points FROM users GROUP BY block'),
    db.query('SELECT name, block, points FROM users ORDER BY points DESC, id LIMIT 5')
  ]);
  const byBlock = new Map(blocks.rows.map(r => [r.block, r.points]));
  const leaderboard = BLOCKS.map(block => ({ block, points: byBlock.get(block) || 0 })).sort((a, b) => b.points - a.points);
  res.json({ totals: totals.rows[0], leaderboard, topUsers: top.rows });
}));

app.get('/api/users/:id/activity', route(async (req, res) => {
  const id = idParam(req.params.id);
  const { rows: [user] } = id ? await db.query('SELECT id, name, block, points FROM users WHERE id = $1', [id]) : { rows: [] };
  if (!user) fail(404, 'User not found.');

  const [mine, borrowing, history, impact] = await Promise.all([
    db.query(`${LISTING_SELECT} WHERE l.owner_id = $1 AND l.status <> 'removed' ORDER BY l.created_at DESC`, [id]),
    db.query(`${LISTING_SELECT} WHERE l.status = 'on_loan' AND l.borrower_id = $1 ORDER BY l.due_date`, [id]),
    db.query('SELECT * FROM transactions WHERE user_id = $1 OR owner_id = $1 ORDER BY at DESC, id DESC LIMIT 30', [id]),
    db.query(`
      SELECT COALESCE(sum(saved) FILTER (WHERE user_id = $1 AND kind IN ('borrow', 'buy', 'claim')), 0) AS saved,
        round(COALESCE(sum(kg) FILTER (WHERE user_id = $1 AND kind IN ('borrow', 'buy', 'claim')), 0), 1) AS kg,
        COALESCE(sum(amount) FILTER (WHERE owner_id = $1 AND kind = 'buy'), 0) AS earned
      FROM transactions WHERE user_id = $1 OR owner_id = $1`, [id])
  ]);
  res.json({
    user,
    impact: impact.rows[0],
    mine: mine.rows.map(publicListing),
    borrowing: borrowing.rows.map(publicListing),
    history: history.rows.map(txJson)
  });
}));

app.post('/api/reset', route(async (req, res) => {
  if (!CAN_RESET) fail(403, 'Reset is turned off on this server.');
  await require('./seed').reset();
  res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown endpoint.' }));

// errors
app.use(uploads.errorHandler);
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  if (err.status === 404 || err.statusCode === 404) return res.status(404).end(); // missing photo
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side.' });
});

module.exports = app;
