process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, travelMinutes, etaMinutes } from '../src/lib/eta.js';
import { checkDish, dietViolation, isHighValue } from '../src/lib/guardrails.js';
import { buildSchedule, statusAt, transitions, STATUS_FLOW } from '../src/lib/simulator.js';

const dish = (o = {}) => ({ name: 'Test', veg_type: 'veg', jain_friendly: false, allergens: [], ...o });

test('haversine: Bengaluru centre to R001 is a few km; zero distance is zero', () => {
  assert.equal(haversineKm({ lat: 1, lng: 1 }, { lat: 1, lng: 1 }), 0);
  const km = haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.04221, lng: 77.61355 });
  assert.ok(km > 7 && km < 9, String(km));
});

test('ETA = prep + 3 min handoff + 2.5 min/km (rounded up)', () => {
  assert.equal(travelMinutes(0), 3);
  assert.equal(travelMinutes(4), 13);
  assert.equal(etaMinutes(10, 4), 23);
  assert.equal(travelMinutes(4.1), 14);
});

test('diet traps', () => {
  assert.ok(dietViolation('veg', dish({ veg_type: 'nonveg' })));
  assert.ok(dietViolation('veg', dish({ veg_type: 'egg' })));
  assert.equal(dietViolation('veg', dish()), null);
  assert.ok(dietViolation('jain', dish({ jain_friendly: false })));
  assert.equal(dietViolation('jain', dish({ jain_friendly: true })), null);
  assert.ok(dietViolation('jain', dish({ veg_type: 'egg', jain_friendly: true })));
  assert.equal(dietViolation('eggetarian', dish({ veg_type: 'egg' })), null);
  assert.ok(dietViolation('eggetarian', dish({ veg_type: 'nonveg' })));
  assert.equal(dietViolation('nonveg', dish({ veg_type: 'nonveg' })), null);
});

test('allergen traps, including synonyms in the profile', () => {
  const peanutDish = dish({ allergens: ['peanut', 'soy'] });
  assert.equal(checkDish({ diet: 'veg', allergens: ['peanut'] }, peanutDish).ok, false);
  assert.equal(checkDish({ diet: 'veg', allergens: ['Peanuts'] }, peanutDish).ok, false);
  assert.equal(checkDish({ diet: 'veg', allergens: ['nuts'] }, peanutDish).ok, false);
  assert.equal(checkDish({ diet: 'veg', allergens: ['dairy'] }, peanutDish).ok, true);
  const r = checkDish({ diet: 'veg', allergens: ['soy'] }, dish({ veg_type: 'nonveg', allergens: ['soy'] }));
  assert.deepEqual(r.violations.map((v) => v.code).sort(), ['allergen', 'diet']);
});

test('high-value threshold is strictly above 2000', () => {
  assert.equal(isHighValue(2000), false);
  assert.equal(isHighValue(2001), true);
});

test('simulator follows the lifecycle in order and reaches DELIVERED', () => {
  const s = buildSchedule(10, 15, 3);
  assert.equal(statusAt(s, 0), 'PLACED');
  const seen = [];
  for (let t = 0; t <= s.DELIVERED + 1; t++) {
    const st = statusAt(s, t);
    if (seen.at(-1) !== st) seen.push(st);
  }
  assert.deepEqual(seen, STATUS_FLOW);
  assert.equal(statusAt(s, 1e9), 'DELIVERED');
});

test('transitions lists every skipped status with its due time', () => {
  const s = buildSchedule(10, 15, 3);
  const placed = new Date('2026-01-01T00:00:00Z');
  const t = transitions('PLACED', 'OUT_FOR_DELIVERY', s, placed);
  assert.deepEqual(t.map((x) => x.status), ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']);
  assert.ok(t[0].at > placed);
});
