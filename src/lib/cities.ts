export const CITY_COORDS: Record<string, { lat: number; lng: number; label: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, label: "Bengaluru" },
  Bangalore: { lat: 12.9716, lng: 77.5946, label: "Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, label: "Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, label: "Delhi" },
  "New Delhi": { lat: 28.6139, lng: 77.209, label: "Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, label: "Hyderabad" },
  Chennai: { lat: 13.0827, lng: 80.2707, label: "Chennai" },
  Pune: { lat: 18.5204, lng: 73.8567, label: "Pune" },
};

export const SUPPORTED_CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export function normalizeCity(city?: string | null): string {
  if (!city) return "Bengaluru";
  const trimmed = city.trim();
  const hit = Object.keys(CITY_COORDS).find(
    (key) => key.toLowerCase() === trimmed.toLowerCase(),
  );
  return hit ? CITY_COORDS[hit].label : trimmed;
}

export function coordsForCity(city?: string | null): { lat: number; lng: number } {
  const normalized = normalizeCity(city);
  const hit =
    CITY_COORDS[normalized] ||
    Object.values(CITY_COORDS).find((c) => c.label === normalized);
  return hit ? { lat: hit.lat, lng: hit.lng } : CITY_COORDS.Bengaluru;
}
