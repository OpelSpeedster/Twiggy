import { requireUser, updateProfile } from "@/lib/auth";
import { errorResponse, json } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    return json({ ok: true, user: requireUser(request) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = requireUser(request);
    const body = await request.json();
    return json({ ok: true, user: updateProfile(user.id, body) });
  } catch (error) {
    return errorResponse(error);
  }
}
