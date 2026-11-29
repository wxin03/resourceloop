// Data lives in data/db.json. It gets copied from seed.json the first time.
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SEED_FILE = path.join(DATA_DIR, 'seed.json');

let db = null;

function load() {
  if (!fs.existsSync(DB_FILE)) fs.copyFileSync(SEED_FILE, DB_FILE);
  db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  if (!Array.isArray(db.requests)) db.requests = [];
  if (!Array.isArray(db.notifications)) db.notifications = [];
  db.requests.forEach(r => { if (!Array.isArray(r.matches)) r.matches = []; });

  // seed.json stores countdowns as "hours from now" so they're always live after a reset
  let changed = false;
  db.listings.forEach(l => {
    if (l.expiresInHours != null) {
      l.expiresAt = new Date(Date.now() + l.expiresInHours * 3600e3).toISOString();
      delete l.expiresInHours;
      changed = true;
    }
  });
  if (changed) save();
  return db;
}

function save() {
  // write to .tmp first so we never end up with a half-written file
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function reset() {
  fs.copyFileSync(SEED_FILE, DB_FILE);
  return load();
}

function nextId() {
  db.nextId += 1;
  return db.nextId;
}

module.exports = { load, save, reset, nextId, get: () => db };
