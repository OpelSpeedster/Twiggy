const EARTH_KM = 6371;
const CITY_SPEED_KMH = 22;
const MIN_TRAVEL_MINUTES = 8;

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function travelMinutes(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
): number {
  const km = haversineKm(fromLat, fromLng, toLat, toLng);
  const minutes = Math.ceil((km / CITY_SPEED_KMH) * 60);
  return Math.max(MIN_TRAVEL_MINUTES, minutes);
}

export function deliveryEtaMinutes(
  prepMinutes: number,
  restaurantLat: number,
  restaurantLng: number,
  userLat: number,
  userLng: number,
): number {
  return prepMinutes + travelMinutes(restaurantLat, restaurantLng, userLat, userLng);
}
