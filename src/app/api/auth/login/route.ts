import { login } from "@/lib/auth";
import { authCookie, errorResponse, json } from "@/lib/http";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    getDb();
    const body = await request.json();
    const result = await login(body.email, body.password);
    return json(
      { ok: true, token: result.token, user: result.user },
      200,
      { "Set-Cookie": authCookie(result.token) },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
