import { requireUser } from "@/lib/auth";
import { addToCart, clearCart, viewCart } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";
import { assertBrowserWrite } from "@/lib/security";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    return json(viewCart(requireUser(request)));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    assertBrowserWrite(request);
    const user = requireUser(request);
    const body = await request.json();
    const result = addToCart(user, body.dish_id, body.quantity ?? 1);
    return json(result, result.ok ? 200 : 400);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    return json(clearCart(requireUser(request)));
  } catch (error) {
    return errorResponse(error);
  }
}
