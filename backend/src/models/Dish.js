import mongoose from 'mongoose';

const dishSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true }, // D0001..D3000
  restaurant_id: { type: String, required: true, index: true },
  name: String,
  veg_type: { type: String, enum: ['veg', 'egg', 'nonveg'] },
  jain_friendly: Boolean,
  spice_level: { type: Number, min: 1, max: 5 },
  allergens: { type: [String], default: [] },
  price: Number,
  prep_minutes: Number,
  rating: Number,
});

export const Dish = mongoose.model('Dish', dishSchema);
