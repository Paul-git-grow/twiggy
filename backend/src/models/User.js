import mongoose from 'mongoose';

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, trim: true, default: '' },
    diet: { type: String, enum: DIETS, default: 'veg' },
    allergens: { type: [String], default: [] },
    budget: { type: Number, default: 500, min: 0 }, // default per-order budget, in rupees
    address: {
      line: { type: String, default: '' },
      city: { type: String, default: '' },
      lat: Number,
      lng: Number,
    },
    isEval: { type: Boolean, default: false },
  },
  { timestamps: true }
);

userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    delete ret._id;
    delete ret.__v;
    delete ret.passwordHash;
    return ret;
  },
});

export const User = mongoose.model('User', userSchema);
