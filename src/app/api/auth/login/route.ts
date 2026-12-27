import { login } from "@/lib/auth";
import { authCookie, errorResponse, json } from "@/lib/http";
import { getDb } from "@/lib/db";
import { assertBrowserWrite, assertRateLimit, readJsonBody } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    getDb();
    assertRateLimit(request, "login", 10);
    assertBrowserWrite(request);
    const body = await readJsonBody<{ email?: string; password?: string }>(request, 4096);
    const result = await login(String(body.email || ""), String(body.password || ""));
    return json(
      { ok: true, token: result.token, user: result.user },
      200,
      { "Set-Cookie": authCookie(result.token, request) },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
