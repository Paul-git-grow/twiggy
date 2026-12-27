import mongoose from 'mongoose';

const orderSchema = new mongoose.Schema(
  {
    order_id: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    restaurant_id: String,
    restaurant_name: String,
    items: [
      {
        _id: false,
        dish_id: String,
        name: String,
        price: Number,
        quantity: Number,
      },
    ],
    total: Number,
    status: {
      type: String,
      enum: ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
      default: 'PLACED',
    },
    history: [{ _id: false, status: String, at: Date }],
    placed_at: { type: Date, default: Date.now },
    prep_minutes: Number,
    travel_minutes: Number,
    eta_minutes: Number,
    schedule: { type: Map, of: Number }, // seconds after placed_at at which each status starts
    address: { line: String, city: String, lat: Number, lng: Number },
    confirmation_id: String,
    cancelled_at: Date,
  },
  { timestamps: true }
);

export const Order = mongoose.model('Order', orderSchema);
