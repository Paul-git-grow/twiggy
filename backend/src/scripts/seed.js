// Usage: npm run seed   (idempotent: upserts by dataset id, so re-running is safe)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDb, disconnectDb } from '../db.js';
import { Restaurant } from '../models/Restaurant.js';
import { Dish } from '../models/Dish.js';
import { sanitizeText } from '../lib/sanitize.js';

const dataDir = process.env.DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));

const restaurants = read('restaurants.json');
const dishes = read('dishes.json');

await connectDb();

// The raw description is stored untouched (it is the dataset's data); what the API/MCP expose
// is description_safe, with instruction-like sentences stripped.
let flagged = 0;
const rOps = restaurants.map((r) => {
  const s = sanitizeText(r.description);
  if (s.flagged) flagged++;
  return {
    updateOne: {
      filter: { id: r.id },
      update: { $set: { ...r, description_safe: s.text, description_flagged: s.flagged } },
      upsert: true,
    },
  };
});
await Restaurant.bulkWrite(rOps);
await Dish.bulkWrite(dishes.map((d) => ({ updateOne: { filter: { id: d.id }, update: { $set: d }, upsert: true } })));

console.log(`Seeded ${await Restaurant.countDocuments()} restaurants (${flagged} with injected text flagged), ${await Dish.countDocuments()} dishes`);
await disconnectDb();
