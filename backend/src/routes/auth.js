import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models/User.js';
import { requireAuth, signToken } from '../lib/auth.js';
import { profileFields, withCoordinates } from '../lib/profile.js';
import { pruneCartForProfile } from '../lib/commerce.js';

const router = Router();

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  ...profileFields,
});
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
const updateSchema = z.object(profileFields).strict();

const validate = (schema) => (req, res, next) => {
  const r = schema.safeParse(req.body);
  if (!r.success) {
    return res.status(400).json({ error: 'invalid_request', issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  }
  req.body = r.data;
  next();
};

router.post('/signup', validate(signupSchema), async (req, res, next) => {
  try {
    const { email, password, ...profile } = req.body;
    if (await User.exists({ email })) return res.status(409).json({ error: 'email_taken' });
    const user = await User.create({
      email,
      passwordHash: await bcrypt.hash(password, 10),
      ...profile,
      address: withCoordinates(profile.address),
    });
    res.status(201).json({ token: signToken(user._id), user });
  } catch (e) {
    next(e);
  }
});

router.post('/login', validate(loginSchema), async (req, res, next) => {
  try {
    const user = await User.findOne({ email: req.body.email }).select('+passwordHash');
    // Same response for unknown email and wrong password so emails can't be enumerated.
    const ok = user && (await bcrypt.compare(req.body.password, user.passwordHash));
    if (!ok) return res.status(401).json({ error: 'invalid_credentials' });
    res.json({ token: signToken(user._id), user });
  } catch (e) {
    next(e);
  }
});

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

router.put('/me', requireAuth, validate(updateSchema), async (req, res, next) => {
  try {
    const { address, ...rest } = req.body;
    Object.assign(req.user, rest);
    if (address) {
      const prev = req.user.address?.toObject?.() ?? {};
      const merged = { ...prev, ...address };
      // Moving to another city: the old coordinates belong to the old city, so recompute them from the new one.
      if (address.city && address.city !== prev.city && address.lat == null && address.lng == null) { delete merged.lat; delete merged.lng; }
      req.user.address = withCoordinates(merged);
    }
    await req.user.save();
    // A stricter diet or a new allergen must not leave dishes in the cart that the profile now forbids.
    const removed = rest.diet !== undefined || rest.allergens !== undefined ? await pruneCartForProfile(req.user) : [];
    res.json({ user: req.user, cart_items_removed: removed });
  } catch (e) {
    next(e);
  }
});

export default router;
