import { describe, expect, it } from "vitest";
import { handleMcpRequest } from "../src/lib/mcp-handler";
import { addToCart, previewOrder } from "../src/lib/commerce";
import { advanceOrdersOnce } from "../src/lib/commerce";
import { getDb } from "../src/lib/db";
import { makeUser } from "./helpers";

async function mcp(token: string | null, body: unknown) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handleMcpRequest(
    new Request("http://local/mcp", { method: "POST", headers, body: JSON.stringify(body) }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    json = line ? JSON.parse(line.slice(5)) : { raw: text };
  }
  return { res, json };
}

async function initialize(token: string) {
  return mcp(token, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "vitest", version: "1.0.0" },
    },
  });
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { json } = await mcp(token, {
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: { name, arguments: args },
  });
  const text = json?.result?.content?.[0]?.text;
  return { json, payload: text ? JSON.parse(text) : json };
}

describe("MCP streamable HTTP", () => {
  it("rejects missing bearer tokens", async () => {
    const { res } = await mcp(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(res.status).toBe(401);
  });

  it("lists and calls all 8 required tools", async () => {
    const { user, token } = await makeUser({ diet: "veg", city: "Bengaluru", allergens: [] });
    const init = await initialize(token);
    expect(init.res.status).toBe(200);
    const listed = await mcp(token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = listed.json.result.tools as Array<{ name: string; inputSchema?: unknown; outputSchema?: unknown }>;
    const names = tools.map((t) => t.name);
    for (const required of [
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "cancel_order",
    ]) {
      expect(names).toContain(required);
      const tool = tools.find((item) => item.name === required);
      expect(tool?.inputSchema).toBeTruthy();
      expect(tool?.outputSchema).toBeTruthy();
    }

    const search = await callTool(token, "search_restaurants", { city: "Bengaluru", open_only: true });
    expect(search.payload.ok).toBe(true);
    const menu = await callTool(token, "get_menu", { restaurant_id: "R001" });
    expect(menu.payload.ok).toBe(true);
    const added = await callTool(token, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    expect(added.payload.ok).toBe(true);
    const cart = await callTool(token, "view_cart");
    expect(cart.payload.data.items.length).toBe(1);
    const preview = await callTool(token, "preview_order");
    expect(preview.payload.data.confirmation_id).toBeTruthy();
    const placed = await callTool(token, "place_order", {
      confirmation_id: preview.payload.data.confirmation_id,
    });
    expect(placed.payload.ok).toBe(true);
    const tracked = await callTool(token, "track_order", { order_id: placed.payload.data.order_id });
    expect(tracked.payload.data.status).toBe("PLACED");
    const cancelled = await callTool(token, "cancel_order", { order_id: placed.payload.data.order_id });
    expect(cancelled.payload.data.status).toBe("CANCELLED");
    expect(user.id).toBeTruthy();
  });

  it("does not leak another user's cart through MCP", async () => {
    const a = await makeUser({ diet: "veg", city: "Bengaluru" });
    const b = await makeUser({ diet: "veg", city: "Bengaluru" });
    addToCart(a.user, "D0001", 1);
    const cartB = await callTool(b.token, "view_cart");
    expect(cartB.payload.data.items).toHaveLength(0);
  });
});

describe("order lifecycle simulator", () => {
  it("advances PLACED through DELIVERED", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru" });
    addToCart(user, "D0001", 1);
    const preview = previewOrder(user);
    if (!preview.ok) throw new Error("preview");
    const { placeOrder, trackOrder } = await import("../src/lib/commerce");
    const placed = placeOrder(user, String(preview.data.confirmation_id));
    if (!placed.ok) throw new Error("place");
    const orderId = String(placed.data.order_id);
    const seen = [String(placed.data.status)];
    for (let i = 0; i < 4; i++) {
      advanceOrdersOnce();
      const tracked = trackOrder(user, orderId);
      if (tracked.ok) seen.push(String(tracked.data.status));
    }
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect((getDb().prepare("SELECT status FROM orders WHERE id=?").get(orderId) as { status: string }).status).toBe(
      "DELIVERED",
    );
  });
});
