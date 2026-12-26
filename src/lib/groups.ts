import crypto from "node:crypto";
import { getDb } from "./db";
import { addToCart, getDish, getRestaurant, viewCart } from "./commerce";
import type { UserProfile } from "./types";

function code(): string {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

export function createGroup(user: UserProfile) {
  const groupCode = code();
  const db = getDb();
  db.prepare("INSERT INTO groups (code, host_user_id, restaurant_id, created_at) VALUES (?, ?, NULL, ?)").run(
    groupCode,
    user.id,
    Date.now(),
  );
  db.prepare("INSERT INTO group_members (code, user_id, display_name) VALUES (?, ?, ?)").run(
    groupCode,
    user.id,
    user.name,
  );
  return getGroup(groupCode);
}

export function joinGroup(user: UserProfile, groupCode: string, displayName?: string) {
  const group = getDb().prepare("SELECT * FROM groups WHERE code = ?").get(groupCode.toUpperCase());
  if (!group) throw Object.assign(new Error("Group not found"), { status: 404 });
  getDb()
    .prepare(
      `INSERT INTO group_members (code, user_id, display_name) VALUES (?, ?, ?)
       ON CONFLICT(code, user_id) DO UPDATE SET display_name = excluded.display_name`,
    )
    .run(groupCode.toUpperCase(), user.id, displayName || user.name);
  return getGroup(groupCode);
}

export function addGroupItem(user: UserProfile, groupCode: string, dishId: string, quantity = 1) {
  const codeKey = groupCode.toUpperCase();
  const group = getDb().prepare("SELECT * FROM groups WHERE code = ?").get(codeKey) as
    | { restaurant_id: string | null; host_user_id: string }
    | undefined;
  if (!group) throw Object.assign(new Error("Group not found"), { status: 404 });
  const member = getDb()
    .prepare("SELECT * FROM group_members WHERE code = ? AND user_id = ?")
    .get(codeKey, user.id);
  if (!member) throw Object.assign(new Error("Join the group first"), { status: 403 });
  const dish = getDish(dishId);
  if (!dish) throw Object.assign(new Error("Dish not found"), { status: 404 });
  const restaurant = getRestaurant(dish.restaurant_id)!;
  if (!restaurant.is_open) throw Object.assign(new Error("Restaurant is closed"), { status: 400 });
  if (group.restaurant_id && group.restaurant_id !== dish.restaurant_id) {
    throw Object.assign(new Error("Group cart is locked to another restaurant"), { status: 400 });
  }
  const db = getDb();
  if (quantity <= 0) {
    db.prepare("DELETE FROM group_items WHERE code = ? AND user_id = ? AND dish_id = ?").run(
      codeKey,
      user.id,
      dishId,
    );
  } else {
    db.prepare(
      `INSERT INTO group_items (code, user_id, dish_id, quantity) VALUES (?, ?, ?, ?)
       ON CONFLICT(code, user_id, dish_id) DO UPDATE SET quantity = excluded.quantity`,
    ).run(codeKey, user.id, dishId, quantity);
  }
  db.prepare("UPDATE groups SET restaurant_id = ? WHERE code = ?").run(dish.restaurant_id, codeKey);
  return getGroup(codeKey);
}

export function getGroup(groupCode: string) {
  const codeKey = groupCode.toUpperCase();
  const group = getDb().prepare("SELECT * FROM groups WHERE code = ?").get(codeKey) as
    | Record<string, unknown>
    | undefined;
  if (!group) throw Object.assign(new Error("Group not found"), { status: 404 });
  const members = getDb().prepare("SELECT user_id, display_name FROM group_members WHERE code = ?").all(codeKey);
  const items = getDb()
    .prepare(
      `SELECT gi.user_id, gi.dish_id, gi.quantity, gm.display_name, d.name, d.price, d.restaurant_id
       FROM group_items gi
       JOIN dishes d ON d.id = gi.dish_id
       JOIN group_members gm ON gm.code = gi.code AND gm.user_id = gi.user_id
       WHERE gi.code = ?`,
    )
    .all(codeKey) as Array<Record<string, unknown>>;
  const restaurant = group.restaurant_id ? getRestaurant(String(group.restaurant_id)) : null;
  const subtotal = items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0);
  return {
    code: codeKey,
    host_user_id: group.host_user_id,
    restaurant,
    members,
    items,
    subtotal,
    share_path: `/group/${codeKey}`,
  };
}

export function checkoutGroupToHostCart(host: UserProfile, groupCode: string) {
  const group = getGroup(groupCode);
  if (group.host_user_id !== host.id) {
    throw Object.assign(new Error("Only the host can checkout the group cart"), { status: 403 });
  }
  const totals = new Map<string, number>();
  for (const item of group.items) {
    totals.set(String(item.dish_id), (totals.get(String(item.dish_id)) || 0) + Number(item.quantity));
  }
  for (const [dishId, quantity] of totals) {
    const result = addToCart(host, dishId, quantity);
    if (!result.ok) return result;
  }
  return { ok: true as const, data: { group, cart: viewCart(host).data } };
}
