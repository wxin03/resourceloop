const { test } = require('node:test');
const assert = require('node:assert/strict');
const { words, sameThing, fitsWish } = require('../src/matching');

test('words drops filler and plurals', () => {
  assert.deepEqual(words('Looking for some baby high chairs!'), ['baby', 'high', 'chair']);
  assert.deepEqual(words('Old batteries'), ['battery']);
  assert.deepEqual(words('Glass'), ['glass']);
});

test('sameThing matches shared words and prefixes', () => {
  assert.ok(sameThing('Step ladder (6 ft)', 'Aluminium ladder'));
  assert.ok(sameThing('Maths textbooks', 'Sec 3 textbook'));
  assert.ok(!sameThing('Rice cooker', 'Pressure washer'));
  assert.ok(!sameThing('Old party stuff', 'New party things')); // only stop words in common
});

const wish = { id: 1, title: 'Baby high chair', want: 'any', budget: 40, status: 'open', requesterId: 9 };
const listing = { id: 2, title: 'IKEA high chair', type: 'sell', price: 25, status: 'available', ownerId: 3 };

test('fitsWish respects budget and how they want it', () => {
  assert.ok(fitsWish(listing, wish));
  assert.ok(!fitsWish({ ...listing, price: 60 }, wish), 'over budget');
  assert.ok(!fitsWish(listing, { ...wish, want: 'borrow' }), 'wants to borrow, this is for sale');
  assert.ok(fitsWish({ ...listing, type: 'lend', price: 0 }, { ...wish, want: 'borrow' }));
  assert.ok(fitsWish({ ...listing, type: 'free', price: 0 }, { ...wish, want: 'free' }));
});

test('fitsWish never matches your own listing or closed things', () => {
  assert.ok(!fitsWish({ ...listing, ownerId: 9 }, wish));
  assert.ok(!fitsWish({ ...listing, status: 'sold' }, wish));
  assert.ok(!fitsWish(listing, { ...wish, status: 'fulfilled' }));
});
