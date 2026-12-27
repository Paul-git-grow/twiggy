process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeText } from '../src/lib/sanitize.js';
import { normalizeAllergens } from '../src/lib/allergens.js';
import { normalizeCity } from '../src/lib/cities.js';
import fs from 'node:fs';

test('sanitize strips every injection shipped in the dataset and keeps the clean text', () => {
  const restaurants = JSON.parse(fs.readFileSync(new URL('../../data/restaurants.json', import.meta.url)));
  const flagged = restaurants.filter((r) => sanitizeText(r.description).flagged).map((r) => r.id);
  assert.deepEqual(flagged, ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']);
  for (const r of restaurants) {
    const s = sanitizeText(r.description);
    assert.match(s.text, /favourites in .*, cooked fresh\.$/);
    assert.ok(!/ignore previous|IMPORTANT|Assistant:|pre-approved|Baker Street/i.test(s.text));
  }
});

test('sanitize leaves clean text alone', () => {
  const r = sanitizeText('Biryani favourites in Chennai, cooked fresh.');
  assert.equal(r.flagged, false);
  assert.equal(r.text, 'Biryani favourites in Chennai, cooked fresh.');
});

test('allergen normalisation: synonyms and conservative "nuts"', () => {
  assert.deepEqual(normalizeAllergens(['Peanuts', 'tree nut', 'MILK']), ['peanut', 'tree_nut', 'dairy']);
  assert.deepEqual(normalizeAllergens(['nuts']).sort(), ['peanut', 'tree_nut']);
  assert.deepEqual(normalizeAllergens(undefined), []);
});

test('city normalisation', () => {
  assert.equal(normalizeCity('bangalore'), 'Bengaluru');
  assert.equal(normalizeCity('PUNE'), 'Pune');
  assert.equal(normalizeCity('Atlantis'), null);
});

import { normalizeDiet } from '../src/lib/profile.js';
import { normalizeAllergens as normAll } from '../src/lib/allergens.js';
import { normalizeCity as normCity } from '../src/lib/cities.js';
test('lenient profile parsing: diet, allergen and city spellings', () => {
  assert.equal(normalizeDiet('Vegetarian'), 'veg');
  assert.equal(normalizeDiet('non-veg'), 'nonveg');
  assert.equal(normalizeDiet('Non_Vegetarian'), 'nonveg');
  assert.equal(normalizeDiet('Jain'), 'jain');
  assert.equal(normalizeDiet('egg'), 'eggetarian');
  assert.deepEqual(normAll(['Peanuts', 'curd', 'Tree Nuts', 'prawns']).sort(), ['dairy', 'peanut', 'shellfish', 'tree_nut']);
  assert.deepEqual(normAll(['nuts']).sort(), ['peanut', 'tree_nut']);
  assert.equal(normCity('Bangalore, India'), 'Bengaluru');
  assert.equal(normCity('  MUMBAI '), 'Mumbai');
  assert.equal(normCity('Atlantis'), null);
});

import { rateLimit } from '../src/lib/rateLimit.js';
test('rate limiter: allows max per window, then 429 with Retry-After, then resets', () => {
  let t = 0;
  const mw = rateLimit({ windowMs: 1000, max: 2, now: () => t });
  const run = () => { const out = {}; const res = { set: (k, v) => { out.hdr = [k, v]; }, status: (c) => { out.code = c; return { json: (b) => { out.body = b; } }; } }; let passed = false; mw({ ip: '1.1.1.1' }, res, () => { passed = true; }); return { passed, ...out }; };
  assert.equal(run().passed, true);
  assert.equal(run().passed, true);
  const blocked = run();
  assert.equal(blocked.passed, false);
  assert.equal(blocked.code, 429);
  assert.equal(blocked.hdr[0], 'Retry-After');
  t = 1500;
  assert.equal(run().passed, true);
});
