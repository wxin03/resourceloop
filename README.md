# ResourceLoop

ResourceLoop lets people in the same estate lend, borrow, sell and give away stuff they'd otherwise throw out. Each time something gets reused we count how much money it saved and roughly how much waste it kept out of the bin, and blocks compete on a points leaderboard.

Backend is Node + Express, frontend is plain HTML/CSS/JS. There's no database to set up, everything is saved to `data/db.json`.

## Running it

Needs Node 18+.

```bash
npm install
npm start
```

Then go to http://localhost:3000.

- `npm run dev` restarts the server when you change code
- `npm run reset` (or the Reset data button at the bottom of the page) puts the sample data back

To try it with existing data, sign in as **Siti** from **Blk 412**. Any other name creates a new user.

## What you can do

- **Marketplace**: browse everything, filter by borrow / buy / free, category, or search
- **Borrow** an item for up to the owner's limit (max 14 days). The owner or borrower marks it returned
- **Buy** second-hand items, or **collect** free ones
- **Post** your own item to lend, sell or give away
- **Clearing out**: for when you're about to throw something away (spring cleaning, moving house). Two options:
  - *Give neighbours a chance first*: it goes up free with a countdown (2h / 1 / 2 / 3 days) and everyone gets an alert. Whoever claims it "rescues" it and gets bonus points. If the timer runs out, the owner gets told how to dispose of it properly, and can give it another 24h.
  - *Throw it away now*: nothing is posted, you just get told where it goes (e.g. furniture to the bulky item dump at Blk 300, clothes to the clothes recycling bin) based on the category and whether it has a plug or is big. The locations are in `DISPOSAL` near the top of the clearing-out section in `public/app.js`.
- **Wishlist**: post what you need. When someone lists something that fits (similar words in the title, and the right type/budget), both of you get an alert and a match pop-up. It also checks existing listings the moment you add a wish.
- **Alerts**: the Alerts button in the header, checked every few seconds
- **My activity**: your listings, what you're borrowing, history and your own savings
- **Leaderboard**: points by block plus the top 5 neighbours

## How the numbers work

- Borrowing or taking something free counts the full new price as saved. Buying second-hand counts `newPrice - price`.
- Waste avoided uses a rough weight per category from `src/categories.js`. These are estimates, not measured.
- Points are set in `POINTS` in `src/server.js`: list 20, borrow 10, on-time return 15 (both sides), sell 25, give away 25, buy/collect 10, rescue a countdown item +15 extra, add a wish 5, help with a wish 20.

## Files

```
src/server.js       API routes
src/db.js           reads/writes data/db.json
src/categories.js   categories + kg estimates
src/reset.js        npm run reset
data/seed.json      sample data
public/             the frontend (index.html, app.js, styles.css)
```

## API

Everything is JSON. Anything that changes data needs a `userId`, which you get from `/api/login`.

| Method | Endpoint | Body / query |
|---|---|---|
| GET | `/api/meta` | |
| POST | `/api/login` | `{ name, block }` |
| GET | `/api/users` | |
| GET | `/api/listings` | `type, category, q, available, sort, ownerId` |
| GET | `/api/listings/:id` | |
| POST | `/api/listings` | `{ userId, type, title, category, condition, newPrice, price, maxDays, description, hours, plug, bulky }` |
| DELETE | `/api/listings/:id` | `{ userId }` |
| POST | `/api/listings/:id/borrow` | `{ userId, days }` |
| POST | `/api/listings/:id/return` | `{ userId }` |
| POST | `/api/listings/:id/buy` | `{ userId }` |
| POST | `/api/listings/:id/claim` | `{ userId }` |
| GET | `/api/requests` | `category, q, open, requesterId` |
| POST | `/api/requests` | `{ userId, title, category, want, budget, neededBy, description }` |
| POST | `/api/requests/:id/offer` | `{ userId, message }` |
| POST | `/api/requests/:id/accept` | `{ userId, helperId }` |
| DELETE | `/api/requests/:id` | `{ userId }` |
| GET | `/api/stats` | |
| GET | `/api/users/:id/activity` | |
| GET | `/api/notifications` | `userId` |
| POST | `/api/notifications/read` | `{ userId }` |
| POST | `/api/listings/:id/extend` | `{ userId }` |
| POST | `/api/reset` | |

e.g.

```bash
curl -X POST localhost:3000/api/listings/11/borrow -H "Content-Type: application/json" -d '{"userId":3,"days":3}'
```

## Known gaps / todo

- Sign-in is just name + block, no passwords
- No payments, buying only records the sale
- `/api/reset` is open to anyone, take it out before putting this online
- Would like to add: photos, chat to arrange pickup, due-date reminders, ratings
