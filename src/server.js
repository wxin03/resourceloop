const express = require('express');
const path = require('path');
const store = require('./db');
const CATEGORIES = require('./categories');

const PORT = process.env.PORT || 3000;
const TYPES = ['lend', 'sell', 'free'];
const CONDITIONS = ['Like new', 'Good', 'Well used'];
const BLOCKS = ['Blk 408', 'Blk 410', 'Blk 412', 'Blk 415', 'Blk 417'];
const POINTS = { list: 20, borrow: 10, return: 15, buy: 10, sell: 25, claim: 10, giveaway: 25, request: 5, help: 20, rescue: 15 };
const WANTS = ['any', 'borrow', 'buy', 'free'];
const COUNTDOWN_HOURS = [2, 24, 48, 72];

store.load();
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// helpers
const db = () => store.get();
const findUser = id => db().users.find(u => u.id === Number(id));
const findListing = id => db().listings.find(l => l.id === Number(id));
const kgFor = cat => (CATEGORIES[cat] ? CATEGORIES[cat].kg : 1);

function fail(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireUser(req, res) {
  const user = findUser(req.body.userId ?? req.query.userId);
  if (!user) { fail(res, 401, 'Please sign in first.'); return null; }
  return user;
}

function addPoints(user, n) { user.points += n; }

function record(kind, listing, user, extra = {}) {
  const tx = {
    id: store.nextId(), kind, listingId: listing.id, title: listing.title,
    userId: user.id, ownerId: listing.ownerId,
    amount: 0, saved: 0, kg: 0, at: new Date().toISOString(), ...extra
  };
  db().transactions.push(tx);
  return tx;
}

function publicListing(l) {
  const owner = findUser(l.ownerId);
  const borrower = l.borrowerId ? findUser(l.borrowerId) : null;
  return {
    ...l,
    categoryName: CATEGORIES[l.category]?.name || l.category,
    ownerName: owner ? owner.name : 'Unknown',
    block: owner ? owner.block : '',
    borrowerName: borrower ? borrower.name : null,
    savingVsNew: l.type === 'sell' ? Math.max(0, l.newPrice - l.price) : l.newPrice
  };
}

function addDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function notify(userId, kind, text, extra = {}) {
  db().notifications.push({ id: store.nextId(), userId, kind, text, read: false, at: new Date().toISOString(), ...extra });
}

// countdown items that nobody claimed in time
function expireCountdowns() {
  const now = new Date().toISOString();
  let changed = false;
  for (const l of db().listings) {
    if (l.status === 'available' && l.expiresAt && l.expiresAt <= now) {
      l.status = 'expired';
      notify(l.ownerId, 'expired', `Nobody claimed your "${l.title}" in time. Here's how to get rid of it properly.`, { listingId: l.id });
      changed = true;
    }
  }
  if (changed) store.save();
}

// wishlist matching
const STOP = new Set(['the', 'and', 'for', 'with', 'set', 'old', 'new', 'used', 'pair', 'some', 'any', 'one', 'need', 'needed',
  'looking', 'want', 'wanted', 'kids', 'size', 'good', 'free', 'from', 'this', 'that', 'like', 'big', 'small', 'party']);

function words(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length >= 3 && !STOP.has(w))
    .map(w => w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
}

function sameThing(a, b) {
  const wa = words(a), wb = words(b);
  return wa.some(x => wb.some(y => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)))));
}

function fitsWish(listing, r) {
  if (listing.status !== 'available' || r.status !== 'open' || listing.ownerId === r.requesterId) return false;
  if (!sameThing(listing.title, r.title)) return false;
  const priceOk = !r.budget || listing.price <= r.budget;
  if (r.want === 'borrow') return listing.type === 'lend';
  if (r.want === 'free') return listing.type === 'free';
  if (r.want === 'buy') return listing.type === 'sell' && priceOk;
  return listing.type !== 'sell' || priceOk;
}

function linkMatch(listing, r) {
  if (r.matches.includes(listing.id)) return;
  r.matches.push(listing.id);
  const owner = findUser(listing.ownerId), requester = findUser(r.requesterId);
  notify(r.requesterId, 'match', `${owner?.name || 'A neighbour'} (${owner?.block || ''}) just listed "${listing.title}", which matches your wish for "${r.title}".`,
    { listingId: listing.id, requestId: r.id });
  notify(listing.ownerId, 'wanted', `${requester?.name || 'A neighbour'} (${requester?.block || ''}) is looking for "${r.title}" and your "${listing.title}" fits.`,
    { listingId: listing.id, requestId: r.id });
}

app.use('/api', (req, res, next) => { expireCountdowns(); next(); });

// meta & auth
app.get('/api/meta', (req, res) => {
  res.json({ categories: CATEGORIES, types: TYPES, wants: WANTS, conditions: CONDITIONS, blocks: BLOCKS, points: POINTS, countdownHours: COUNTDOWN_HOURS });
});

app.get('/api/notifications', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const list = db().notifications.filter(n => n.userId === user.id).sort((a, b) => b.id - a.id).slice(0, 30);
  res.json(list);
});

app.post('/api/notifications/read', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  db().notifications.forEach(n => { if (n.userId === user.id) n.read = true; });
  store.save();
  res.json({ ok: true });
});

app.get('/api/users', (req, res) => {
  res.json(db().users.map(({ id, name, block, points }) => ({ id, name, block, points })));
});

// no passwords yet - match on name + block, otherwise create a new user
app.post('/api/login', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 30);
  const block = String(req.body.block || '');
  if (!name) return fail(res, 400, 'Name is required.');
  if (!BLOCKS.includes(block)) return fail(res, 400, 'Choose a valid block.');
  let user = db().users.find(u => u.name.toLowerCase() === name.toLowerCase() && u.block === block);
  if (!user) {
    user = { id: store.nextId(), name, block, points: 0 };
    db().users.push(user);
    store.save();
  }
  res.json(user);
});

// listings
app.get('/api/listings', (req, res) => {
  const { type, category, q, available, sort, ownerId } = req.query;
  let list = db().listings.filter(l => l.status !== 'removed' && l.status !== 'expired');
  if (type && TYPES.includes(type)) list = list.filter(l => l.type === type);
  if (category && CATEGORIES[category]) list = list.filter(l => l.category === category);
  if (ownerId) list = list.filter(l => l.ownerId === Number(ownerId));
  if (available === 'true') list = list.filter(l => l.status === 'available');
  if (q) {
    const s = String(q).toLowerCase();
    list = list.filter(l => l.title.toLowerCase().includes(s) || l.description.toLowerCase().includes(s));
  }
  const sorters = {
    newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
    cheapest: (a, b) => a.price - b.price,
    saving: (a, b) => publicListing(b).savingVsNew - publicListing(a).savingVsNew,
    popular: (a, b) => b.timesShared - a.timesShared
  };
  list.sort(sorters[sort] || sorters.newest);
  // anything about to be binned goes to the top, soonest first
  const leaving = list.filter(l => l.status === 'available' && l.expiresAt).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  list = [...leaving, ...list.filter(l => !leaving.includes(l))];
  res.json(list.map(publicListing));
});

app.get('/api/listings/:id', (req, res) => {
  const l = findListing(req.params.id);
  if (!l || l.status === 'removed') return fail(res, 404, 'Listing not found.');
  res.json(publicListing(l));
});

app.post('/api/listings', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const b = req.body;
  const title = String(b.title || '').trim().slice(0, 60);
  const type = String(b.type || '');
  const category = String(b.category || '');
  const newPrice = Number(b.newPrice);
  const price = type === 'sell' ? Number(b.price) : 0;
  const maxDays = type === 'lend' ? Number(b.maxDays) || 7 : null;
  const hours = Number(b.hours) || 0;

  if (!title) return fail(res, 400, 'Title is required.');
  if (hours && (type !== 'free' || !COUNTDOWN_HOURS.includes(hours))) return fail(res, 400, 'Countdowns are only for giveaways (2, 24, 48 or 72 hours).');
  if (!TYPES.includes(type)) return fail(res, 400, 'Type must be lend, sell or free.');
  if (!CATEGORIES[category]) return fail(res, 400, 'Unknown category.');
  if (!(newPrice > 0 && newPrice <= 10000)) return fail(res, 400, 'Price-if-new must be between 1 and 10000.');
  if (type === 'sell' && !(price > 0 && price < newPrice)) return fail(res, 400, 'Selling price must be above 0 and below the new price.');

  const listing = {
    id: store.nextId(), title, type, category,
    condition: CONDITIONS.includes(b.condition) ? b.condition : 'Good',
    description: String(b.description || '').trim().slice(0, 300),
    price, newPrice, maxDays, ownerId: user.id,
    status: 'available', borrowerId: null, dueDate: null,
    timesShared: 0, createdAt: new Date().toISOString()
  };
  if (hours) {
    listing.expiresAt = new Date(Date.now() + hours * 3600e3).toISOString();
    listing.plug = !!b.plug;
    listing.bulky = !!b.bulky;
  }
  db().listings.push(listing);
  addPoints(user, POINTS.list);
  record('list', listing, user);

  if (hours) {
    const when = hours < 24 ? `${hours} hours` : `${hours / 24} day${hours > 24 ? 's' : ''}`;
    db().users.filter(u => u.id !== user.id).forEach(u =>
      notify(u.id, 'leaving', `${user.name} (${user.block}) is clearing out "${title}". It goes in the bin in ${when} unless someone claims it.`, { listingId: listing.id }));
  }
  const matched = db().requests.filter(r => fitsWish(listing, r));
  matched.forEach(r => linkMatch(listing, r));

  store.save();
  res.status(201).json({ ...publicListing(listing), matchedWishes: matched.length });
});

// owner gives a countdown item more time
app.post('/api/listings/:id/extend', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const l = findListing(req.params.id);
  if (!l || !l.expiresAt) return fail(res, 404, 'Listing not found.');
  if (l.ownerId !== user.id) return fail(res, 403, 'Only the owner can do that.');
  if (!['available', 'expired'].includes(l.status)) return fail(res, 409, 'This item has already gone.');
  const base = Math.max(Date.now(), new Date(l.expiresAt).getTime());
  l.expiresAt = new Date(base + 24 * 3600e3).toISOString();
  l.status = 'available';
  store.save();
  res.json(publicListing(l));
});

app.delete('/api/listings/:id', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const l = findListing(req.params.id);
  if (!l) return fail(res, 404, 'Listing not found.');
  if (l.ownerId !== user.id) return fail(res, 403, 'Only the owner can remove this listing.');
  if (l.status === 'on_loan') return fail(res, 409, 'Item is on loan. Wait until it is returned.');
  l.status = 'removed';
  store.save();
  res.json({ ok: true });
});

// actions: borrow / return / buy / claim
app.post('/api/listings/:id/borrow', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const l = findListing(req.params.id);
  if (!l || l.status === 'removed') return fail(res, 404, 'Listing not found.');
  if (l.type !== 'lend') return fail(res, 400, 'This item is not for lending.');
  if (l.status !== 'available') return fail(res, 409, 'Someone is already borrowing this.');
  if (l.ownerId === user.id) return fail(res, 400, 'You cannot borrow your own item.');
  const days = Math.min(Math.max(Number(req.body.days) || 1, 1), l.maxDays || 7);

  l.status = 'on_loan'; l.borrowerId = user.id; l.dueDate = addDays(days); l.timesShared += 1;
  addPoints(user, POINTS.borrow);
  const tx = record('borrow', l, user, { saved: l.newPrice, kg: kgFor(l.category), days });
  store.save();
  res.json({ listing: publicListing(l), transaction: tx });
});

app.post('/api/listings/:id/return', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const l = findListing(req.params.id);
  if (!l) return fail(res, 404, 'Listing not found.');
  if (l.status !== 'on_loan') return fail(res, 409, 'This item is not on loan.');
  if (l.borrowerId !== user.id && l.ownerId !== user.id) return fail(res, 403, 'Only the borrower or owner can mark it returned.');

  const borrower = findUser(l.borrowerId);
  const onTime = new Date().toISOString().slice(0, 10) <= l.dueDate;
  if (borrower && onTime) addPoints(borrower, POINTS.return);
  const owner = findUser(l.ownerId);
  if (owner) addPoints(owner, POINTS.return);
  const tx = record('return', l, borrower || user, { onTime });
  l.status = 'available'; l.borrowerId = null; l.dueDate = null;
  store.save();
  res.json({ listing: publicListing(l), transaction: tx });
});

function transfer(req, res, kind) {
  const user = requireUser(req, res); if (!user) return;
  const l = findListing(req.params.id);
  if (!l || l.status === 'removed') return fail(res, 404, 'Listing not found.');
  const expected = kind === 'buy' ? 'sell' : 'free';
  if (l.type !== expected) return fail(res, 400, kind === 'buy' ? 'This item is not for sale.' : 'This item is not a giveaway.');
  if (l.status !== 'available') return fail(res, 409, 'This item has already gone.');
  if (l.ownerId === user.id) return fail(res, 400, 'This is your own listing.');

  const owner = findUser(l.ownerId);
  l.status = 'sold'; l.borrowerId = user.id; l.timesShared += 1;
  addPoints(user, kind === 'buy' ? POINTS.buy : POINTS.claim);
  if (owner) addPoints(owner, kind === 'buy' ? POINTS.sell : POINTS.giveaway);
  if (l.expiresAt) {
    l.rescued = true;
    addPoints(user, POINTS.rescue);
    notify(l.ownerId, 'rescued', `Rescued! ${user.name} (${user.block}) is taking your "${l.title}", so it won't go in the bin.`, { listingId: l.id });
  }
  const tx = record(kind, l, user, {
    amount: l.price, saved: Math.max(0, l.newPrice - l.price), kg: kgFor(l.category), rescued: !!l.expiresAt
  });
  store.save();
  res.json({ listing: publicListing(l), transaction: tx });
}
app.post('/api/listings/:id/buy', (req, res) => transfer(req, res, 'buy'));
app.post('/api/listings/:id/claim', (req, res) => transfer(req, res, 'claim'));

// requests
const findRequest = id => db().requests.find(r => r.id === Number(id));

function publicRequest(r) {
  const requester = findUser(r.requesterId);
  const helper = r.helperId ? findUser(r.helperId) : null;
  return {
    ...r,
    categoryName: CATEGORIES[r.category]?.name || r.category,
    requesterName: requester ? requester.name : 'Unknown',
    block: requester ? requester.block : '',
    helperName: helper ? helper.name : null,
    offers: r.offers.map(o => {
      const u = findUser(o.userId);
      return { ...o, name: u ? u.name : 'Unknown', block: u ? u.block : '' };
    }),
    matches: (r.matches || []).map(findListing).filter(l => l && l.status === 'available').map(publicListing)
  };
}

app.get('/api/requests', (req, res) => {
  const { category, q, open, requesterId } = req.query;
  let list = db().requests.filter(r => r.status !== 'closed');
  if (category && CATEGORIES[category]) list = list.filter(r => r.category === category);
  if (requesterId) list = list.filter(r => r.requesterId === Number(requesterId));
  if (open === 'true') list = list.filter(r => r.status === 'open');
  if (q) {
    const s = String(q).toLowerCase();
    list = list.filter(r => r.title.toLowerCase().includes(s) || r.description.toLowerCase().includes(s));
  }
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(list.map(publicRequest));
});

app.post('/api/requests', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const b = req.body;
  const title = String(b.title || '').trim().slice(0, 60);
  const category = String(b.category || '');
  const want = WANTS.includes(b.want) ? b.want : 'any';
  const budget = want === 'buy' || want === 'any' ? Math.max(0, Number(b.budget) || 0) : 0;
  const neededBy = /^\d{4}-\d{2}-\d{2}$/.test(String(b.neededBy || '')) ? b.neededBy : null;

  if (!title) return fail(res, 400, 'Tell neighbours what you are looking for.');
  if (!CATEGORIES[category]) return fail(res, 400, 'Unknown category.');
  if (budget > 10000) return fail(res, 400, 'Budget must be 10000 or less.');
  if (db().requests.filter(r => r.requesterId === user.id && r.status === 'open').length >= 10)
    return fail(res, 409, 'You already have 10 open requests. Close one first.');

  const request = {
    id: store.nextId(), title, category, want, budget, neededBy,
    description: String(b.description || '').trim().slice(0, 300),
    requesterId: user.id, status: 'open', helperId: null, offers: [], matches: [],
    createdAt: new Date().toISOString()
  };
  db().requests.push(request);
  addPoints(user, POINTS.request);
  db().listings.filter(l => fitsWish(l, request)).forEach(l => linkMatch(l, request));
  store.save();
  res.status(201).json(publicRequest(request));
});

// someone offers to help
app.post('/api/requests/:id/offer', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const r = findRequest(req.params.id);
  if (!r || r.status === 'closed') return fail(res, 404, 'Request not found.');
  if (r.status !== 'open') return fail(res, 409, 'This request has already been fulfilled.');
  if (r.requesterId === user.id) return fail(res, 400, 'You cannot answer your own request.');
  if (r.offers.some(o => o.userId === user.id)) return fail(res, 409, 'You have already offered to help.');
  const message = String(req.body.message || '').trim().slice(0, 200);
  if (!message) return fail(res, 400, 'Add a short message, e.g. "I can lend mine this weekend".');
  r.offers.push({ userId: user.id, message, at: new Date().toISOString() });
  store.save();
  res.json(publicRequest(r));
});

// requester picks one offer, helper gets the points
app.post('/api/requests/:id/accept', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const r = findRequest(req.params.id);
  if (!r || r.status === 'closed') return fail(res, 404, 'Request not found.');
  if (r.requesterId !== user.id) return fail(res, 403, 'Only the person who asked can accept an offer.');
  if (r.status !== 'open') return fail(res, 409, 'This request has already been fulfilled.');
  const helper = findUser(req.body.helperId);
  if (!helper || !r.offers.some(o => o.userId === helper.id)) return fail(res, 400, 'That neighbour has not offered to help.');

  r.status = 'fulfilled'; r.helperId = helper.id;
  addPoints(helper, POINTS.help);
  db().transactions.push({
    id: store.nextId(), kind: 'help', requestId: r.id, title: r.title,
    userId: user.id, ownerId: helper.id, amount: 0, saved: 0, kg: 0, at: new Date().toISOString()
  });
  store.save();
  res.json(publicRequest(r));
});

// requester closes their own request
app.delete('/api/requests/:id', (req, res) => {
  const user = requireUser(req, res); if (!user) return;
  const r = findRequest(req.params.id);
  if (!r) return fail(res, 404, 'Request not found.');
  if (r.requesterId !== user.id) return fail(res, 403, 'Only the person who asked can close this request.');
  r.status = 'closed';
  store.save();
  res.json({ ok: true });
});

// stats
app.get('/api/stats', (req, res) => {
  const d = db();
  const impact = d.transactions.filter(t => ['borrow', 'buy', 'claim'].includes(t.kind));
  const totals = {
    reuses: d.baseline.reuses + impact.length,
    saved: d.baseline.saved + impact.reduce((s, t) => s + t.saved, 0),
    kg: Math.round((d.baseline.kg + impact.reduce((s, t) => s + t.kg, 0)) * 10) / 10,
    listings: d.listings.filter(l => l.status !== 'removed').length,
    openRequests: d.requests.filter(r => r.status === 'open').length,
    rescued: d.listings.filter(l => l.rescued).length
  };
  const byBlock = Object.fromEntries(BLOCKS.map(b => [b, 0]));
  d.users.forEach(u => { if (byBlock[u.block] !== undefined) byBlock[u.block] += u.points; });
  const leaderboard = Object.entries(byBlock).map(([block, points]) => ({ block, points }))
    .sort((a, b) => b.points - a.points);
  const topUsers = [...d.users].sort((a, b) => b.points - a.points).slice(0, 5)
    .map(({ name, block, points }) => ({ name, block, points }));
  res.json({ totals, leaderboard, topUsers });
});

app.get('/api/users/:id/activity', (req, res) => {
  const user = findUser(req.params.id);
  if (!user) return fail(res, 404, 'User not found.');
  const d = db();
  const mine = d.listings.filter(l => l.ownerId === user.id && l.status !== 'removed').map(publicListing);
  const borrowing = d.listings.filter(l => l.status === 'on_loan' && l.borrowerId === user.id).map(publicListing);
  const history = d.transactions.filter(t => t.userId === user.id || t.ownerId === user.id)
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
  const own = d.transactions.filter(t => t.userId === user.id && ['borrow', 'buy', 'claim'].includes(t.kind));
  res.json({
    user,
    impact: {
      saved: own.reduce((s, t) => s + t.saved, 0),
      kg: Math.round(own.reduce((s, t) => s + t.kg, 0) * 10) / 10,
      earned: d.transactions.filter(t => t.ownerId === user.id && t.kind === 'buy').reduce((s, t) => s + t.amount, 0)
    },
    mine, borrowing, history
  });
});

app.post('/api/reset', (req, res) => { store.reset(); res.json({ ok: true }); });

app.use('/api', (req, res) => fail(res, 404, 'Unknown endpoint.'));

app.listen(PORT, () => console.log(`ResourceLoop running at http://localhost:${PORT}`));
