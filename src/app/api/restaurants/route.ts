import { requireUser } from "@/lib/auth";
import { searchRestaurants } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";
import { getDb } from "@/lib/db";
import { startOrderSimulator } from "@/lib/simulator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    getDb();
    startOrderSimulator();
    const user = requireUser(request);
    const url = new URL(request.url);
    const num = (key: string) => {
      const value = url.searchParams.get(key);
      return value == null || value === "" ? undefined : Number(value);
    };
    const bool = (key: string) => {
      const value = url.searchParams.get(key);
      if (value == null) return undefined;
      return value === "1" || value === "true";
    };
    return json(
      searchRestaurants(user, {
        city: url.searchParams.get("city") || undefined,
        cuisine: url.searchParams.get("cuisine") || undefined,
        query: url.searchParams.get("query") || undefined,
        diet: url.searchParams.get("diet") || undefined,
        veg: bool("veg"),
        veg_only: bool("veg_only"),
        max_price: num("max_price"),
        min_rating: num("min_rating"),
        max_eta_minutes: num("max_eta_minutes"),
        max_spice: num("max_spice"),
        open_only: bool("open_only"),
        limit: num("limit"),
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
