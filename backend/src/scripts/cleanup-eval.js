// Deletes evaluation users (created by POST /api/eval/token) older than N days, with their carts, orders and confirmations.
//   node src/scripts/cleanup-eval.js [days=7]        (add --dry to only count)
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDb } from '../db.js';
import { User } from '../models/User.js';
import { Cart } from '../models/Cart.js';
import { Order } from '../models/Order.js';
import { Confirmation } from '../models/Confirmation.js';

const days = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 7);
const dry = process.argv.includes('--dry');
await connectDb();
const cutoff = new Date(Date.now() - days * 86400000);
const users = await User.find({ isEval: true, createdAt: { $lt: cutoff } }, { _id: 1 }).lean();
const ids = users.map((u) => u._id);
if (dry) console.log(`[dry] would delete ${ids.length} eval users older than ${days} days`);
else if (ids.length) {
  const [c, o, f, u] = await Promise.all([
    Cart.deleteMany({ userId: { $in: ids } }), Order.deleteMany({ userId: { $in: ids } }),
    Confirmation.deleteMany({ userId: { $in: ids } }), User.deleteMany({ _id: { $in: ids } }),
  ]);
  console.log(`deleted ${u.deletedCount} users, ${o.deletedCount} orders, ${c.deletedCount} carts, ${f.deletedCount} confirmations`);
} else console.log('nothing to delete');
await mongoose.disconnect();
