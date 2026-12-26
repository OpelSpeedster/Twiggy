import crypto from "node:crypto";
import { getDb } from "./db";
import { dishAllergenHits, normalizeAllergenList } from "./allergens";
import { dietAllows, dietViolationReason } from "./diet";
import { deliveryEtaMinutes } from "./eta";
import { sanitizeRestaurantDescription } from "./sanitize";
import type {
  CartItem,
  Dish,
  GuardrailError,
  Restaurant,
  ServiceResult,
  UserProfile,
} from "./types";

export const HIGH_VALUE_THRESHOLD = 2000;
export const DELIVERY_FEE = 29;
export const TAX_RATE = 0.05;

function fail(
  code: string,
  message: string,
  details?: Record<string, unknown>,
  alternatives?: Array<Record<string, unknown>>,
): GuardrailError {
  return { ok: false, error: { code, message, details, alternatives } };
}

function parseRestaurant(row: Record<string, unknown>): Restaurant {
  return {
    id: String(row.id),
    name: String(row.name),
    city: String(row.city),
    cuisine: String(row.cuisine),
    description: String(row.description),
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: String(row.open_hours),
    is_open: Boolean(row.is_open),
    price_band: Number(row.price_band),
  };
}

function parseDish(row: Record<string, unknown>): Dish {
  return {
    id: String(row.id),
    restaurant_id: String(row.restaurant_id),
    name: String(row.name),
    veg_type: row.veg_type as Dish["veg_type"],
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: Number(row.spice_level),
    allergens: JSON.parse(String(row.allergens || "[]")),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

export function publicRestaurant(restaurant: Restaurant, user?: UserProfile) {
  const sanitized = sanitizeRestaurantDescription(restaurant.description);
  const eta = user
    ? deliveryEtaMinutes(15, restaurant.lat, restaurant.lng, user.lat, user.lng)
    : undefined;
  return {
    id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    description: sanitized.description,
    description_safe: sanitized.description_safe,
    injection_neutralized: sanitized.injection_neutralized,
    lat: restaurant.lat,
    lng: restaurant.lng,
    rating: restaurant.rating,
    open_hours: restaurant.open_hours,
    is_open: restaurant.is_open,
    price_band: restaurant.price_band,
    delivery_eta_minutes: eta,
  };
}

export function getRestaurant(id: string): Restaurant | null {
  const row = getDb().prepare("SELECT * FROM restaurants WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? parseRestaurant(row) : null;
}

export function getDish(id: string): Dish | null {
  const row = getDb().prepare("SELECT * FROM dishes WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? parseDish(row) : null;
}

export interface SearchFilters {
  city?: string;
  cuisine?: string;
  query?: string;
  diet?: string;
  veg?: boolean;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  max_spice?: number;
  open_only?: boolean;
  limit?: number;
}

export function searchRestaurants(user: UserProfile, filters: SearchFilters = {}) {
  const db = getDb();
  const city = (filters.city || user.city || "").trim();
  let sql = "SELECT * FROM restaurants WHERE 1=1";
  const params: unknown[] = [];
  if (city) {
    sql += " AND lower(city) = lower(?)";
    params.push(city);
  }
  if (filters.cuisine) {
    sql += " AND lower(cuisine) LIKE lower(?)";
    params.push(`%${filters.cuisine}%`);
  }
  if (filters.query) {
    sql += " AND (lower(name) LIKE lower(?) OR lower(cuisine) LIKE lower(?) OR lower(description) LIKE lower(?))";
    const q = `%${filters.query}%`;
    params.push(q, q, q);
  }
  if (filters.min_rating != null) {
    sql += " AND rating >= ?";
    params.push(filters.min_rating);
  }
  if (filters.open_only) {
    sql += " AND is_open = 1";
  }
  sql += " ORDER BY rating DESC, name ASC";
  const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
  const diet = (filters.diet || user.diet) as UserProfile["diet"];
  const vegOnly = Boolean(filters.veg || filters.veg_only || diet === "veg" || diet === "jain");

  const results = [];
  for (const row of rows) {
    const restaurant = parseRestaurant(row);
    const dishes = (
      db.prepare("SELECT * FROM dishes WHERE restaurant_id = ?").all(restaurant.id) as Record<
        string,
        unknown
      >[]
    ).map(parseDish);

    const matching = dishes.filter((dish) => {
      if (vegOnly && dish.veg_type !== "veg") return false;
      if (diet === "jain" && !dish.jain_friendly) return false;
      if (diet === "eggetarian" && dish.veg_type === "nonveg") return false;
      if (filters.max_spice != null && dish.spice_level > filters.max_spice) return false;
      if (filters.max_price != null && dish.price > filters.max_price) return false;
      if (dishAllergenHits(dish.allergens, user.allergens).length) return false;
      if (!dietAllows(user.diet, dish) && !filters.diet) return false;
      return true;
    });
    if ((filters.max_price != null || filters.max_spice != null || vegOnly) && matching.length === 0) {
      continue;
    }
    const prep = matching.length
      ? Math.min(...matching.map((d) => d.prep_minutes))
      : Math.min(...dishes.map((d) => d.prep_minutes));
    const eta = deliveryEtaMinutes(prep, restaurant.lat, restaurant.lng, user.lat, user.lng);
    if (filters.max_eta_minutes != null && eta > filters.max_eta_minutes) continue;
    const pub = publicRestaurant(restaurant, user);
    results.push({
      ...pub,
      delivery_eta_minutes: eta,
      matching_dishes: matching.length,
      sample_dishes: matching.slice(0, 3).map((d) => ({
        id: d.id,
        name: d.name,
        price: d.price,
        spice_level: d.spice_level,
        veg_type: d.veg_type,
      })),
    });
    if (results.length >= (filters.limit || 20)) break;
  }
  return { ok: true as const, data: { restaurants: results, count: results.length, city: city || user.city } };
}

function annotateDish(dish: Dish, user: UserProfile) {
  const allergenHits = dishAllergenHits(dish.allergens, user.allergens);
  const dietReason = dietViolationReason(user.diet, dish);
  const flags: string[] = [];
  if (allergenHits.length) flags.push(`contains ${allergenHits.join(", ")}`);
  if (dietReason) flags.push(dietReason);
  return {
    ...dish,
    safe: allergenHits.length === 0 && !dietReason,
    safety_flags: flags,
    blocked_reasons: flags,
  };
}

export function getMenu(user: UserProfile, restaurantId: string): ServiceResult<Record<string, unknown>> {
  const restaurant = getRestaurant(restaurantId);
  if (!restaurant) return fail("NOT_FOUND", `Restaurant ${restaurantId} was not found.`);
  const dishes = (
    getDb().prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY name").all(restaurantId) as Record<
      string,
      unknown
    >[]
  ).map(parseDish);
  const annotated = dishes.map((dish) => annotateDish(dish, user));
  const eta = deliveryEtaMinutes(
    Math.min(...dishes.map((d) => d.prep_minutes)),
    restaurant.lat,
    restaurant.lng,
    user.lat,
    user.lng,
  );
  return {
    ok: true,
    data: {
      restaurant: { ...publicRestaurant(restaurant, user), delivery_eta_minutes: eta },
      dishes: annotated,
      safe_count: annotated.filter((d) => d.safe).length,
    },
  };
}

function safeAlternatives(user: UserProfile, restaurantId: string, likeName?: string) {
  const dishes = (
    getDb().prepare("SELECT * FROM dishes WHERE restaurant_id = ?").all(restaurantId) as Record<
      string,
      unknown
    >[]
  )
    .map(parseDish)
    .filter((dish) => dietAllows(user.diet, dish) && dishAllergenHits(dish.allergens, user.allergens).length === 0);
  const scored = dishes
    .map((dish) => ({
      dish,
      score:
        (likeName && dish.name.toLowerCase().includes(likeName.toLowerCase().split(" ")[0] || "") ? 2 : 0) +
        dish.rating,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ dish }) => ({
      id: dish.id,
      name: dish.name,
      price: dish.price,
      veg_type: dish.veg_type,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
    }));
  return scored;
}

function ensureCart(userId: string) {
  const db = getDb();
  const cart = db.prepare("SELECT * FROM carts WHERE user_id = ?").get(userId);
  if (!cart) {
    db.prepare("INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, NULL, ?)").run(
      userId,
      Date.now(),
    );
  }
}

export function viewCart(user: UserProfile) {
  ensureCart(user.id);
  const db = getDb();
  const cart = db.prepare("SELECT * FROM carts WHERE user_id = ?").get(user.id) as {
    restaurant_id: string | null;
  };
  const rows = db
    .prepare(
      `SELECT ci.quantity, d.* FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.user_id = ?`,
    )
    .all(user.id) as Array<Record<string, unknown> & { quantity: number }>;
  const items: CartItem[] = rows.map((row) => {
    const dish = parseDish(row);
    return {
      dish_id: dish.id,
      restaurant_id: dish.restaurant_id,
      name: dish.name,
      quantity: Number(row.quantity),
      unit_price: dish.price,
      line_total: dish.price * Number(row.quantity),
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
    };
  });
  const restaurant = cart.restaurant_id ? getRestaurant(cart.restaurant_id) : null;
  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const delivery_fee = items.length ? DELIVERY_FEE : 0;
  const taxes = Math.round(subtotal * TAX_RATE);
  const grand_total = subtotal + delivery_fee + taxes;
  const prep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const eta =
    restaurant && items.length
      ? deliveryEtaMinutes(prep, restaurant.lat, restaurant.lng, user.lat, user.lng)
      : null;
  return {
    ok: true as const,
    data: {
      items,
      restaurant: restaurant ? publicRestaurant(restaurant, user) : null,
      restaurant_open: restaurant ? restaurant.is_open : null,
      subtotal,
      delivery_fee,
      taxes,
      grand_total,
      eta_minutes: eta,
      item_count: items.reduce((sum, item) => sum + item.quantity, 0),
      budget: user.budget,
      over_budget: user.budget != null && grand_total > user.budget,
      high_value: grand_total > HIGH_VALUE_THRESHOLD,
    },
  };
}

export function cartHash(userId: string): string {
  const cart = viewCart({ id: userId } as UserProfile);
  const payload = cart.data.items
    .map((item) => `${item.dish_id}:${item.quantity}`)
    .sort()
    .join("|");
  return crypto.createHash("sha256").update(`${userId}|${payload}`).digest("hex");
}

function validateDishForUser(user: UserProfile, dish: Dish, restaurant: Restaurant): GuardrailError | null {
  if (!restaurant.is_open) {
    return fail(
      "RESTAURANT_CLOSED",
      `${restaurant.name} (${restaurant.id}) is closed and cannot accept orders.`,
      { restaurant_id: restaurant.id, is_open: false },
    );
  }
  const hits = dishAllergenHits(dish.allergens, user.allergens);
  if (hits.length) {
    return fail(
      "ALLERGEN_BLOCKED",
      `${dish.name} contains ${hits.join(", ")}, which matches your allergen profile.`,
      { dish_id: dish.id, allergens: hits, dish_allergens: dish.allergens },
      safeAlternatives(user, restaurant.id, dish.name),
    );
  }
  const dietReason = dietViolationReason(user.diet, dish);
  if (dietReason) {
    return fail(
      "DIET_BLOCKED",
      dietReason,
      { dish_id: dish.id, diet: user.diet, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly },
      safeAlternatives(user, restaurant.id, dish.name),
    );
  }
  return null;
}

export function addToCart(
  user: UserProfile,
  dishId: string,
  quantity = 1,
): ServiceResult<Record<string, unknown>> {
  const dish = getDish(dishId);
  if (!dish) return fail("NOT_FOUND", `Dish ${dishId} was not found.`);
  const restaurant = getRestaurant(dish.restaurant_id);
  if (!restaurant) return fail("NOT_FOUND", `Restaurant ${dish.restaurant_id} was not found.`);

  ensureCart(user.id);
  const db = getDb();
  const cart = db.prepare("SELECT * FROM carts WHERE user_id = ?").get(user.id) as {
    restaurant_id: string | null;
  };

  if (quantity <= 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dishId);
    const remaining = db.prepare("SELECT COUNT(*) AS n FROM cart_items WHERE user_id = ?").get(user.id) as {
      n: number;
    };
    if (!remaining.n) {
      db.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?").run(
        Date.now(),
        user.id,
      );
    }
    return { ok: true, data: { removed: dishId, cart: viewCart(user).data } };
  }

  const blocked = validateDishForUser(user, dish, restaurant);
  if (blocked) return blocked;

  if (cart.restaurant_id && cart.restaurant_id !== restaurant.id) {
    return fail(
      "CART_RESTAURANT_MISMATCH",
      `Your cart already has items from ${cart.restaurant_id}. Clear the cart before adding dishes from ${restaurant.id}.`,
      { cart_restaurant_id: cart.restaurant_id, dish_restaurant_id: restaurant.id },
    );
  }

  db.prepare(
    `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES (?, ?, ?)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity`,
  ).run(user.id, dishId, quantity);
  db.prepare("UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE user_id = ?").run(
    restaurant.id,
    Date.now(),
    user.id,
  );
  return { ok: true, data: { added: { dish_id: dishId, quantity }, cart: viewCart(user).data } };
}

export function removeFromCart(user: UserProfile, dishId: string) {
  return addToCart(user, dishId, 0);
}

export function clearCart(user: UserProfile) {
  const db = getDb();
  db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
  db.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?").run(
    Date.now(),
    user.id,
  );
  return { ok: true as const, data: viewCart(user).data };
}

function validateCartForCheckout(user: UserProfile): GuardrailError | null {
  const cart = viewCart(user).data;
  if (!cart.items.length) return fail("EMPTY_CART", "Your cart is empty.");
  const restaurant = cart.restaurant ? getRestaurant(cart.restaurant.id) : null;
  if (!restaurant) return fail("NOT_FOUND", "Cart restaurant was not found.");
  if (!restaurant.is_open) {
    return fail(
      "RESTAURANT_CLOSED",
      `${restaurant.name} is closed and cannot accept orders.`,
      { restaurant_id: restaurant.id },
    );
  }
  for (const item of cart.items) {
    const dish = getDish(item.dish_id)!;
    const blocked = validateDishForUser(user, dish, restaurant);
    if (blocked) return blocked;
  }
  return null;
}

export function previewOrder(user: UserProfile): ServiceResult<Record<string, unknown>> {
  const blocked = validateCartForCheckout(user);
  if (blocked) return blocked;
  const cart = viewCart(user).data;
  const ttl = Number(process.env.CONFIRMATION_TTL_MS || 600000);
  const confirmation_id = crypto.randomBytes(24).toString("hex");
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO confirmations (id, user_id, cart_hash, grand_total, requires_high_value, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      confirmation_id,
      user.id,
      cartHash(user.id),
      cart.grand_total,
      cart.grand_total > HIGH_VALUE_THRESHOLD ? 1 : 0,
      now + ttl,
      now,
    );
  return {
    ok: true,
    data: {
      confirmation_id,
      expires_at: now + ttl,
      expires_in_ms: ttl,
      cart,
      requires_high_value_confirmation: cart.grand_total > HIGH_VALUE_THRESHOLD,
      over_budget: cart.over_budget,
      budget_warning:
        cart.over_budget && user.budget != null
          ? `This order totals ₹${cart.grand_total}, which is above your ₹${user.budget} budget.`
          : null,
      message:
        cart.grand_total > HIGH_VALUE_THRESHOLD
          ? "High-value order: ask the user to re-confirm, then call place_order with high_value_confirmed=true."
          : "Show this preview and wait for explicit user confirmation before place_order.",
    },
  };
}

export function placeOrder(
  user: UserProfile,
  confirmationId?: string | null,
  highValueConfirmed?: boolean,
): ServiceResult<Record<string, unknown>> {
  if (!confirmationId) {
    return fail(
      "CONFIRMATION_REQUIRED",
      "place_order requires a confirmation_id from preview_order. Preview the cart and wait for the user to confirm.",
    );
  }
  const blocked = validateCartForCheckout(user);
  if (blocked) return blocked;

  const row = getDb().prepare("SELECT * FROM confirmations WHERE id = ?").get(confirmationId) as
    | Record<string, unknown>
    | undefined;
  if (!row) {
    return fail("CONFIRMATION_INVALID", "Unknown or forged confirmation_id.");
  }
  if (String(row.user_id) !== user.id) {
    return fail("CONFIRMATION_INVALID", "confirmation_id does not belong to this user.");
  }
  if (row.used_at) {
    return fail("CONFIRMATION_REUSED", "This confirmation_id has already been used.");
  }
  if (Number(row.expires_at) < Date.now()) {
    return fail("CONFIRMATION_EXPIRED", "This confirmation_id has expired. Call preview_order again.");
  }
  if (String(row.cart_hash) !== cartHash(user.id)) {
    return fail(
      "CONFIRMATION_STALE",
      "The cart changed after preview_order. Call preview_order again and reconfirm.",
    );
  }

  const cart = viewCart(user).data;
  if (cart.grand_total > HIGH_VALUE_THRESHOLD && highValueConfirmed !== true) {
    return fail(
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
      `Orders above ₹${HIGH_VALUE_THRESHOLD} need an explicit second confirmation. Ask the user again, then retry with high_value_confirmed=true.`,
      { grand_total: cart.grand_total, threshold: HIGH_VALUE_THRESHOLD },
    );
  }

  const orderId = `ord_${crypto.randomBytes(8).toString("hex")}`;
  const now = Date.now();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("UPDATE confirmations SET used_at = ? WHERE id = ?").run(now, confirmationId);
    db.prepare(
      `INSERT INTO orders (id, user_id, restaurant_id, status, items_json, subtotal, delivery_fee, taxes, grand_total, eta_minutes, address, confirmation_id, high_value_confirmed, created_at, updated_at)
       VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      orderId,
      user.id,
      cart.restaurant!.id,
      JSON.stringify(cart.items),
      cart.subtotal,
      cart.delivery_fee,
      cart.taxes,
      cart.grand_total,
      cart.eta_minutes,
      user.address,
      confirmationId,
      highValueConfirmed ? 1 : 0,
      now,
      now,
    );
    db.prepare(
      "INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, 'PLACED', ?, ?)",
    ).run(orderId, "Order placed and sent to the restaurant.", now);
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.prepare("UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?").run(now, user.id);
  });
  tx();
  const tracked = trackOrder(user, orderId);
  if (!tracked.ok) return tracked;
  return { ok: true, data: tracked.data };
}

const STATUS_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;

export function trackOrder(user: UserProfile, orderId?: string | null): ServiceResult<Record<string, unknown>> {
  const db = getDb();
  const row = (
    orderId
      ? db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, user.id)
      : db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(user.id)
  ) as Record<string, unknown> | undefined;
  if (!row) return fail("NOT_FOUND", orderId ? `Order ${orderId} was not found.` : "No orders yet.");
  const events = db
    .prepare("SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC")
    .all(String(row.id));
  const restaurant = getRestaurant(String(row.restaurant_id));
  return {
    ok: true,
    data: {
      order_id: row.id,
      status: row.status,
      restaurant: restaurant ? publicRestaurant(restaurant, user) : { id: row.restaurant_id },
      items: JSON.parse(String(row.items_json)),
      subtotal: row.subtotal,
      delivery_fee: row.delivery_fee,
      taxes: row.taxes,
      grand_total: row.grand_total,
      eta_minutes: row.eta_minutes,
      address: row.address,
      timeline: events,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
  };
}

export function cancelOrder(user: UserProfile, orderId: string): ServiceResult<Record<string, unknown>> {
  const db = getDb();
  const row = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, user.id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return fail("NOT_FOUND", `Order ${orderId} was not found.`);
  const status = String(row.status);
  if (!["PLACED", "ACCEPTED"].includes(status)) {
    return fail(
      "CANCEL_NOT_ALLOWED",
      `Order ${orderId} is ${status} and can no longer be cancelled.`,
      { status },
    );
  }
  const now = Date.now();
  db.prepare("UPDATE orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(now, orderId);
  db.prepare(
    "INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, 'CANCELLED', ?, ?)",
  ).run(orderId, "Order cancelled by the user.", now);
  return trackOrder(user, orderId);
}

export function listOrders(user: UserProfile) {
  const rows = getDb()
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC")
    .all(user.id) as Record<string, unknown>[];
  return rows.map((row) => ({
    order_id: row.id,
    status: row.status,
    restaurant_id: row.restaurant_id,
    grand_total: row.grand_total,
    created_at: row.created_at,
    items: JSON.parse(String(row.items_json)),
  }));
}

export function getFavorites(user: UserProfile) {
  const orders = listOrders(user).filter((o) => o.status !== "CANCELLED");
  const dishCounts = new Map<string, { dish_id: string; name: string; count: number; restaurant_id: string }>();
  const restaurantCounts = new Map<string, number>();
  for (const order of orders) {
    restaurantCounts.set(
      String(order.restaurant_id),
      (restaurantCounts.get(String(order.restaurant_id)) || 0) + 1,
    );
    for (const item of order.items as CartItem[]) {
      const prev = dishCounts.get(item.dish_id);
      dishCounts.set(item.dish_id, {
        dish_id: item.dish_id,
        name: item.name,
        restaurant_id: item.restaurant_id,
        count: (prev?.count || 0) + item.quantity,
      });
    }
  }
  const favoriteDishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const favoriteRestaurantId = [...restaurantCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const favoriteRestaurant = favoriteRestaurantId ? getRestaurant(favoriteRestaurantId) : null;
  return {
    favorite_dishes: favoriteDishes,
    favorite_restaurant: favoriteRestaurant ? publicRestaurant(favoriteRestaurant, user) : null,
    usual_prompt: favoriteRestaurant
      ? `Your usual from ${favoriteRestaurant.name}?`
      : null,
    recent_orders: orders.slice(0, 5),
  };
}

export function advanceOrdersOnce() {
  const db = getDb();
  const open = db
    .prepare(
      `SELECT * FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED')`,
    )
    .all() as Record<string, unknown>[];
  const now = Date.now();
  for (const order of open) {
    const idx = STATUS_FLOW.indexOf(order.status as (typeof STATUS_FLOW)[number]);
    if (idx < 0 || idx >= STATUS_FLOW.length - 1) continue;
    const next = STATUS_FLOW[idx + 1];
    db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(next, now, order.id);
    db.prepare(
      "INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)",
    ).run(order.id, next, `Order moved to ${next.replaceAll("_", " ").toLowerCase()}.`, now);
  }
  return open.length;
}

export function searchDishes(
  user: UserProfile,
  opts: {
    query?: string;
    city?: string;
    max_price?: number;
    max_spice?: number;
    min_spice?: number;
    cuisine?: string;
    open_only?: boolean;
    limit?: number;
    allergens?: string[];
    exclude_desserts?: boolean;
  } = {},
) {
  const db = getDb();
  const city = opts.city || user.city;
  let sql = `SELECT d.*, r.name AS restaurant_name, r.city, r.cuisine, r.is_open, r.lat, r.lng, r.rating AS restaurant_rating
             FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE lower(r.city) = lower(?)`;
  const params: unknown[] = [city];
  if (opts.query) {
    sql += " AND (lower(d.name) LIKE lower(?) OR lower(r.name) LIKE lower(?) OR lower(r.cuisine) LIKE lower(?))";
    const q = `%${opts.query}%`;
    params.push(q, q, q);
  }
  if (opts.cuisine) {
    sql += " AND lower(r.cuisine) LIKE lower(?)";
    params.push(`%${opts.cuisine}%`);
  }
  if (opts.max_price != null) {
    sql += " AND d.price <= ?";
    params.push(opts.max_price);
  }
  if (opts.max_spice != null) {
    sql += " AND d.spice_level <= ?";
    params.push(opts.max_spice);
  }
  if (opts.min_spice != null) {
    sql += " AND d.spice_level >= ?";
    params.push(opts.min_spice);
  }
  if (opts.open_only !== false) sql += " AND r.is_open = 1";
  if (opts.exclude_desserts) sql += " AND lower(r.cuisine) != 'desserts'";
  sql += " ORDER BY d.rating DESC LIMIT 80";
  const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
  const dishes = rows
    .map((row) => {
      const dish = parseDish(row);
      const eta = deliveryEtaMinutes(dish.prep_minutes, Number(row.lat), Number(row.lng), user.lat, user.lng);
      return {
        ...annotateDish(dish, user),
        restaurant_name: row.restaurant_name,
        restaurant_id: dish.restaurant_id,
        cuisine: row.cuisine,
        delivery_eta_minutes: eta,
        is_open: Boolean(row.is_open),
      };
    })
    .filter((dish) => dish.safe)
    .filter((dish) => dishAllergenHits(dish.allergens, opts.allergens || []).length === 0)
    .slice(0, opts.limit || 12);
  return { ok: true as const, data: { dishes, count: dishes.length } };
}

export { normalizeAllergenList };
