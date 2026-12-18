const app = require('./app');
const db = require('./db');
const seed = require('./seed');

const PORT = process.env.PORT || 3000;

async function start() {
  await db.migrate();
  // first run on an empty database: load the sample data so there's something to look at
  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM users');
  if (n === 0) {
    await seed.reset();
    console.log('Empty database, loaded sample data.');
  }

  const server = app.listen(PORT, () => console.log(`ResourceLoop running at http://localhost:${PORT}`));

  // let in-flight requests finish before closing the pool (docker stop, Ctrl+C, etc.)
  const shutdown = () => server.close(() => db.pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch(err => {
  console.error('Could not start:', err.message);
  if (err.code === 'ECONNREFUSED') console.error('Is Postgres running? Check DATABASE_URL in .env (see .env.example).');
  process.exit(1);
});
