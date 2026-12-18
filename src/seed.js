// Wipes every table and loads data/seed.json.
// `npm run reset` calls this directly, the Reset button goes through POST /api/reset.
const path = require('path');
const db = require('./db');
const uploads = require('./uploads');

const SEED = require(path.join(__dirname, '..', 'data', 'seed.json'));
const TABLES = ['notifications', 'wish_matches', 'offers', 'transactions', 'listing_images', 'requests', 'listings', 'users', 'baseline'];

async function reset() {
  await db.migrate();
  await db.tx(async c => {
    await c.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);

    const b = SEED.baseline;
    await c.query('INSERT INTO baseline (reuses, saved, kg) VALUES ($1, $2, $3)', [b.reuses, b.saved, b.kg]);

    for (const u of SEED.users) {
      await c.query('INSERT INTO users (id, name, block, points) VALUES ($1, $2, $3, $4)', [u.id, u.name, u.block, u.points]);
    }

    for (const l of SEED.listings) {
      // seed.json stores countdowns as "hours from now" so they're always live after a reset
      const expiresAt = l.expiresInHours != null ? new Date(Date.now() + l.expiresInHours * 3600e3) : null;
      await c.query(
        `INSERT INTO listings (id, owner_id, title, type, category, condition, description, price, new_price, max_days,
           status, borrower_id, due_date, times_shared, expires_at, plug, bulky, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [l.id, l.ownerId, l.title, l.type, l.category, l.condition, l.description || '', l.price || 0, l.newPrice,
          l.maxDays ?? null, l.status, l.borrowerId ?? null, l.dueDate ?? null, l.timesShared || 0, expiresAt,
          !!l.plug, !!l.bulky, l.createdAt]
      );
    }

    for (const r of SEED.requests) {
      await c.query(
        `INSERT INTO requests (id, requester_id, title, category, want, budget, needed_by, description, status, helper_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [r.id, r.requesterId, r.title, r.category, r.want, r.budget || 0, r.neededBy, r.description || '', r.status, r.helperId, r.createdAt]
      );
      for (const o of r.offers || []) {
        await c.query('INSERT INTO offers (request_id, user_id, message, at) VALUES ($1, $2, $3, $4)', [r.id, o.userId, o.message, o.at]);
      }
    }

    // ids above were inserted by hand, so move each sequence past the highest one
    for (const t of ['users', 'listings', 'requests']) {
      await c.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), (SELECT COALESCE(MAX(id), 0) + 1 FROM ${t}), false)`);
    }
  });
  await uploads.clearAll();
}

module.exports = { reset };

if (require.main === module) {
  reset()
    .then(() => console.log('Database reset to seed data.'))
    .catch(err => { console.error(err); process.exitCode = 1; })
    .finally(() => db.pool.end());
}
