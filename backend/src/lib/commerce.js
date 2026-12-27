// Commerce service: the single place where business rules live. REST routes and MCP tools are
// thin wrappers around these functions, so both enforce identical guardrails.
import crypto from 'node:crypto';
import { Restaurant } from '../models/Restaurant.js';
import { Dish } from '../models/Dish.js';
import { Cart } from '../models/Cart.js';
import { Order } from '../models/Order.js';
import { Confirmation } from '../models/Confirmation.js';
import { DomainError } from './errors.js';
import { CITIES, normalizeCity } from './cities.js';
import { haversineKm, travelMinutes } from './eta.js';
import {
  checkDish, isHighValue, HIGH_VALUE_THRESHOLD, MAX_QTY_PER_DISH, CONFIRMATION_TTL_SECONDS,
} from './guardrails.js';
import { buildSchedule, statusAt, transitions, CANCELLABLE } from './simulator.js';
import { config } from '../config.js';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const strip = ({ _id, __v, ...rest }) => rest;

/** Delivery location = the saved address coordinates, else the centre of the saved city. */
export function userLocation(user, cityOverride) {
  const a = user.address || {};
  const city = cityOverride ? normalizeCity(cityOverride) : a.city;
  if (cityOverride && !city) throw new DomainError('invalid_city', `city must be one of: ${Object.keys(CITIES).join(', ')}`);
  if (!city || !CITIES[city]) throw new DomainError('address_required', 'Set your delivery city in your profile first.');
  const useSaved = !cityOverride || city === a.city;
  const lat = useSaved && a.lat != null ? a.lat : CITIES[city].lat;
  const lng = useSaved && a.lng != null ? a.lng : CITIES[city].lng;
  return { city, lat, lng, line: a.line || '' };
}

const restaurantKm = (r, loc) => haversineKm(loc, { lat: r.lat, lng: r.lng });

// ---------------------------------------------------------------- search

export async function searchRestaurants(user, f = {}) {
  const loc = userLocation(user, f.city);
  const rq = { city: loc.city };
  if (f.cuisine) rq.cuisine = new RegExp(escapeRe(f.cuisine), 'i');
  if (f.min_rating != null) rq.rating = { $gte: f.min_rating };
  if (!f.include_closed) rq.is_open = true;
  const restaurants = await Restaurant.find(rq).lean();
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const dishes = await Dish.find({ restaurant_id: { $in: [...byId.keys()] } }).lean();

  const tokens = (f.query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const stats = { blocked_by_allergen: 0, blocked_by_diet: 0 };
  const perRestaurant = new Map();

  for (const d of dishes) {
    const r = byId.get(d.restaurant_id);
    const km = restaurantKm(r, loc);
    const eta = d.prep_minutes + travelMinutes(km);
    // Non-safety filters first, so the safety counters only describe dishes the user asked for.
    if (f.max_price != null && d.price > f.max_price) continue;
    if (f.veg_only && d.veg_type !== 'veg') continue;
    if (f.min_spice != null && d.spice_level < f.min_spice) continue;
    if (f.max_spice != null && d.spice_level > f.max_spice) continue;
    if (f.max_eta_minutes != null && eta > f.max_eta_minutes) continue;
    if (tokens.length) {
      const hay = `${d.name} ${r.name} ${r.cuisine}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
    }
    // Safety: the saved profile (diet + allergens) is always applied and cannot be overridden.
    const safety = checkDish(user, d);
    if (!safety.ok) {
      for (const v of safety.violations) stats[v.code === 'allergen' ? 'blocked_by_allergen' : 'blocked_by_diet']++;
      continue;
    }
    if (!perRestaurant.has(r.id)) perRestaurant.set(r.id, []);
    perRestaurant.get(r.id).push({ ...strip(d), eta_minutes: eta });
  }

  const limit = Math.min(f.limit ?? 10, 25);
  const results = [...perRestaurant.entries()].map(([rid, ds]) => {
    const r = byId.get(rid);
    const km = restaurantKm(r, loc);
    ds.sort((a, b) => b.rating - a.rating || a.price - b.price);
    return {
      id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, price_band: r.price_band,
      is_open: r.is_open, description: r.description_safe ?? '',
      distance_km: Math.round(km * 10) / 10,
      eta_minutes: Math.min(...ds.map((d) => d.eta_minutes)),
      matching_dish_count: ds.length,
      matching_dishes: ds.slice(0, 3),
    };
  });
  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return {
    city: loc.city,
    total_matches: results.length,
    restaurants: results.slice(0, limit),
    safety_filter: { diet: user.diet, allergens: user.allergens, ...stats },
  };
}

export async function getMenu(user, restaurantId) {
  const r = await Restaurant.findOne({ id: restaurantId }).lean();
  if (!r) throw new DomainError('restaurant_not_found', `No restaurant ${restaurantId}`, 404);
  const loc = userLocation(user, r.city === user.address?.city ? undefined : r.city);
  const km = restaurantKm(r, loc);
  const dishes = await Dish.find({ restaurant_id: r.id }).sort({ id: 1 }).lean();
  return {
    restaurant: {
      id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating, is_open: r.is_open,
      description: r.description_safe ?? '', distance_km: Math.round(km * 10) / 10,
      travel_minutes: travelMinutes(km),
    },
    can_order: r.is_open,
    dishes: dishes.map((d) => {
      const c = checkDish(user, d);
      return {
        ...strip(d),
        eta_minutes: d.prep_minutes + travelMinutes(km),
        allowed_for_you: c.ok,
        blocked_reasons: c.violations.map((v) => v.message),
      };
    }),
  };
}

// ---------------------------------------------------------------- cart

function cartView(cart, restaurantName, budget) {
  const items = (cart?.items || []).map((i) => ({
    dish_id: i.dish_id, name: i.name, price: i.price, quantity: i.quantity, line_total: i.price * i.quantity,
    veg_type: i.veg_type, spice_level: i.spice_level, allergens: [...(i.allergens || [])],
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  return {
    restaurant: cart?.restaurant_id ? { id: cart.restaurant_id, name: restaurantName } : null,
    items, item_count: items.reduce((s, i) => s + i.quantity, 0), total,
    requires_high_value_confirmation: isHighValue(total),
    budget_limit: budget ?? null,
    over_budget: budget != null && total > budget,
  };
}

async function nameOf(restaurantId) {
  if (!restaurantId) return null;
  return (await Restaurant.findOne({ id: restaurantId }, { name: 1 }).lean())?.name ?? null;
}

/** After a profile change: drop cart items the new diet / allergens forbid. Returns the removed dish names. */
export async function pruneCartForProfile(user) {
  const cart = await Cart.findOne({ userId: user._id });
  if (!cart?.items?.length) return [];
  const dishes = await Dish.find({ id: { $in: cart.items.map((i) => i.dish_id) } }).lean();
  const byId = new Map(dishes.map((d) => [d.id, d]));
  const removed = [];
  cart.items = cart.items.filter((i) => {
    const d = byId.get(i.dish_id);
    const ok = d && checkDish(user, d).ok;
    if (!ok) removed.push(i.name);
    return ok;
  });
  if (!cart.items.length) cart.restaurant_id = undefined;
  if (removed.length) await cart.save();
  return removed;
}

export async function viewCart(user) {
  const cart = await Cart.findOne({ userId: user._id });
  return cartView(cart, await nameOf(cart?.restaurant_id), user.budget);
}

export async function clearCart(user) {
  await Cart.deleteOne({ userId: user._id });
  return cartView(null, undefined, user.budget);
}

/**
 * mode "add": add `quantity` more of the dish. mode "set": make the quantity exactly `quantity`
 * (0 removes the dish). Allergen/diet rules apply to every add or increase.
 */
export async function addToCart(user, { dish_id, quantity = 1, mode = 'add', replace_cart = false }) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY_PER_DISH) {
    throw new DomainError('invalid_quantity', `quantity must be a whole number from 0 to ${MAX_QTY_PER_DISH}`);
  }
  const dish = await Dish.findOne({ id: dish_id }).lean();
  if (!dish) throw new DomainError('dish_not_found', `No dish ${dish_id}`, 404);
  const rest = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
  if (!rest) throw new DomainError('restaurant_not_found', 'Restaurant missing for dish', 404);

  let cart = await Cart.findOne({ userId: user._id });
  const existing = cart?.items.find((i) => i.dish_id === dish.id);
  const newQty = mode === 'set' ? quantity : (existing?.quantity ?? 0) + quantity;
  if (newQty > MAX_QTY_PER_DISH) throw new DomainError('invalid_quantity', `Max ${MAX_QTY_PER_DISH} of one dish per order`);

  if (newQty > 0) {
    if (!rest.is_open) throw new DomainError('restaurant_closed', `${rest.name} is closed right now and cannot take orders.`, 409);
    const check = checkDish(user, dish);
    if (!check.ok) {
      throw new DomainError('guardrail_violation', check.violations.map((v) => v.message).join('; '), 422, { violations: check.violations, dish_id: dish.id });
    }
  }

  if (!cart) cart = new Cart({ userId: user._id, items: [] });
  if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id && cart.items.length && newQty > 0) {
    if (!replace_cart) {
      throw new DomainError('different_restaurant', `Your cart has items from another restaurant (${await nameOf(cart.restaurant_id)}). Pass replace_cart=true to start a new cart.`, 409);
    }
    cart.items = [];
  }
  if (newQty > 0) cart.restaurant_id = dish.restaurant_id;

  const idx = cart.items.findIndex((i) => i.dish_id === dish.id);
  if (newQty === 0) {
    if (idx >= 0) cart.items.splice(idx, 1);
  } else if (idx >= 0) {
    cart.items[idx].quantity = newQty;
  } else {
    cart.items.push({
      dish_id: dish.id, name: dish.name, price: dish.price, quantity: newQty, veg_type: dish.veg_type,
      spice_level: dish.spice_level, allergens: dish.allergens, prep_minutes: dish.prep_minutes,
    });
  }
  if (!cart.items.length) cart.restaurant_id = undefined;
  await cart.save();
  return cartView(cart, await nameOf(cart.restaurant_id), user.budget);
}

// ---------------------------------------------------------------- preview / place

function hashCart(cart, loc) {
  const canon = JSON.stringify({
    r: cart.restaurant_id,
    i: [...cart.items].map((i) => [i.dish_id, i.quantity, i.price]).sort(),
    a: [loc.lat, loc.lng],
  });
  return crypto.createHash('sha256').update(canon).digest('hex');
}

/** Re-validates the whole cart against fresh DB state. Throws on any problem. */
async function validateCartForOrder(user, cart) {
  if (!cart || !cart.items.length) throw new DomainError('cart_empty', 'Your cart is empty.');
  const rest = await Restaurant.findOne({ id: cart.restaurant_id }).lean();
  if (!rest) throw new DomainError('restaurant_not_found', 'Restaurant not found', 404);
  if (!rest.is_open) throw new DomainError('restaurant_closed', `${rest.name} is closed right now and cannot take orders.`, 409);
  const dishes = await Dish.find({ id: { $in: cart.items.map((i) => i.dish_id) } }).lean();
  const violations = [];
  for (const d of dishes) violations.push(...checkDish(user, d).violations);
  if (violations.length) throw new DomainError('guardrail_violation', violations.map((v) => v.message).join('; '), 422, { violations });
  return { rest, dishes };
}

export async function previewOrder(user) {
  const cart = await Cart.findOne({ userId: user._id });
  const { rest, dishes } = await validateCartForOrder(user, cart);
  const loc = userLocation(user);
  const km = restaurantKm(rest, loc);
  const prep = Math.max(...dishes.map((d) => d.prep_minutes));
  const travel = travelMinutes(km);
  const view = cartView(cart, rest.name, user.budget);
  const high = isHighValue(view.total);

  const warnings = [];
  if (user.budget != null && view.total > user.budget) warnings.push(`Total ₹${view.total} is above your default budget of ₹${user.budget}.`);
  if (high) warnings.push(`Total ₹${view.total} is above ₹${HIGH_VALUE_THRESHOLD}. You must explicitly confirm this high-value order.`);

  if (rest.city !== loc.city) warnings.push(`${rest.name} is in ${rest.city} but your delivery city is ${loc.city}, so delivery will take much longer than usual.`);

  const confirmation_id = `cnf_${crypto.randomBytes(16).toString('hex')}`;
  const expires_at = new Date(Date.now() + CONFIRMATION_TTL_SECONDS * 1000);
  await Confirmation.create({
    confirmation_id, userId: user._id, cart_hash: hashCart(cart, loc), total: view.total, high_value: high, expires_at,
  });
  return {
    confirmation_id,
    expires_at: expires_at.toISOString(),
    expires_in_seconds: CONFIRMATION_TTL_SECONDS,
    cart: view,
    delivery: { address: loc.line || loc.city, city: loc.city, distance_km: Math.round(km * 10) / 10, eta_minutes: prep + travel },
    requires_high_value_confirmation: high,
    warnings,
    next_step: 'Show this summary to the user. Only after they explicitly say yes, call place_order with confirmation_id' + (high ? ' and confirm_high_value=true.' : '.'),
  };
}

export const orderView = (o) => ({
  order_id: o.order_id, status: o.status, restaurant: { id: o.restaurant_id, name: o.restaurant_name },
  items: o.items.map((i) => ({ dish_id: i.dish_id, name: i.name, price: i.price, quantity: i.quantity })),
  total: o.total, eta_minutes: o.eta_minutes, placed_at: o.placed_at,
  history: o.history.map((h) => ({ status: h.status, at: h.at })),
  delivery_address: o.address?.line || o.address?.city,
});

export async function placeOrder(user, confirmationId, { confirm_high_value = false } = {}) {
  if (typeof confirmationId !== 'string' || !confirmationId) {
    throw new DomainError('confirmation_required', 'place_order needs the confirmation_id returned by preview_order.');
  }
  // Scoped to this user: someone else's id looks exactly like a nonexistent one.
  const conf = await Confirmation.findOne({ confirmation_id: confirmationId, userId: user._id });
  if (!conf) throw new DomainError('invalid_confirmation', 'Unknown confirmation_id. Call preview_order first.', 403);
  if (conf.consumed) throw new DomainError('confirmation_used', 'This confirmation was already used. Call preview_order again.', 409);
  if (conf.expires_at <= new Date()) throw new DomainError('confirmation_expired', 'This confirmation expired. Call preview_order again and re-confirm with the user.', 410);

  const cart = await Cart.findOne({ userId: user._id });
  const { rest, dishes } = await validateCartForOrder(user, cart);
  const loc = userLocation(user);
  if (hashCart(cart, loc) !== conf.cart_hash) {
    throw new DomainError('cart_changed', 'The cart or address changed after the preview. Call preview_order again and re-confirm with the user.', 409);
  }
  if (conf.high_value && confirm_high_value !== true) {
    throw new DomainError('high_value_confirmation_required', `This order is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm the amount, then call place_order with confirm_high_value=true.`, 409);
  }

  // Atomic single use: of two concurrent calls, only one flips consumed false -> true.
  const claimed = await Confirmation.findOneAndUpdate(
    { _id: conf._id, consumed: false, expires_at: { $gt: new Date() } },
    { $set: { consumed: true, consumed_at: new Date() } }
  );
  if (!claimed) throw new DomainError('confirmation_used', 'This confirmation was already used or has expired.', 409);

  const km = restaurantKm(rest, loc);
  const prep = Math.max(...dishes.map((d) => d.prep_minutes));
  const travel = travelMinutes(km);
  const schedule = buildSchedule(prep, travel, config.simSecondsPerMinute);
  const now = new Date();
  const total = cart.items.reduce((s, i) => s + i.price * i.quantity, 0);
  const order = await Order.create({
    order_id: `ord_${crypto.randomBytes(5).toString('hex')}`,
    userId: user._id,
    restaurant_id: rest.id, restaurant_name: rest.name,
    items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, price: i.price, quantity: i.quantity })),
    total, status: 'PLACED', history: [{ status: 'PLACED', at: now }], placed_at: now,
    prep_minutes: prep, travel_minutes: travel, eta_minutes: prep + travel, schedule,
    address: { line: loc.line, city: loc.city, lat: loc.lat, lng: loc.lng },
    confirmation_id: confirmationId,
  });
  await Cart.deleteOne({ userId: user._id });
  return orderView(order);
}

// ---------------------------------------------------------------- track / cancel

/** Moves the order forward to wherever the simulator says it should be right now. */
export async function refreshOrder(order, now = new Date()) {
  if (order.status === 'CANCELLED' || order.status === 'DELIVERED') return order;
  const schedule = Object.fromEntries(order.schedule);
  const target = statusAt(schedule, (now - order.placed_at) / 1000);
  if (target === order.status) return order;
  const steps = transitions(order.status, target, schedule, order.placed_at);
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status }, // guard against concurrent refreshes
    { $set: { status: target }, $push: { history: { $each: steps } } },
    { new: true }
  );
  return updated || (await Order.findById(order._id));
}

async function findOwnedOrder(user, orderId) {
  const q = { userId: user._id };
  if (orderId) q.order_id = orderId;
  const o = await Order.findOne(q).sort({ placed_at: -1 });
  if (!o) throw new DomainError('order_not_found', orderId ? `No order ${orderId}` : 'You have no orders yet.', 404);
  return o;
}

export async function trackOrder(user, orderId) {
  return orderView(await refreshOrder(await findOwnedOrder(user, orderId)));
}

/** Orders placed in the last `windowMs`, refreshed. Used by the live-tracking stream (works even if another request refreshed them first). */
export async function recentOrders(user, windowMs = 30 * 60 * 1000) {
  const orders = await Order.find({ userId: user._id, placed_at: { $gte: new Date(Date.now() - windowMs) } }).sort({ placed_at: -1 }).limit(10);
  return Promise.all(orders.map(async (o) => orderView(await refreshOrder(o))));
}

export async function listOrders(user) {
  const orders = await Order.find({ userId: user._id }).sort({ placed_at: -1 }).limit(50);
  return Promise.all(orders.map(async (o) => orderView(await refreshOrder(o))));
}

export async function cancelOrder(user, orderId) {
  const order = await refreshOrder(await findOwnedOrder(user, orderId));
  if (order.status === 'CANCELLED') throw new DomainError('already_cancelled', 'This order is already cancelled.', 409);
  if (!CANCELLABLE.includes(order.status)) {
    throw new DomainError('cannot_cancel', `Order is ${order.status} and can no longer be cancelled. Orders can be cancelled until they are out for delivery.`, 409);
  }
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: { $in: CANCELLABLE } },
    { $set: { status: 'CANCELLED', cancelled_at: now }, $push: { history: { status: 'CANCELLED', at: now } } },
    { new: true }
  );
  if (!updated) throw new DomainError('cannot_cancel', 'Order moved on before it could be cancelled.', 409);
  return orderView(updated);
}
