const buckets = new Map<string, { count: number; resetAt: number }>();

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
};

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") || "local";
}

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfter: 0 };
  }
  current.count += 1;
  if (current.count > limit) {
    return { ok: false, retryAfter: Math.ceil((current.resetAt - now) / 1000) };
  }
  return { ok: true, retryAfter: 0 };
}

export function assertRateLimit(request: Request, scope: string, limit: number, windowMs = 60_000) {
  const result = rateLimit(`${scope}:${clientIp(request)}`, limit, windowMs);
  if (!result.ok) {
    throw Object.assign(new Error("Too many requests. Please wait and try again."), {
      status: 429,
      retryAfter: result.retryAfter,
    });
  }
}

export async function readJsonBody<T = Record<string, unknown>>(request: Request, maxBytes = 32_768): Promise<T> {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > maxBytes) {
    throw Object.assign(new Error("Request body is too large."), { status: 413 });
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw Object.assign(new Error("Request body is too large."), { status: 413 });
  }
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

export function assertBrowserWrite(request: Request) {
  const auth = request.headers.get("authorization");
  if (auth && /^Bearer\s+\S+/i.test(auth)) return;
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return;
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host) {
    try {
      if (new URL(origin).host === host) return;
    } catch {
      /* reject below */
    }
  }
  if (!site && !origin) return;
  throw Object.assign(new Error("Cross-site request blocked."), { status: 403 });
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120;
}
