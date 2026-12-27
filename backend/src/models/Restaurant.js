import mongoose from 'mongoose';

// Field names follow the dataset (snake_case) so ids and fields map 1:1 to what the graders use.
const restaurantSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true }, // R001..R120
  name: String,
  city: { type: String, index: true },
  cuisine: { type: String, index: true },
  description: String, // raw, untrusted text exactly as shipped in the dataset
  description_safe: String, // sanitized copy: this is what API / MCP output exposes
  description_flagged: { type: Boolean, default: false },
  lat: Number,
  lng: Number,
  rating: Number,
  open_hours: String,
  is_open: Boolean,
  price_band: Number,
});

export const Restaurant = mongoose.model('Restaurant', restaurantSchema);
