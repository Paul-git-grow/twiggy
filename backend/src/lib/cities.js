// City centres, used as the default delivery location when a profile only has a city.
export const CITIES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const ALIASES = { bangalore: 'Bengaluru', bangaluru: 'Bengaluru', bengalooru: 'Bengaluru', blr: 'Bengaluru', bombay: 'Mumbai', madras: 'Chennai', 'new delhi': 'Delhi', 'new_delhi': 'Delhi', secunderabad: 'Hyderabad', hyd: 'Hyderabad', poona: 'Pune' };

/** Returns the canonical city name or null. Case-insensitive, accepts common aliases. */
export function normalizeCity(input) {
  if (typeof input !== 'string') return null;
  const key = input.trim().toLowerCase().replace(/,.*$/, '').replace(/\s+(city|india)$/, '').trim();
  if (ALIASES[key]) return ALIASES[key];
  return Object.keys(CITIES).find((c) => c.toLowerCase() === key) || null;
}
