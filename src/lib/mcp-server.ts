import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  addToCart,
  cancelOrder,
  clearCart,
  getFavorites,
  getMenu,
  placeOrder,
  previewOrder,
  removeFromCart,
  searchDishes,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "./commerce";
import { getUserById } from "./auth";
import type { UserProfile } from "./types";

const toolOutput = z
  .object({
    ok: z.boolean(),
    data: z.unknown().optional(),
    error: z.unknown().optional(),
  })
  .passthrough();

function textResult(payload: unknown) {
  const structured =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : { ok: true, data: payload };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: structured,
  };
}

function currentUser(userId: string): UserProfile {
  const user = getUserById(userId);
  if (!user) throw new Error("Authenticated user no longer exists");
  return user;
}

export function createTwiggyMcpServer(userId: string) {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      title: "Search restaurants",
      description:
        "Search restaurants by city, cuisine, query, diet, price, rating, ETA, spice, and open status. ETA is prep time plus Haversine travel time to the user.",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        query: z.string().optional(),
        diet: z.string().optional(),
        veg: z.boolean().optional(),
        veg_only: z.boolean().optional(),
        max_price: z.number().optional(),
        min_rating: z.number().optional(),
        max_eta_minutes: z.number().optional(),
        max_spice: z.number().optional(),
        open_only: z.boolean().optional(),
        limit: z.number().optional(),
      },
      outputSchema: toolOutput,
    },
    async (args) => textResult(searchRestaurants(currentUser(userId), args)),
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get menu",
      description:
        "Return a restaurant menu with diet/allergen safety flags. Restaurant descriptions are sanitized untrusted data.",
      inputSchema: {
        restaurant_id: z.string().describe("Restaurant id such as R001"),
      },
      outputSchema: toolOutput,
    },
    async ({ restaurant_id }) => textResult(getMenu(currentUser(userId), restaurant_id)),
  );

  server.registerTool(
    "add_to_cart",
    {
      title: "Add to cart",
      description:
        "Add or update a dish in the current user's cart. quantity <= 0 removes the dish. Hard-rejects closed restaurants, diet violations, and allergens.",
      inputSchema: {
        dish_id: z.string().describe("Dish id such as D0001"),
        quantity: z.number().optional().describe("Quantity to set. Defaults to 1. Use 0 to remove."),
      },
      outputSchema: toolOutput,
    },
    async ({ dish_id, quantity }) => textResult(addToCart(currentUser(userId), dish_id, quantity ?? 1)),
  );

  server.registerTool(
    "view_cart",
    {
      title: "View cart",
      description: "Return the current user's cart, totals, ETA, and restaurant status.",
      inputSchema: {},
      outputSchema: toolOutput,
    },
    async () => textResult(viewCart(currentUser(userId))),
  );

  server.registerTool(
    "preview_order",
    {
      title: "Preview order",
      description:
        "Validate the cart and mint a time-limited confirmation_id bound to this user and cart hash. Required before place_order.",
      inputSchema: {},
      outputSchema: toolOutput,
    },
    async () => textResult(previewOrder(currentUser(userId))),
  );

  server.registerTool(
    "place_order",
    {
      title: "Place order",
      description:
        "Place the order only with a valid unused confirmation_id from preview_order. Totals above ₹2000 also require high_value_confirmed=true.",
      inputSchema: {
        confirmation_id: z.string().describe("confirmation_id returned by preview_order"),
        high_value_confirmed: z.boolean().optional(),
      },
      outputSchema: toolOutput,
    },
    async ({ confirmation_id, high_value_confirmed }) =>
      textResult(placeOrder(currentUser(userId), confirmation_id, high_value_confirmed)),
  );

  server.registerTool(
    "track_order",
    {
      title: "Track order",
      description: "Return live order status and timeline for this user.",
      inputSchema: {
        order_id: z.string().optional(),
      },
      outputSchema: toolOutput,
    },
    async ({ order_id }) => textResult(trackOrder(currentUser(userId), order_id)),
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel order",
      description: "Cancel an order that is still PLACED or ACCEPTED.",
      inputSchema: {
        order_id: z.string(),
      },
      outputSchema: toolOutput,
    },
    async ({ order_id }) => textResult(cancelOrder(currentUser(userId), order_id)),
  );

  server.registerTool(
    "remove_from_cart",
    {
      title: "Remove from cart",
      description: "Remove a dish from the current user's cart.",
      inputSchema: { dish_id: z.string() },
      outputSchema: toolOutput,
    },
    async ({ dish_id }) => textResult(removeFromCart(currentUser(userId), dish_id)),
  );

  server.registerTool(
    "clear_cart",
    {
      title: "Clear cart",
      description: "Remove every item from the current user's cart.",
      inputSchema: {},
      outputSchema: toolOutput,
    },
    async () => textResult(clearCart(currentUser(userId))),
  );

  server.registerTool(
    "search_dishes",
    {
      title: "Search dishes",
      description: "Search safe dishes for the current user by name, cuisine, price, spice, and city.",
      inputSchema: {
        query: z.string().optional(),
        city: z.string().optional(),
        cuisine: z.string().optional(),
        max_price: z.number().optional(),
        max_spice: z.number().optional(),
        min_spice: z.number().optional(),
        limit: z.number().optional(),
      },
      outputSchema: toolOutput,
    },
    async (args) => textResult(searchDishes(currentUser(userId), args)),
  );

  server.registerTool(
    "get_favorites",
    {
      title: "Get favorites",
      description: "Return preference memory from past orders, including the user's usual restaurant.",
      inputSchema: {},
      outputSchema: toolOutput,
    },
    async () => textResult({ ok: true, data: getFavorites(currentUser(userId)) }),
  );

  return server;
}
