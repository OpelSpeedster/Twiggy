import { requireUser } from "@/lib/auth";
import { searchDishes } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const url = new URL(request.url);
    const num = (key: string) => {
      const value = url.searchParams.get(key);
      return value == null || value === "" ? undefined : Number(value);
    };
    return json(
      searchDishes(user, {
        query: url.searchParams.get("query") || undefined,
        cuisine: url.searchParams.get("cuisine") || undefined,
        city: url.searchParams.get("city") || user.city,
        max_price: num("max_price"),
        max_spice: num("max_spice"),
        min_spice: num("min_spice"),
        limit: num("limit"),
      }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
