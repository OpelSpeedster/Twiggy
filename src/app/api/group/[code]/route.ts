import { requireUser } from "@/lib/auth";
import { addGroupItem, checkoutGroupToHostCart, getGroup, joinGroup } from "@/lib/groups";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    return json({ ok: true, group: getGroup(code) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const user = requireUser(request);
    const { code } = await context.params;
    const body = await request.json().catch(() => ({}));
    if (body.action === "join") return json({ ok: true, group: joinGroup(user, code, body.display_name) });
    if (body.action === "add") return json({ ok: true, group: addGroupItem(user, code, body.dish_id, body.quantity ?? 1) });
    if (body.action === "checkout") {
      const result = checkoutGroupToHostCart(user, code);
      return json(result, result.ok ? 200 : 400);
    }
    return json({ ok: false, error: "Unknown action" }, 400);
  } catch (error) {
    return errorResponse(error);
  }
}
