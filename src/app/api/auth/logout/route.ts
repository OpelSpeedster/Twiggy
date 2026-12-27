import { readBearer, revokeToken } from "@/lib/auth";
import { clearAuthCookie, json } from "@/lib/http";
import { assertBrowserWrite } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertBrowserWrite(request);
    revokeToken(readBearer(request));
    return json({ ok: true }, 200, { "Set-Cookie": clearAuthCookie(request) });
  } catch (error) {
    const err = error as { status?: number; message?: string };
    return json({ ok: false, error: err.message || "Logout failed" }, err.status || 500);
  }
}
