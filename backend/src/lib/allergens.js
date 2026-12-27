// Canonical allergen tags used in the dataset.
export const CANONICAL_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish'];

const SYNONYMS = {
  peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut',
  treenut: 'tree_nut', treenuts: 'tree_nut', tree_nuts: 'tree_nut', 
  cashew: 'tree_nut', cashews: 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut', walnut: 'tree_nut', walnuts: 'tree_nut', pistachio: 'tree_nut', pistachios: 'tree_nut', hazelnut: 'tree_nut', pecan: 'tree_nut', tree_nut_allergy: 'tree_nut', treenut_allergy: 'tree_nut',
  milk: 'dairy', lactose: 'dairy', cheese: 'dairy', paneer: 'dairy', curd: 'dairy', yogurt: 'dairy', yoghurt: 'dairy', ghee: 'dairy', butter: 'dairy', cream: 'dairy', whey: 'dairy', dairy_products: 'dairy', milk_products: 'dairy',
  eggs: 'egg', omelette: 'egg', omelet: 'egg',
  wheat: 'gluten', glutens: 'gluten', maida: 'gluten', flour: 'gluten',
  soya: 'soy', soybean: 'soy', soybeans: 'soy',
  prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', crab: 'shellfish', seafood: 'shellfish', lobster: 'shellfish', oyster: 'shellfish', oysters: 'shellfish', mussels: 'shellfish', clam: 'shellfish', clams: 'shellfish', shell_fish: 'shellfish',
};

// "nut"/"nuts" is ambiguous, so be conservative and treat it as both peanut and tree_nut.
const EXPANSIONS = { nut: ['tree_nut', 'peanut'], nuts: ['tree_nut', 'peanut'] };

export function normalizeAllergen(raw) {
  const k = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (EXPANSIONS[k]) return EXPANSIONS[k];
  if (k === 'nut_allergy' || k === 'nuts_allergy') return EXPANSIONS.nuts;
  return [SYNONYMS[k] || k];
}

export function normalizeAllergens(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.flatMap(normalizeAllergen).filter(Boolean))];
}
