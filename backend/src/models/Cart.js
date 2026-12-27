import mongoose from 'mongoose';

const itemSchema = new mongoose.Schema(
  {
    dish_id: String,
    name: String,
    price: Number, // price snapshot at add time
    quantity: { type: Number, min: 1 },
    veg_type: String,
    spice_level: Number,
    allergens: [String],
    prep_minutes: Number,
  },
  { _id: false }
);

// One active cart per user (unique userId) and one restaurant per cart.
const cartSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    restaurant_id: String,
    items: [itemSchema],
  },
  { timestamps: true }
);

export const Cart = mongoose.model('Cart', cartSchema);
