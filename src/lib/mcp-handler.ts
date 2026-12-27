import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { readBearer, userFromToken } from "./auth";
import { getDb } from "./db";
import { createTwiggyMcpServer } from "./mcp-server";
import { startOrderSimulator } from "./simulator";
import { assertRateLimit } from "./security";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-Id",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function mcpOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  getDb();
  startOrderSimulator();
  try {
    assertRateLimit(request, "mcp", 600);
  } catch (error) {
    const err = error as { status?: number; message?: string };
    return withCors(Response.json({ error: err.message }, { status: err.status || 429 }));
  }
  const token = readBearer(request);
  const user = userFromToken(token);
  if (!user) {
    return withCors(
      Response.json(
        { jsonrpc: "2.0", error: { code: -32001, message: "Authorization Bearer token required" }, id: null },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="twiggy-mcp"' } },
      ),
    );
  }

  const server = createTwiggyMcpServer(user.id);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request, {
      authInfo: { token: token || "", clientId: user.id, scopes: ["commerce"] },
    });
    return withCors(response);
  } finally {
    await server.close();
  }
}
