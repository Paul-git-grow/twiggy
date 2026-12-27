// Delivery ETA = prep time + travel time.
// Travel time is distance based: great-circle distance, ~24 km/h average city speed
// (2.5 min per km) plus a flat 3 minute pickup/handoff buffer.
export const MIN_PER_KM = 2.5;
export const HANDOFF_MINUTES = 3;

export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (km) => HANDOFF_MINUTES + Math.ceil(km * MIN_PER_KM);
export const etaMinutes = (prepMinutes, km) => prepMinutes + travelMinutes(km);
