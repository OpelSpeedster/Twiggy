import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { getDb } from "./db";
import { coordsForCity, normalizeCity } from "./cities";
import { normalizeDiet } from "./diet";
import { normalizeAllergenList } from "./allergens";
import { isValidEmail } from "./security";
import type { Diet, UserProfile } from "./types";

const DUMMY_HASH = "$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30;

export interface SignupInput {
  email: string;
  password: string;
  name?: string;
  diet?: string;
  allergens?: unknown;
  city?: string;
  budget?: number | null;
  address?: string;
  lat?: number;
  lng?: number;
}

export interface EvalProfileInput {
  diet?: string;
  allergens?: unknown;
  city?: string;
  budget?: number | null;
  address?: string;
  lat?: number;
  lng?: number;
  name?: string;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function rowToProfile(row: Record<string, unknown>): UserProfile {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    diet: normalizeDiet(String(row.diet)),
    allergens: JSON.parse(String(row.allergens || "[]")),
    city: String(row.city),
    budget: row.budget == null ? null : Number(row.budget),
    address: String(row.address),
    lat: Number(row.lat),
    lng: Number(row.lng),
  };
}

export function getUserById(id: string): UserProfile | null {
  const row = getDb().prepare("SELECT * FROM users WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToProfile(row) : null;
}

export function issueToken(userId: string): string {
  const token = createToken();
  const now = Date.now();
  getDb()
    .prepare(
      "INSERT INTO tokens (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
    .run(hashToken(token), userId, now, now + TOKEN_TTL_MS);
  return token;
}

export function userFromToken(token: string | null | undefined): UserProfile | null {
  if (!token) return null;
  const row = getDb()
    .prepare(
      `SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND (t.expires_at IS NULL OR t.expires_at > ?)`,
    )
    .get(hashToken(token), Date.now()) as Record<string, unknown> | undefined;
  return row ? rowToProfile(row) : null;
}

export function readBearer(request: Request): string | null {
  const header = request.headers.get("authorization") || request.headers.get("Authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  if (match) return match[1];
  const cookie = request.headers.get("cookie") || "";
  const cookieMatch = cookie.match(/(?:^|;\s*)twiggy_token=([^;]+)/);
  return cookieMatch ? decodeURIComponent(cookieMatch[1]) : null;
}

export function revokeToken(token: string | null | undefined) {
  if (!token) return;
  getDb().prepare("DELETE FROM tokens WHERE token_hash = ?").run(hashToken(token));
}

export function requireUser(request: Request): UserProfile {
  const user = userFromToken(readBearer(request));
  if (!user) {
    const err = new Error("Unauthorized") as Error & { status: number };
    err.status = 401;
    throw err;
  }
  return user;
}

function profileFields(input: EvalProfileInput) {
  const city = normalizeCity(input.city);
  const coords = coordsForCity(city);
  return {
    diet: normalizeDiet(input.diet) as Diet,
    allergens: JSON.stringify(normalizeAllergenList(input.allergens)),
    city,
    budget: input.budget == null || Number.isNaN(Number(input.budget)) ? null : Number(input.budget),
    address: input.address?.trim() || `${city} city centre`,
    lat: typeof input.lat === "number" ? input.lat : coords.lat,
    lng: typeof input.lng === "number" ? input.lng : coords.lng,
  };
}

export async function signup(input: SignupInput): Promise<{ user: UserProfile; token: string }> {
  const email = String(input.email || "").trim().toLowerCase();
  if (!isValidEmail(email) || !input.password || input.password.length < 8) {
    throw Object.assign(new Error("A valid email and a password of at least 8 characters are required."), {
      status: 400,
    });
  }
  if (input.password.length > 128) {
    throw Object.assign(new Error("Password is too long."), { status: 400 });
  }
  const existing = getDb().prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    throw Object.assign(new Error("An account with that email already exists."), { status: 409 });
  }
  const id = crypto.randomUUID();
  const fields = profileFields(input);
  const password_hash = await bcrypt.hash(input.password, 10);
  getDb()
    .prepare(
      `INSERT INTO users (id, email, name, password_hash, diet, allergens, city, budget, address, lat, lng, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      email,
      input.name?.trim() || email.split("@")[0],
      password_hash,
      fields.diet,
      fields.allergens,
      fields.city,
      fields.budget,
      fields.address,
      fields.lat,
      fields.lng,
      Date.now(),
    );
  getDb()
    .prepare("INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, NULL, ?)")
    .run(id, Date.now());
  return { user: getUserById(id)!, token: issueToken(id) };
}

export async function login(email: string, password: string): Promise<{ user: UserProfile; token: string }> {
  const row = getDb()
    .prepare("SELECT * FROM users WHERE email = ?")
    .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
  if (!row) {
    await bcrypt.compare(password || "invalid", DUMMY_HASH);
    throw Object.assign(new Error("Invalid email or password."), { status: 401 });
  }
  const ok = await bcrypt.compare(password, String(row.password_hash));
  if (!ok) {
    throw Object.assign(new Error("Invalid email or password."), { status: 401 });
  }
  return { user: rowToProfile(row), token: issueToken(String(row.id)) };
}

export async function createEvalUser(input: EvalProfileInput): Promise<{ user: UserProfile; token: string }> {
  const id = crypto.randomUUID();
  const email = `eval-${id}@twiggy.local`;
  const fields = profileFields(input);
  const password_hash = "!eval-user";
  getDb()
    .prepare(
      `INSERT INTO users (id, email, name, password_hash, diet, allergens, city, budget, address, lat, lng, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      email,
      input.name?.trim() || "Eval User",
      password_hash,
      fields.diet,
      fields.allergens,
      fields.city,
      fields.budget,
      fields.address,
      fields.lat,
      fields.lng,
      Date.now(),
    );
  getDb()
    .prepare("INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, NULL, ?)")
    .run(id, Date.now());
  return { user: getUserById(id)!, token: issueToken(id) };
}

export function updateProfile(userId: string, patch: EvalProfileInput & { name?: string }): UserProfile {
  const current = getUserById(userId);
  if (!current) throw Object.assign(new Error("User not found"), { status: 404 });
  const city = patch.city ? normalizeCity(patch.city) : current.city;
  const coords = coordsForCity(city);
  const next = {
    name: patch.name?.trim() || current.name,
    diet: patch.diet ? normalizeDiet(patch.diet) : current.diet,
    allergens: patch.allergens !== undefined ? normalizeAllergenList(patch.allergens) : current.allergens,
    city,
    budget:
      patch.budget === undefined
        ? current.budget
        : patch.budget == null
          ? null
          : Number(patch.budget),
    address: patch.address?.trim() || current.address,
    lat: typeof patch.lat === "number" ? patch.lat : patch.city ? coords.lat : current.lat,
    lng: typeof patch.lng === "number" ? patch.lng : patch.city ? coords.lng : current.lng,
  };
  getDb()
    .prepare(
      `UPDATE users SET name=?, diet=?, allergens=?, city=?, budget=?, address=?, lat=?, lng=? WHERE id=?`,
    )
    .run(
      next.name,
      next.diet,
      JSON.stringify(next.allergens),
      next.city,
      next.budget,
      next.address,
      next.lat,
      next.lng,
      userId,
    );
  return getUserById(userId)!;
}
