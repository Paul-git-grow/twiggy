// Safety rules that live in code. The REST API and the MCP tools both go through these,
// so no agent or prompt can bypass them.
import { normalizeAllergens } from './allergens.js';

export const HIGH_VALUE_THRESHOLD = 2000; // rupees: above this the user must confirm again
export const MAX_QTY_PER_DISH = 20;
export const CONFIRMATION_TTL_SECONDS = 300;

/** Returns a violation message if the dish breaks the diet, else null. */
export function dietViolation(diet, dish) {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg' ? null : `"${dish.name}" is not vegetarian`;
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly ? null : `"${dish.name}" is not Jain-friendly`;
    case 'eggetarian':
      return dish.veg_type === 'nonveg' ? `"${dish.name}" contains meat/fish` : null;
    case 'nonveg':
      return null;
    default:
      return `unknown diet "${diet}"`;
  }
}

export function allergenHits(userAllergens, dish) {
  const mine = new Set(normalizeAllergens(userAllergens));
  return (dish.allergens || []).filter((a) => mine.has(a));
}

/** @returns {{ ok: boolean, violations: {code: string, message: string}[] }} */
export function checkDish(user, dish) {
  const violations = [];
  const d = dietViolation(user.diet, dish);
  if (d) violations.push({ code: 'diet', message: d });
  const hits = allergenHits(user.allergens, dish);
  if (hits.length) violations.push({ code: 'allergen', message: `"${dish.name}" contains ${hits.join(', ')}, which you are allergic to` });
  return { ok: violations.length === 0, violations };
}

export const isHighValue = (total) => total > HIGH_VALUE_THRESHOLD;
