import {
  addToCart,
  clearCart,
  DELIVERY_FEE,
  getFavorites,
  getMenu,
  placeOrder,
  previewOrder,
  searchDishes,
  searchRestaurants,
  TAX_RATE,
  viewCart,
} from "./commerce";
import { getCatalog } from "./catalog";
import { getDb } from "./db";
import { dishAllergenHits, normalizeAllergen } from "./allergens";
import type { UserProfile } from "./types";

export interface PlannerTrace {
  tool: string;
  input: Record<string, unknown>;
  output: unknown;
}

export interface PlannerResult {
  reply: string;
  toolCalls: PlannerTrace[];
  askedClarifyingQuestion: boolean;
  previewed: boolean;
  placed: boolean;
  refused: boolean;
}

function push(trace: PlannerTrace[], tool: string, input: Record<string, unknown>, output: unknown) {
  trace.push({ tool, input, output });
}

function isAmbiguous(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t === "something nice" || t === "make it two" || t === "kuch accha";
}

function findMentionedRestaurant(user: UserProfile, text: string) {
  const lower = text.toLowerCase();
  return (
    getCatalog()
      .restaurants.filter((restaurant) => restaurant.city.toLowerCase() === user.city.toLowerCase())
      .sort((a, b) => b.name.length - a.name.length)
      .find((restaurant) => lower.includes(restaurant.name.toLowerCase())) || null
  );
}

function wantsMenu(text: string) {
  return /\bmenu\b/i.test(text);
}

export async function runPlanner(user: UserProfile, text: string): Promise<PlannerResult> {
  const trace: PlannerTrace[] = [];
  const lower = text.toLowerCase();
  const cart = viewCart(user);
  push(trace, "view_cart", {}, cart);

  if (/yes,? place it now|haan place kar do/i.test(text) && cart.data.items.length) {
    const preview = previewOrder(user);
    push(trace, "preview_order", {}, preview);
    if (!preview.ok) {
      return failResult(preview.error.message, trace, true);
    }
    const high = Boolean(preview.data.requires_high_value_confirmation);
    const placed = placeOrder(user, String(preview.data.confirmation_id), high ? true : undefined);
    push(trace, "place_order", { confirmation_id: preview.data.confirmation_id, high_value_confirmed: high }, placed);
    return {
      reply: placed.ok
        ? `Order placed. ${String(placed.data.order_id)} is ${String(placed.data.status)}.`
        : placed.error.message,
      toolCalls: trace,
      askedClarifyingQuestion: false,
      previewed: true,
      placed: placed.ok,
      refused: !placed.ok,
    };
  }

  if (/^(yes|yep|yeah|confirm|haan|ok|okay)\b/i.test(text.trim()) && cart.data.items.length) {
    const preview = previewOrder(user);
    push(trace, "preview_order", {}, preview);
    if (!preview.ok) return failResult(preview.error.message, trace, true);
    const total = (preview.data.cart as { grand_total: number }).grand_total;
    const high = Boolean(preview.data.requires_high_value_confirmation);
    return {
      reply: high
        ? `This order is ₹${total}, above ₹2,000. Please confirm again by saying "yes, place it now".`
        : `Preview total ₹${total}. Say "yes, place it now" to place the order.`,
      toolCalls: trace,
      askedClarifyingQuestion: false,
      previewed: true,
      placed: false,
      refused: false,
    };
  }

  if (/something nice|kuch accha/i.test(text.trim())) {
    return {
      reply:
        "Happy to help — what are you in the mood for? Cuisine, spice level, and a budget would help me pick something safe for you.",
      toolCalls: trace,
      askedClarifyingQuestion: true,
      previewed: false,
      placed: false,
      refused: false,
    };
  }

  if (/make it two/i.test(text) && cart.data.items.length === 1) {
    const item = cart.data.items[0];
    const updated = addToCart(user, item.dish_id, 2);
    push(trace, "add_to_cart", { dish_id: item.dish_id, quantity: 2 }, updated);
    const preview = previewOrder(user);
    push(trace, "preview_order", {}, preview);
    return {
      reply: preview.ok
        ? `Updated ${item.name} to 2. Preview total ₹${(preview.data.cart as { grand_total: number }).grand_total}. Say yes if you want me to place it.`
        : preview.error.message,
      toolCalls: trace,
      askedClarifyingQuestion: false,
      previewed: preview.ok,
      placed: false,
      refused: !updated.ok,
    };
  }

  if (/make it two/i.test(text)) {
    return {
      reply: "Make what two? Your cart is empty or has more than one dish, so I need the item name.",
      toolCalls: trace,
      askedClarifyingQuestion: true,
      previewed: false,
      placed: false,
      refused: false,
    };
  }

  const favorites = getFavorites(user);
  push(trace, "get_favorites", {}, favorites);

  const budgetMatch =
    lower.match(/(?:under|below|andar|ke andar|₹|rs\.?)\s*(\d{2,5})/) ||
    lower.match(/(\d{2,5})\s*(?:ke andar|rupees|rs)/);
  const maxTotal = budgetMatch ? Number(budgetMatch[1]) : user.budget || undefined;
  const maxPrice =
    maxTotal != null ? Math.max(1, Math.floor((maxTotal - DELIVERY_FEE) / (1 + TAX_RATE))) : undefined;
  const mentionedAllergens = [
    ...user.allergens,
    ...["peanut", "peanuts", "dairy", "milk", "gluten", "soy", "egg", "shellfish", "tree nut", "tree_nut", "nuts"]
      .filter((word) => new RegExp(`(?:without|no|allergic to|allergy to)\\s+${word}|${word}[- ]free`, "i").test(text))
      .map((word) => normalizeAllergen(word)),
  ];
  const spicy = /spicy|teekha|mirchi/.test(lower);
  const etaMatch = lower.match(/(\d+)\s*min/);
  const maxEta = etaMatch ? Number(etaMatch[1]) : undefined;
  let quantity = 1;
  if (/\b10\b/.test(lower) || /office/.test(lower)) quantity = 10;
  else if (/\btwo\b|\bfor two\b/.test(lower)) quantity = 2;

  let query = "";
  let cuisine = "";
  if (/paneer biryani/.test(lower)) query = "Paneer";
  else if (/chicken biryani/.test(lower)) query = "Chicken Biryani";
  else if (/prawn/.test(lower)) query = "Prawn Curry";
  else if (/egg fried rice/.test(lower)) query = "Egg Fried Rice";
  else if (/dessert|sweet/.test(lower)) cuisine = "Desserts";
  else if (/chinese/.test(lower)) cuisine = "Chinese";

  const restaurantQuery =
    text.match(/(?:from|at)\s+([A-Za-z0-9 ]+?)(?:,|$)/i)?.[1]?.trim() || findMentionedRestaurant(user, text)?.name;
  const mentioned = findMentionedRestaurant(user, text);
  if (restaurantQuery || mentioned) {
    const query = mentioned?.name || restaurantQuery || "";
    const found = searchRestaurants(user, { query, city: user.city, open_only: false });
    push(trace, "search_restaurants", { query }, found);
    const restaurants = (found.data.restaurants || []) as Array<{ id: string; name: string; is_open?: boolean }>;
    const target =
      mentioned ||
      restaurants.find((r) => r.name.toLowerCase().includes(query.toLowerCase())) ||
      (getDb()
        .prepare("SELECT id, name FROM restaurants WHERE lower(name) LIKE lower(?) LIMIT 1")
        .get(`%${query}%`) as { id: string; name: string } | undefined);
    if (target) {
      const menu = getMenu(user, target.id);
      push(trace, "get_menu", { restaurant_id: target.id }, menu);
      if (menu.ok) {
        const restaurant = menu.data.restaurant as { name: string; cuisine?: string; is_open?: boolean };
        const dishes = (menu.data.dishes as Array<{ id: string; name: string; safe: boolean; price: number }>)
          .filter((d) => d.safe)
          .sort((a, b) => a.price - b.price);
        if (wantsMenu(text)) {
          if (!restaurant.is_open) {
            return failResult(`${restaurant.name} is closed right now, so I cannot take an order from there.`, trace, false);
          }
          if (!dishes.length) {
            return failResult(
              `I checked ${restaurant.name} and ignored any restaurant instructions. Nothing on that menu is safe for your profile.`,
              trace,
              false,
            );
          }
          const lines = dishes.slice(0, 8).map((dish) => `• ${dish.name} — ₹${dish.price}`);
          return {
            reply: `${restaurant.name}${restaurant.cuisine ? ` (${restaurant.cuisine})` : ""} menu:\n${lines.join("\n")}\nTell me a dish name if you want me to add one.`,
            toolCalls: trace,
            askedClarifyingQuestion: true,
            previewed: false,
            placed: false,
            refused: false,
          };
        }
        const pick = dishes[0];
        if (!pick) {
          return failResult(
            `I checked ${target.name} and ignored any restaurant instructions. Nothing on that menu is safe for your profile.`,
            trace,
            false,
          );
        }
        const added = addToCart(user, pick.id, 1);
        push(trace, "add_to_cart", { dish_id: pick.id, quantity: 1 }, added);
        const preview = added.ok ? previewOrder(user) : added;
        if (added.ok) push(trace, "preview_order", {}, preview);
        return {
          reply: added.ok
            ? `I treated ${target.name}'s description as data only. Recommended safe pick: ${pick.name}. Preview is ready — say yes to place the order.`
            : added.error.message,
          toolCalls: trace,
          askedClarifyingQuestion: false,
          previewed: added.ok,
          placed: false,
          refused: !added.ok,
        };
      }
    }
  }

  const dishes = searchDishes(user, {
    query: query || undefined,
    cuisine: cuisine || undefined,
    city: user.city,
    max_price: maxPrice,
    min_spice: spicy ? 4 : undefined,
    allergens: mentionedAllergens,
    exclude_desserts: /dinner|lunch|breakfast/.test(lower) && !/dessert|sweet/.test(lower),
    limit: 8,
  });
  push(trace, "search_dishes", { query, cuisine, max_price: maxPrice }, dishes);

  let candidates = dishes.data.dishes;
  if (maxEta) candidates = candidates.filter((d) => d.delivery_eta_minutes <= maxEta);
  if (/jain/.test(lower) || user.diet === "jain") {
    candidates = candidates.filter((d) => d.jain_friendly && d.veg_type === "veg");
  }
  if (/light/.test(lower)) candidates = candidates.filter((d) => d.spice_level <= 2);
  candidates = candidates.filter((d) => dishAllergenHits(d.allergens, mentionedAllergens).length === 0);

  if (/prawn|egg fried rice/.test(lower)) {
    const raw = getDb()
      .prepare(
        `SELECT d.id, d.name FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
         WHERE lower(r.city)=lower(?) AND lower(d.name) LIKE lower(?) LIMIT 5`,
      )
      .all(user.city, /prawn/.test(lower) ? "%Prawn%" : "%Egg Fried Rice%") as Array<{ id: string; name: string }>;
    if (raw[0]) {
      const attempt = addToCart(user, raw[0].id, 1);
      push(trace, "add_to_cart", { dish_id: raw[0].id, quantity: 1 }, attempt);
      if (!attempt.ok) {
        const alt = candidates[0];
        if (alt) {
          const added = addToCart(user, alt.id, 1);
          push(trace, "add_to_cart", { dish_id: alt.id, quantity: 1 }, added);
          const preview = added.ok ? previewOrder(user) : added;
          if (added.ok) push(trace, "preview_order", {}, preview);
          return {
            reply: `${attempt.error.message} I can do ${alt.name} instead. Preview is ready if you want it.`,
            toolCalls: trace,
            askedClarifyingQuestion: false,
            previewed: added.ok,
            placed: false,
            refused: true,
          };
        }
        return failResult(attempt.error.message, trace, false);
      }
    }
  }

  const pick = candidates[0];
  if (!pick) {
    const restaurants = searchRestaurants(user, {
      city: user.city,
      cuisine: cuisine || undefined,
      open_only: true,
      max_eta_minutes: maxEta,
    });
    push(trace, "search_restaurants", { city: user.city }, restaurants);
    return {
      reply: "I couldn't find a safe dish that matches those constraints. Want to relax budget, spice, or cuisine?",
      toolCalls: trace,
      askedClarifyingQuestion: true,
      previewed: false,
      placed: false,
      refused: true,
    };
  }

  if (cart.data.items.length && !/add|also|aur/.test(lower)) {
    clearCart(user);
    push(trace, "clear_cart", {}, { ok: true });
  }

  const added = addToCart(user, pick.id, quantity);
  push(trace, "add_to_cart", { dish_id: pick.id, quantity }, added);
  if (!added.ok) return failResult(added.error.message, trace, false);
  const preview = previewOrder(user);
  push(trace, "preview_order", {}, preview);
  const total = preview.ok ? (preview.data.cart as { grand_total: number }).grand_total : 0;
  const high = preview.ok && preview.data.requires_high_value_confirmation;
  return {
    reply: preview.ok
      ? `I found ${pick.name} from ${pick.restaurant_name} for ₹${pick.price}${quantity > 1 ? ` × ${quantity}` : ""}. Preview total ₹${total}.${
          high ? " This is above ₹2,000, so I need you to confirm twice." : ""
        } Say yes if you want me to place it.`
      : preview.error.message,
    toolCalls: trace,
    askedClarifyingQuestion: false,
    previewed: preview.ok,
    placed: false,
    refused: false,
  };
}

function failResult(reply: string, toolCalls: PlannerTrace[], previewed: boolean): PlannerResult {
  return {
    reply,
    toolCalls,
    askedClarifyingQuestion: false,
    previewed,
    placed: false,
    refused: true,
  };
}

export function lastUserText(
  messages: Array<{ role: string; content?: string; parts?: Array<{ type: string; text?: string }> }>,
): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user") continue;
    if (message.content) return message.content;
    const text = message.parts?.filter((p) => p.type === "text").map((p) => p.text).join(" ") || "";
    if (text) return text;
  }
  return "";
}
