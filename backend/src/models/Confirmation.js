import mongoose from 'mongoose';

// Created by preview_order, consumed exactly once by place_order. Stored server-side, so a
// client (or an LLM) cannot invent, edit or replay one.
const confirmationSchema = new mongoose.Schema({
  confirmation_id: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  cart_hash: { type: String, required: true },
  total: Number,
  high_value: Boolean,
  expires_at: { type: Date, required: true },
  consumed: { type: Boolean, default: false },
  consumed_at: Date,
  created_at: { type: Date, default: Date.now, expires: 3600 }, // purge after an hour
});

export const Confirmation = mongoose.model('Confirmation', confirmationSchema);
