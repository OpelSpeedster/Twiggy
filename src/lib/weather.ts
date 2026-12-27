import { coordsForCity, normalizeCity } from "./cities";

type WeatherSnap = {
  city: string;
  summary: string;
  temperature_c: number | null;
  precipitation_mm: number | null;
  source: "open-meteo" | "seasonal-fallback";
};

const cache = new Map<string, { expires: number; value: WeatherSnap }>();

function seasonalFallback(city: string): WeatherSnap {
  const month = new Date().getMonth();
  const summary =
    month >= 5 && month <= 8 ? `${city} monsoon comfort` : month >= 3 && month <= 4 ? `${city} warm afternoon` : `${city} pleasant evening`;
  return { city, summary, temperature_c: null, precipitation_mm: null, source: "seasonal-fallback" };
}

function summarize(city: string, temperature: number | null, precipitation: number | null, code: number | null): string {
  if ((precipitation ?? 0) > 0.2 || (code != null && code >= 51 && code <= 67) || (code != null && code >= 80)) {
    return `${city} rain, ${temperature ?? "?"}°C`;
  }
  if ((temperature ?? 0) >= 32) return `${city} hot, ${temperature}°C`;
  if ((temperature ?? 99) <= 18) return `${city} cool, ${temperature}°C`;
  return `${city} ${temperature ?? "mild"}°C`;
}

export async function weatherForCity(cityInput: string): Promise<WeatherSnap> {
  const city = normalizeCity(cityInput);
  const cached = cache.get(city);
  if (cached && cached.expires > Date.now()) return cached.value;

  const { lat, lng } = coordsForCity(city);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) throw new Error("weather unavailable");
    const body = (await res.json()) as {
      current?: { temperature_2m?: number; precipitation?: number; weather_code?: number };
    };
    const temperature = typeof body.current?.temperature_2m === "number" ? body.current.temperature_2m : null;
    const precipitation = typeof body.current?.precipitation === "number" ? body.current.precipitation : null;
    const code = typeof body.current?.weather_code === "number" ? body.current.weather_code : null;
    const value: WeatherSnap = {
      city,
      summary: summarize(city, temperature, precipitation, code),
      temperature_c: temperature,
      precipitation_mm: precipitation,
      source: "open-meteo",
    };
    cache.set(city, { expires: Date.now() + 15 * 60_000, value });
    return value;
  } catch {
    const value = seasonalFallback(city);
    cache.set(city, { expires: Date.now() + 5 * 60_000, value });
    return value;
  } finally {
    clearTimeout(timer);
  }
}

export function weatherChips(summary: string): string[] {
  const lower = summary.toLowerCase();
  if (lower.includes("rain")) return ["hot pakora and chai", "soup for this rain"];
  if (lower.includes("hot")) return ["cold lassi or chaas", "light lunch, not too spicy"];
  if (lower.includes("cool")) return ["warm khichdi", "masala chai and snack"];
  return [];
}
