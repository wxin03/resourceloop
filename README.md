# ResourceLoop

ResourceLoop helps neighbours borrow, sell, give away and find second-hand items in their community. It also makes it easier to pass things on before they become waste.

## Features

- Browse and search nearby listings to borrow, buy second-hand or take for free.
- Post items with photos, descriptions and loan or sale details.
- Add wishlist requests and receive alerts when a listing matches.
- List items that are about to be discarded and give neighbours time to claim them.
- Track borrowing, activity and estimated savings, and see the community leaderboard.
- Use the site on desktop or mobile.

## Run with Docker

You’ll need Docker with the Compose plugin.

```bash
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). Compose starts the app and PostgreSQL; sample listings are loaded automatically the first time the app starts.

To stop the app, press `Ctrl+C`. To remove the containers and stored database data, run:

```bash
docker compose down -v
```

## Run without Docker

You’ll need Node.js 20 or later and PostgreSQL 14 or later.

1. Create a PostgreSQL database for ResourceLoop.
2. Install the dependencies and configure the database connection:

   ```bash
   npm install
   cp .env.example .env
   ```

3. Edit `DATABASE_URL` in `.env` to match your PostgreSQL username, password and database.
4. Start the app:

   ```bash
   npm start
   ```

Open [http://localhost:3000](http://localhost:3000). On an empty database, the app creates its tables and loads sample data automatically.

For development, `npm run dev` restarts the server when files change.

## Try the demo

Sign in as **Siti** from **Blk 412** to explore the sample listings. You can also enter another name and block to create a demo account.

## Marketplace page

![ResourceLoop marketplace showing available items](docs/screenshots/marketplace.png)

## Project status

ResourceLoop is a prototype. Sign-in currently uses only a name and block; there are no passwords or real user accounts. Do not expose it to the public internet or use it with personal or sensitive information.

## Development

Run the unit tests with:

```bash
npm test
```

The API tests use a separate PostgreSQL database that is wiped when tests run. Set `TEST_DATABASE_URL` to that database’s connection string before running the suite. Don’t point it at a database containing data you want to keep.
