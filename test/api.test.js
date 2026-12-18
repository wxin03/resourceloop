// End-to-end API tests against a real Postgres database.
// Needs TEST_DATABASE_URL pointing at a throwaway database: every run wipes it.
//   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/resourceloop_test npm test
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'set TEST_DATABASE_URL to run the API tests';

let request, app, db;
if (url) {
  process.env.DATABASE_URL = url;
  process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'resourceloop-test-uploads');
  process.env.ALLOW_RESET = 'true';
  request = require('supertest');
  app = require('../src/app');
  db = require('../src/db');
}

// smallest valid PNG (1x1 pixel)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const login = async (name, block) => (await request(app).post('/api/login').send({ name, block }).expect(200)).body;
const points = async id => (await db.query('SELECT points FROM users WHERE id = $1', [id])).rows[0].points;

describe('API', { skip }, () => {
  let siti, ravi, priya;

  before(async () => {
    await require('../src/seed').reset();
    siti = await login('Siti', 'Blk 412');
    ravi = await login('Ravi', 'Blk 415');
    priya = await login('Priya', 'Blk 415');
  });
  after(() => db.pool.end());

  test('login is case-insensitive and reuses the account', async () => {
    const again = await login('SITI', 'Blk 412');
    assert.equal(again.id, siti.id);
    const other = await login('Siti', 'Blk 408');
    assert.notEqual(other.id, siti.id, 'same name, different block is a different person');
  });

  test('actions need a signed-in user', async () => {
    await request(app).post('/api/listings/11/borrow').send({}).expect(401);
  });

  test('post a listing with photos', async () => {
    const res = await request(app).post('/api/listings')
      .field('userId', siti.id).field('type', 'sell').field('title', 'Rice cooker')
      .field('category', 'kitchen').field('newPrice', '120').field('price', '35')
      .attach('photos', PNG, 'front.png').attach('photos', PNG, 'back.png')
      .expect(201);
    assert.equal(res.body.photos.length, 2);
    assert.match(res.body.photos[0], /^\/uploads\/[0-9a-f-]{36}\.png$/);

    const img = await request(app).get(res.body.photos[0]).expect(200);
    assert.equal(img.headers['content-type'], 'image/png');
    assert.equal(img.headers['x-content-type-options'], 'nosniff');
  });

  test('a file pretending to be a photo is rejected and nothing is saved', async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM listings')).rows[0].n;
    const res = await request(app).post('/api/listings')
      .field('userId', siti.id).field('type', 'free').field('title', 'Totally a lamp')
      .field('category', 'tech').field('newPrice', '30')
      .attach('photos', Buffer.from('<script>alert(1)</script>'), { filename: 'lamp.jpg', contentType: 'image/jpeg' })
      .expect(400);
    assert.match(res.body.error, /isn't a JPG/);
    const after = (await db.query('SELECT count(*)::int AS n FROM listings')).rows[0].n;
    assert.equal(after, before);
  });

  test('two people buying the same thing at once: exactly one wins', async () => {
    const { body: l } = await request(app).post('/api/listings')
      .send({ userId: siti.id, type: 'sell', title: 'Study desk', category: 'furniture', newPrice: 200, price: 50 }).expect(201);
    const sitiBefore = await points(siti.id);

    const results = await Promise.all([ravi, priya].map(u =>
      request(app).post(`/api/listings/${l.id}/buy`).send({ userId: u.id })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);

    const sales = await db.query("SELECT count(*)::int AS n FROM transactions WHERE listing_id = $1 AND kind = 'buy'", [l.id]);
    assert.equal(sales.rows[0].n, 1);
    assert.equal(await points(siti.id), sitiBefore + 25, 'seller gets paid points once');
  });

  test('borrow and return on time', async () => {
    const raviBefore = await points(ravi.id);
    const { body } = await request(app).post('/api/listings/11/borrow').send({ userId: ravi.id, days: 3 }).expect(200);
    assert.equal(body.listing.status, 'on_loan');
    assert.match(body.listing.dueDate, /^\d{4}-\d{2}-\d{2}$/);
    await request(app).post('/api/listings/11/borrow').send({ userId: priya.id }).expect(409);

    const ret = await request(app).post('/api/listings/11/return').send({ userId: ravi.id }).expect(200);
    assert.equal(ret.body.transaction.onTime, true);
    assert.equal(await points(ravi.id), raviBefore + 10 + 15);
  });

  test('a new wish picks up something already listed', async () => {
    const { body: wish } = await request(app).post('/api/requests')
      .send({ userId: priya.id, title: 'Cordless drill', category: 'tools', want: 'borrow' }).expect(201);
    assert.ok(wish.matches.some(m => m.id === 11), 'the seeded power drill should match');

    const notes = await request(app).get('/api/notifications').query({ userId: priya.id }).expect(200);
    assert.ok(notes.body.some(n => n.kind === 'match' && n.requestId === wish.id));
  });

  test('countdown items expire into a disposal reminder', async () => {
    const { body: l } = await request(app).post('/api/listings')
      .send({ userId: siti.id, type: 'free', title: 'Old mattress', category: 'furniture', newPrice: 300, hours: 2, bulky: true }).expect(201);
    await db.query("UPDATE listings SET expires_at = now() - interval '1 minute' WHERE id = $1", [l.id]);

    const list = await request(app).get('/api/listings').expect(200);
    assert.ok(!list.body.some(x => x.id === l.id));
    const notes = await request(app).get('/api/notifications').query({ userId: siti.id });
    assert.ok(notes.body.some(n => n.kind === 'expired' && n.listingId === l.id));
  });
});
