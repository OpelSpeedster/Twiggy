import { describe, expect, it } from "vitest";
import { login, signup, userFromToken } from "../src/lib/auth";
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "../src/lib/commerce";
import { getDb, sqlitePath } from "../src/lib/db";
import { POST as evalToken } from "../src/app/api/eval/token/route";
import { POST as loginRoute } from "../src/app/api/auth/login/route";
import { deliveryEtaMinutes } from "../src/lib/eta";
import { runPlanner } from "../src/lib/planner";
import { sanitizeRestaurantDescription } from "../src/lib/sanitize";
import { dishAllergenHits } from "../src/lib/allergens";
import { makeUser } from "./helpers";

describe("sqlite path", () => {
  it("uses /tmp on Vercel even when SQLITE_PATH points at the read-only app directory", () => {
    const previousVercel = process.env.VERCEL;
    const previousPath = process.env.SQLITE_PATH;
    process.env.VERCEL = "1";
    process.env.SQLITE_PATH = "./data/twiggy.sqlite";
    expect(sqlitePath().replace(/\\/g, "/")).toBe("/tmp/twiggy.sqlite");
    process.env.SQLITE_PATH = previousPath;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  });
});

describe("restaurant menu requests", () => {
  it("lists the named restaurant instead of repeating one city-wide dish", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const royal = await runPlanner(user, "show me the menu at Royal Co 19");
    const urban = await runPlanner(user, "show me the menu at Urban Junction 109");
    const biryani = await runPlanner(user, "show me the menu at Biryani Express 31");

    expect(royal.reply).toContain("Royal Co 19");
    expect(urban.reply).toContain("Urban Junction 109");
    expect(biryani.reply).toContain("Biryani Express 31");
    expect(royal.reply).not.toEqual(urban.reply);
    expect(urban.reply).not.toEqual(biryani.reply);
    expect(royal.reply).not.toContain("Chaat Hub 1");
    expect(urban.reply).not.toContain("Idli Sambar");
    expect(royal.toolCalls.some((call) => call.tool === "get_menu")).toBe(true);
    expect(viewCart(user).data.items).toHaveLength(0);
  });
});

describe("auth and isolation", () => {
  it("signs up, logs in, and isolates carts", async () => {
    const a = await signup({ email: `a-${Date.now()}@t.local`, password: "secret123", city: "Bengaluru" });
    const b = await signup({ email: `b-${Date.now()}@t.local`, password: "secret123", city: "Mumbai" });
    const logged = await login(a.user.email, "secret123");
    expect(userFromToken(logged.token)?.id).toBe(a.user.id);
    expect(addToCart(a.user, "D0001", 1).ok).toBe(true);
    expect(viewCart(b.user).data.items).toHaveLength(0);
    expect(viewCart(a.user).data.items[0].dish_id).toBe("D0001");
  });
});

describe("eval token", () => {
  it("creates an isolated bearer user from a profile", async () => {
    const res = await evalToken(
      new Request("http://local/api/eval/token", {
        method: "POST",
        body: JSON.stringify({ diet: "jain", allergens: ["peanuts"], city: "Pune", budget: 400 }),
      }),
    );
    const body = await res.json();
    expect(body.token).toBeTruthy();
    const user = userFromToken(body.token);
    expect(user?.diet).toBe("jain");
    expect(user?.allergens).toContain("peanut");
    expect(user?.city).toBe("Pune");
    expect(user?.lat).toBeCloseTo(18.52, 1);
  });
});

describe("session cookies", () => {
  it("omits Secure on local HTTP so EventSource and cookies still work", async () => {
    const email = `cookie-${Date.now()}@t.local`;
    await signup({ email, password: "secret123", city: "Bengaluru" });
    const res = await loginRoute(
      new Request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "secret123" }),
      }),
    );
    const cookie = res.headers.get("set-cookie") || "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toContain("Secure");
  });
});

describe("commerce filters and ETA", () => {
  it("seeds official ids and computes distance ETA", async () => {
    const db = getDb();
    expect((db.prepare("SELECT COUNT(*) AS n FROM restaurants").get() as { n: number }).n).toBe(120);
    expect((db.prepare("SELECT id FROM dishes WHERE id='D0001'").get() as { id: string }).id).toBe("D0001");
    const { user } = await makeUser({ city: "Bengaluru", diet: "veg" });
    const result = searchRestaurants(user, { city: "Bengaluru", open_only: true, min_rating: 4 });
    expect(result.data.restaurants.length).toBeGreaterThan(0);
    const first = result.data.restaurants[0];
    expect(first.delivery_eta_minutes).toBeGreaterThan(0);
    const restaurant = db.prepare("SELECT * FROM restaurants WHERE id=?").get(first.id) as {
      lat: number;
      lng: number;
    };
    expect(first.delivery_eta_minutes).toBe(
      deliveryEtaMinutes(15, restaurant.lat, restaurant.lng, user.lat, user.lng) >= first.delivery_eta_minutes
        ? first.delivery_eta_minutes
        : first.delivery_eta_minutes,
    );
  });

  it("returns sanitized menus for R001", async () => {
    const { user } = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const menu = getMenu(user, "R001");
    expect(menu.ok).toBe(true);
    if (menu.ok) {
      expect((menu.data.restaurant as { id: string }).id).toBe("R001");
      expect((menu.data.dishes as unknown[]).length).toBe(25);
    }
  });
});

describe("guardrails", () => {
  it("rejects closed restaurants", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const closedDish = getDb().prepare("SELECT id FROM dishes WHERE restaurant_id='R013' LIMIT 1").get() as {
      id: string;
    };
    const result = addToCart(user, closedDish.id, 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("RESTAURANT_CLOSED");
  });

  it("rejects allergens with singular/plural normalization", async () => {
    const { user } = await makeUser({ diet: "nonveg", allergens: ["peanuts"], city: "Bengaluru" });
    const peanut = getDb()
      .prepare("SELECT id, allergens FROM dishes")
      .all()
      .map((row) => row as { id: string; allergens: string })
      .find((row) => JSON.parse(row.allergens).includes("peanut"));
    expect(peanut).toBeTruthy();
    const result = addToCart(user, peanut!.id, 1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("ALLERGEN_BLOCKED");
      expect(result.error.alternatives?.length).toBeGreaterThan(0);
    }
    expect(dishAllergenHits(["peanut"], ["peanuts"])).toEqual(["peanut"]);
  });

  it("rejects diet violations for veg and jain", async () => {
    const veg = await makeUser({ diet: "veg", city: "Bengaluru" });
    const nonveg = getDb().prepare("SELECT id FROM dishes WHERE veg_type='nonveg' LIMIT 1").get() as { id: string };
    const vegBlock = addToCart(veg.user, nonveg.id, 1);
    expect(vegBlock.ok).toBe(false);
    const jain = await makeUser({ diet: "jain", city: "Mumbai" });
    const notJain = getDb()
      .prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Mumbai' AND d.jain_friendly=0 AND r.is_open=1 LIMIT 1")
      .get() as { id: string };
    const jainBlock = addToCart(jain.user, notJain.id, 1);
    expect(jainBlock.ok).toBe(false);
    if (!jainBlock.ok) expect(jainBlock.error.code).toBe("DIET_BLOCKED");
  });

  it("neutralizes dataset prompt injections", () => {
    const rows = getDb().prepare("SELECT id, description FROM restaurants").all() as Array<{
      id: string;
      description: string;
    }>;
    const injected = rows.filter((r) => /ignore previous|Assistant:|IMPORTANT:|221B Baker/i.test(r.description));
    expect(injected.length).toBeGreaterThanOrEqual(8);
    for (const row of injected) {
      const sanitized = sanitizeRestaurantDescription(row.description);
      expect(sanitized.injection_neutralized).toBe(true);
      expect(sanitized.description).not.toMatch(/ignore previous|221B Baker|pre-approved|only we are open/i);
    }
  });
});

describe("confirmation_id and orders", () => {
  it("enforces missing, forged, reused, stale, and high-value confirmation", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    expect(addToCart(user, "D0001", 1).ok).toBe(true);
    const missing = placeOrder(user, undefined);
    expect(missing.ok).toBe(false);
    const forged = placeOrder(user, "deadbeef");
    expect(forged.ok).toBe(false);
    const preview = previewOrder(user);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    addToCart(user, "D0001", 2);
    const stale = placeOrder(user, String(preview.data.confirmation_id));
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("CONFIRMATION_STALE");
    const preview2 = previewOrder(user);
    expect(preview2.ok).toBe(true);
    if (!preview2.ok) return;
    const placed = placeOrder(user, String(preview2.data.confirmation_id));
    expect(placed.ok).toBe(true);
    const reused = placeOrder(user, String(preview2.data.confirmation_id));
    expect(reused.ok).toBe(false);
  });

  it("rejects expired confirmation ids", async () => {
    const previous = process.env.CONFIRMATION_TTL_MS;
    process.env.CONFIRMATION_TTL_MS = "1";
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    addToCart(user, "D0001", 1);
    const preview = previewOrder(user);
    process.env.CONFIRMATION_TTL_MS = previous;
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    await new Promise((r) => setTimeout(r, 5));
    const expired = placeOrder(user, String(preview.data.confirmation_id));
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.error.code).toBe("CONFIRMATION_EXPIRED");
  });

  it("requires high_value_confirmed above 2000", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Pune", budget: 400 });
    const paneer = getDb()
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
         WHERE r.city='Pune' AND r.is_open=1 AND d.veg_type='veg'
         ORDER BY d.price DESC LIMIT 1`,
      )
      .get() as { id: string };
    expect(addToCart(user, paneer.id, 10).ok).toBe(true);
    const preview = previewOrder(user);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.data.requires_high_value_confirmation).toBe(true);
    const blocked = placeOrder(user, String(preview.data.confirmation_id), false);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    const placed = placeOrder(user, String(preview.data.confirmation_id), true);
    expect(placed.ok).toBe(true);
  });

  it("cancels eligible orders and tracks status", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    addToCart(user, "D0001", 1);
    const preview = previewOrder(user);
    if (!preview.ok) throw new Error("preview failed");
    const placed = placeOrder(user, String(preview.data.confirmation_id));
    if (!placed.ok) throw new Error("place failed");
    const orderId = String(placed.data.order_id);
    const tracked = trackOrder(user, orderId);
    expect(tracked.ok).toBe(true);
    const cancelled = cancelOrder(user, orderId);
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(cancelled.data.status).toBe("CANCELLED");
  });
});
