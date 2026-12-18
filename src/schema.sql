-- ResourceLoop schema. Safe to run more than once (everything is IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS users (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 30),
  block       TEXT NOT NULL,
  points      INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- "Siti" and "siti" in the same block are the same person
CREATE UNIQUE INDEX IF NOT EXISTS users_name_block ON users (lower(name), block);

CREATE TABLE IF NOT EXISTS listings (
  id            SERIAL PRIMARY KEY,
  owner_id      INTEGER NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('lend', 'sell', 'free')),
  category      TEXT NOT NULL,
  condition     TEXT NOT NULL DEFAULT 'Good',
  description   TEXT NOT NULL DEFAULT '',
  price         NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  new_price     NUMERIC(10,2) NOT NULL CHECK (new_price > 0),
  max_days      INTEGER,
  status        TEXT NOT NULL DEFAULT 'available'
                CHECK (status IN ('available', 'on_loan', 'sold', 'removed', 'expired')),
  borrower_id   INTEGER REFERENCES users(id),
  due_date      DATE,
  times_shared  INTEGER NOT NULL DEFAULT 0,
  expires_at    TIMESTAMPTZ,            -- only set for "clearing out" countdown items
  plug          BOOLEAN NOT NULL DEFAULT false,
  bulky         BOOLEAN NOT NULL DEFAULT false,
  rescued       BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listings_status ON listings (status, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_owner ON listings (owner_id);
CREATE INDEX IF NOT EXISTS listings_countdown ON listings (expires_at) WHERE status = 'available' AND expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS listing_images (
  id          SERIAL PRIMARY KEY,
  listing_id  INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL UNIQUE,
  position    SMALLINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listing_images_listing ON listing_images (listing_id, position);

CREATE TABLE IF NOT EXISTS requests (
  id            SERIAL PRIMARY KEY,
  requester_id  INTEGER NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  category      TEXT NOT NULL,
  want          TEXT NOT NULL DEFAULT 'any' CHECK (want IN ('any', 'borrow', 'buy', 'free')),
  budget        NUMERIC(10,2) NOT NULL DEFAULT 0,
  needed_by     DATE,
  description   TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'closed')),
  helper_id     INTEGER REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS requests_status ON requests (status, created_at DESC);

CREATE TABLE IF NOT EXISTS offers (
  request_id  INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  message     TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, user_id)     -- one offer per neighbour per wish
);

CREATE TABLE IF NOT EXISTS wish_matches (
  request_id  INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  listing_id  INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  PRIMARY KEY (request_id, listing_id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('list', 'borrow', 'return', 'buy', 'claim', 'help')),
  listing_id  INTEGER REFERENCES listings(id),
  request_id  INTEGER REFERENCES requests(id),
  title       TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  owner_id    INTEGER REFERENCES users(id),
  amount      NUMERIC(10,2) NOT NULL DEFAULT 0,
  saved       NUMERIC(10,2) NOT NULL DEFAULT 0,
  kg          NUMERIC(8,1) NOT NULL DEFAULT 0,
  days        INTEGER,
  on_time     BOOLEAN,
  rescued     BOOLEAN NOT NULL DEFAULT false,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transactions_user ON transactions (user_id, at DESC);
CREATE INDEX IF NOT EXISTS transactions_owner ON transactions (owner_id, at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  text        TEXT NOT NULL,
  read        BOOLEAN NOT NULL DEFAULT false,
  listing_id  INTEGER REFERENCES listings(id) ON DELETE CASCADE,
  request_id  INTEGER REFERENCES requests(id) ON DELETE CASCADE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);

-- totals from before the app was tracking things (the estate's paper records), one row only
CREATE TABLE IF NOT EXISTS baseline (
  id      INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  reuses  INTEGER NOT NULL DEFAULT 0,
  saved   NUMERIC(10,2) NOT NULL DEFAULT 0,
  kg      NUMERIC(8,1) NOT NULL DEFAULT 0
);
