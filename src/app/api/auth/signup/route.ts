import { signup } from "@/lib/auth";
import { authCookie, errorResponse, json } from "@/lib/http";
import { getDb } from "@/lib/db";
import { assertBrowserWrite, assertRateLimit, readJsonBody } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    getDb();
    assertRateLimit(request, "signup", 6);
    assertBrowserWrite(request);
    const body = await readJsonBody(request, 4096);
    const result = await signup(body as never);
    return json(
      { ok: true, token: result.token, user: result.user },
      200,
      { "Set-Cookie": authCookie(result.token, request) },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
