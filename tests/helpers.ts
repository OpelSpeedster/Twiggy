import { createEvalUser } from "../src/lib/auth";
import { getDb } from "../src/lib/db";
import type { UserProfile } from "../src/lib/types";

export async function makeUser(profile: Record<string, unknown> = {}): Promise<{ user: UserProfile; token: string }> {
  getDb();
  return createEvalUser(profile);
}

export function dishBy(pred: (row: Record<string, unknown>) => boolean) {
  const rows = getDb().prepare("SELECT * FROM dishes").all() as Record<string, unknown>[];
  const hit = rows.find(pred);
  if (!hit) throw new Error("No matching dish");
  return hit;
}
