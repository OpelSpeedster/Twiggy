import { requireUser } from "@/lib/auth";
import { listOrders, placeOrder } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";
import { startOrderSimulator } from "@/lib/simulator";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    startOrderSimulator();
    const user = requireUser(request);
    return json({ ok: true, orders: listOrders(user) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    startOrderSimulator();
    const user = requireUser(request);
    const body = await request.json();
    const result = placeOrder(user, body.confirmation_id, body.high_value_confirmed);
    return json(result, result.ok ? 200 : 400);
  } catch (error) {
    return errorResponse(error);
  }
}
