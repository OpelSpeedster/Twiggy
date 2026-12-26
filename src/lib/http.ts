import { NextResponse } from "next/server";

export function json(data: unknown, status = 200, headers?: HeadersInit) {
  return NextResponse.json(data, { status, headers });
}

export function errorResponse(error: unknown) {
  const err = error as { status?: number; message?: string };
  const status = err.status || 500;
  return json({ ok: false, error: err.message || "Internal error" }, status);
}

export function authCookie(token: string) {
  return `twiggy_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
}
