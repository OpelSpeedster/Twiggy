import { requireUser } from "@/lib/auth";
import { getFavorites, listOrders, searchRestaurants, viewCart } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";
import { startOrderSimulator } from "@/lib/simulator";
import { weatherChips, weatherForCity } from "@/lib/weather";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function istHour() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 5.5 * 3600000).getHours();
}

export async function GET(request: Request) {
  try {
    startOrderSimulator();
    const user = requireUser(request);
    const favorites = getFavorites(user);
    const hour = istHour();
    const chips: string[] = [];
    if (hour < 11) chips.push("light breakfast under 250", "filter coffee and idli");
    else if (hour < 16) chips.push("quick veg lunch under 300", "jain thali if you can");
    else if (hour < 20) chips.push("spicy evening snack", "something nice");
    else chips.push("dinner for two", "late night biryani");
    chips.push("bhai kuch spicy veg mangwa de 300 ke andar");
    const weather = await weatherForCity(user.city);
    chips.push(...weatherChips(weather.summary));
    if (favorites.usual_prompt) chips.unshift(favorites.usual_prompt);
    const nearby = searchRestaurants(user, { city: user.city, open_only: true, limit: 6 });
    return json({
      ok: true,
      user,
      cart: viewCart(user).data,
      orders: listOrders(user),
      favorites,
      chips,
      weather,
      nearby: nearby.data.restaurants,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
