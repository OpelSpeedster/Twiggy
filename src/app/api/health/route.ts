import { getDb } from "@/lib/db";
import { errorResponse, json } from "@/lib/http";
import { geminiEnabled, geminiModelId } from "@/lib/llm";
import { startOrderSimulator } from "@/lib/simulator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getDb();
    startOrderSimulator();
    const restaurants = db.prepare("SELECT COUNT(*) AS n FROM restaurants").get() as { n: number };
    const dishes = db.prepare("SELECT COUNT(*) AS n FROM dishes").get() as { n: number };
    return json({
      ok: true,
      service: "twiggy-genie",
      restaurants: restaurants.n,
      dishes: dishes.n,
      gemini: geminiEnabled(),
      model: geminiEnabled() ? geminiModelId() : "deterministic-planner-fallback",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
