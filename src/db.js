// Postgres connection pool + a couple of helpers used by the routes.
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

// NUMERIC comes back as a string by default (to avoid precision loss). Our prices are
// small, so plain JS numbers are fine and save us parseFloat-ing everywhere.
types.setTypeParser(types.builtins.NUMERIC, v => (v === null ? null : parseFloat(v)));
// keep DATE columns as 'YYYY-MM-DD' instead of a JS Date at local midnight
types.setTypeParser(types.builtins.DATE, v => v);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/resourceloop',
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.PG_POOL_MAX) || 10
});

const query = (text, params) => pool.query(text, params);

// Runs fn inside BEGIN/COMMIT on a single client and rolls back if anything throws.
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
}

module.exports = { pool, query, tx, migrate };
