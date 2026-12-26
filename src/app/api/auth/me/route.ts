import { requireUser } from "@/lib/auth";
import { errorResponse, json } from "@/lib/http";
import { getFavorites } from "@/lib/commerce";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    return json({ ok: true, user, favorites: getFavorites(user) });
  } catch (error) {
    return errorResponse(error);
  }
}
