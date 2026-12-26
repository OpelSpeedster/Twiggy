import { requireUser } from "@/lib/auth";
import { cancelOrder } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const result = cancelOrder(requireUser(request), id);
    return json(result, result.ok ? 200 : 400);
  } catch (error) {
    return errorResponse(error);
  }
}
