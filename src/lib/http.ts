import { NextResponse } from "next/server";

export function json(data: unknown, status = 200, headers?: HeadersInit) {
  return NextResponse.json(data, { status, headers });
}

export function errorResponse(error: unknown) {
  const err = error as { status?: number; message?: string; retryAfter?: number };
  const status = err.status || 500;
  const headers: Record<string, string> = {};
  if (status === 429 && err.retryAfter) headers["Retry-After"] = String(err.retryAfter);
  if (status >= 500) console.error(error);
  const message = status >= 500 ? "Internal error" : err.message || "Request failed";
  return json({ ok: false, error: message }, status, headers);
}

function cookieSecure(request?: Request) {
  if (!request) return process.env.NODE_ENV === "production";
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded.split(",")[0]!.trim() === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function authCookie(token: string, request?: Request) {
  const secure = cookieSecure(request) ? "; Secure" : "";
  return `twiggy_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

export function clearAuthCookie(request?: Request) {
  const secure = cookieSecure(request) ? "; Secure" : "";
  return `twiggy_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
