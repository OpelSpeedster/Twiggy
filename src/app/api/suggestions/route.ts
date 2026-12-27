import { requireUser } from "@/lib/auth";
import { getFavorites } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";
import { weatherChips, weatherForCity } from "@/lib/weather";

export const runtime = "nodejs";

function istHour() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 5.5 * 3600000).getHours();
}

export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const hour = istHour();
    const favorites = getFavorites(user);
    const weather = await weatherForCity(user.city);
    const chips: string[] = [];
    if (hour < 11) chips.push("light breakfast under 250", "filter coffee and idli");
    else if (hour < 16) chips.push("quick veg lunch under 300", "jain thali if you can");
    else if (hour < 20) chips.push("spicy evening snack", "something nice");
    else chips.push("dinner for two", "late night biryani");
    chips.push(`bhai kuch spicy veg mangwa de 300 ke andar`);
    chips.push(...weatherChips(weather.summary));
    if (favorites.usual_prompt) chips.unshift(favorites.usual_prompt);
    return json({
      ok: true,
      ist_hour: hour,
      weather_vibe: weather.summary,
      weather,
      chips,
      favorites,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
