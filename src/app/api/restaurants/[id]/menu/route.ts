import { requireUser } from "@/lib/auth";
import { getMenu } from "@/lib/commerce";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = requireUser(request);
    const { id } = await context.params;
    const result = getMenu(user, id);
    return json(result, result.ok ? 200 : 404);
  } catch (error) {
    return errorResponse(error);
  }
}
