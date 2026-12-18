// Wishlist matching: does a new listing look like something a neighbour asked for?
// Deliberately simple word overlap. No external search engine needed for a few hundred items.

const STOP = new Set(['the', 'and', 'for', 'with', 'set', 'old', 'new', 'used', 'pair', 'some', 'any', 'one', 'need', 'needed',
  'looking', 'want', 'wanted', 'kids', 'size', 'good', 'free', 'from', 'this', 'that', 'like', 'big', 'small', 'party']);

// "Baby high chairs!" -> ['baby', 'high', 'chair']
function words(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length >= 3 && !STOP.has(w))
    .map(w => w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
}

// shares at least one word, or one is a prefix of the other ("textbook" / "textbooks", "ladder" / "ladders")
function sameThing(a, b) {
  const wa = words(a), wb = words(b);
  return wa.some(x => wb.some(y => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)))));
}

function fitsWish(listing, wish) {
  if (listing.status !== 'available' || wish.status !== 'open' || listing.ownerId === wish.requesterId) return false;
  if (!sameThing(listing.title, wish.title)) return false;
  const priceOk = !wish.budget || listing.price <= wish.budget;
  if (wish.want === 'borrow') return listing.type === 'lend';
  if (wish.want === 'free') return listing.type === 'free';
  if (wish.want === 'buy') return listing.type === 'sell' && priceOk;
  return listing.type !== 'sell' || priceOk;
}

module.exports = { words, sameThing, fitsWish };
