import { createEvalUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { errorResponse, json } from "@/lib/http";
import { startOrderSimulator } from "@/lib/simulator";
import { assertRateLimit, readJsonBody } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    getDb();
    startOrderSimulator();
    assertRateLimit(request, "eval-token", 180);
    const body = await readJsonBody<Record<string, unknown>>(request, 8192);
    const { user, token } = await createEvalUser({
      diet: typeof body.diet === "string" ? body.diet : undefined,
      allergens: body.allergens,
      city: typeof body.city === "string" ? body.city : undefined,
      budget: body.budget == null ? null : Number(body.budget),
      address: typeof body.address === "string" ? body.address : undefined,
      lat: typeof body.lat === "number" ? body.lat : undefined,
      lng: typeof body.lng === "number" ? body.lng : undefined,
      name: typeof body.name === "string" ? body.name : undefined,
    });
    return json({
      token,
      user: {
        id: user.id,
        diet: user.diet,
        allergens: user.allergens,
        city: user.city,
        budget: user.budget,
        lat: user.lat,
        lng: user.lng,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
