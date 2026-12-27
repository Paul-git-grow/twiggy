import { z } from 'zod';
import { DIETS } from '../models/User.js';
import { normalizeAllergens } from './allergens.js';
import { CITIES, normalizeCity } from './cities.js';

const city = z
  .string()
  .transform((v, ctx) => {
    const c = normalizeCity(v);
    if (!c) ctx.addIssue({ code: 'custom', message: `city must be one of: ${Object.keys(CITIES).join(', ')}` });
    return c;
  });

/** Accepts "Veg", "vegetarian", "non-veg", "non_vegetarian", "egg" ... and maps them to the four stored diets. */
export function normalizeDiet(v) {
  if (typeof v !== 'string') return v;
  const k = v.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const map = { veg: 'veg', vegetarian: 'veg', pureveg: 'veg', jain: 'jain', eggetarian: 'eggetarian', egg: 'eggetarian', ovo: 'eggetarian', nonveg: 'nonveg', nonvegetarian: 'nonveg', nveg: 'nonveg', meat: 'nonveg' };
  return map[k] ?? v;
}
export const dietField = z.preprocess(normalizeDiet, z.enum(DIETS));
/** A number, or a numeric string such as "500" or "₹500". */
export const numberLike = z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(/[₹,\s]|rs\.?/gi, ''))) ? Number(v.replace(/[₹,\s]|rs\.?/gi, '')) : v), z.number());

const allergens = z.preprocess((v) => (v == null ? [] : typeof v === 'string' ? v.split(/[,;]/).map((x) => x.trim()).filter(Boolean) : v), z.array(z.string().min(1)).max(20)).transform(normalizeAllergens);

export const addressSchema = z.object({
  line: z.string().max(200).optional(),
  city: city.optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

export const profileFields = {
  name: z.string().max(100).optional(),
  diet: dietField.optional(),
  allergens: allergens.optional(),
  budget: numberLike.pipe(z.number().positive().max(100000)).optional(),
  address: addressSchema.optional(),
};

/** Fills lat/lng from the city centre when the address has a city but no coordinates. */
export function withCoordinates(address) {
  if (!address) return address;
  const out = { ...address };
  if (out.city && (out.lat == null || out.lng == null)) {
    const c = CITIES[out.city];
    out.lat = c.lat;
    out.lng = c.lng;
  }
  return out;
}
