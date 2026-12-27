import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../lib/auth.js';
import { DomainError } from '../lib/errors.js';
import * as svc from '../lib/commerce.js';

const router = Router();
router.use(requireAuth); // every route below is per-user; services always filter by req.user._id

const wrap = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    if (e instanceof DomainError) return res.status(e.status).json({ error: e.code, message: e.message, details: e.details });
    next(e);
  }
};

const parse = (schema, data) => {
  const r = schema.safeParse(data);
  if (!r.success) throw new DomainError('invalid_request', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
};

const bool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);
const num = z.coerce.number();

export const searchSchema = z.object({
  query: z.string().max(100).optional(),
  cuisine: z.string().max(50).optional(),
  city: z.string().max(50).optional(),
  veg_only: bool.optional(),
  max_price: num.positive().optional(),
  min_rating: num.min(0).max(5).optional(),
  max_eta_minutes: num.positive().optional(),
  min_spice: num.int().min(1).max(5).optional(),
  max_spice: num.int().min(1).max(5).optional(),
  include_closed: bool.optional(),
  limit: num.int().min(1).max(25).optional(),
});
export const addSchema = z.object({
  dish_id: z.string().regex(/^D\d{4}$/),
  quantity: z.number().int().min(0).max(20).default(1),
  mode: z.enum(['add', 'set']).default('add'),
  replace_cart: z.boolean().default(false),
});
export const placeSchema = z.object({ confirmation_id: z.string(), confirm_high_value: z.boolean().default(false) });

router.get('/restaurants', wrap((req) => svc.searchRestaurants(req.user, parse(searchSchema, req.query))));
router.get('/restaurants/:id/menu', wrap((req) => svc.getMenu(req.user, req.params.id)));

router.get('/cart', wrap((req) => svc.viewCart(req.user)));
router.post('/cart/items', wrap((req) => svc.addToCart(req.user, parse(addSchema, req.body))));
router.delete('/cart', wrap((req) => svc.clearCart(req.user)));

router.post('/orders/preview', wrap((req) => svc.previewOrder(req.user)));
router.post('/orders', wrap((req) => {
  const b = parse(placeSchema, req.body);
  return svc.placeOrder(req.user, b.confirmation_id, { confirm_high_value: b.confirm_high_value });
}));
router.get('/orders', wrap((req) => svc.listOrders(req.user)));
router.get('/orders/:id', wrap((req) => svc.trackOrder(req.user, req.params.id)));
router.post('/orders/:id/cancel', wrap((req) => svc.cancelOrder(req.user, req.params.id)));

export default router;
