import { requireUser } from "@/lib/auth";
import { previewOrder } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const result = previewOrder(requireUser(request));
    return json(result, result.ok ? 200 : 400);
  } catch (error) {
    return errorResponse(error);
  }
}
