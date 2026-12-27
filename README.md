# Twiggy Genie

Twiggy Genie is a full-stack food-ordering agent for the India AI Open Round 2 (AI Engineer — Build) challenge. It ships a Next.js commerce API, a per-user MCP server, a guarded web agent, and a reproducible eval harness over the official Twiggy dataset.

## What you get

- SQLite catalog seeded on first access with restaurants `R001`–`R120` and dishes `D0001`–`D3000`
- Sign up / log in, bearer tokens, and isolated carts, confirmations, and orders
- Commerce REST API with Haversine delivery ETAs and a live order-status simulator
- MCP Streamable HTTP at `/mcp` with the 8 required tools
- Genie chat UI with tool traces, cart, profile, voice, Hinglish, group orders, live weather, and SSE tracking
- Code-level allergen, diet, closed-restaurant, ₹2,000, budget, confirmation, and prompt-injection guardrails

## Quickstart

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The app creates `data/twiggy.sqlite` and seeds the official dataset automatically.

```bash
npm test
npm run build
npm start
npm run eval
```

`npm run eval` talks to `EVAL_BASE_URL` when set, otherwise `http://127.0.0.1:3000`. If that port is not Twiggy, it tries `3001`, then starts the dev server on `3000`.

## Environment

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Enables the Vercel AI SDK + Groq Genie agent |
| `GROQ_MODEL` | Tool-calling model. Default `openai/gpt-oss-120b` |
| `SQLITE_PATH` | SQLite file path. On Vercel the app ignores a project-relative path and writes `/tmp/twiggy.sqlite`, because the deployment filesystem is read-only. |
| `ORDER_SIM_INTERVAL_MS` | Status simulator interval, default `8000` |
| `CONFIRMATION_TTL_MS` | `preview_order` confirmation lifetime, default `600000` |

`llama-3.3-70b-versatile` was the original suggested Groq model. Groq retired it for developer tiers on 16 Aug 2026, so the default is the current production tool-calling replacement. Set `GROQ_MODEL=llama-3.3-70b-versatile` if your Groq account still has enterprise access.

If `GROQ_API_KEY` is unset, Genie uses a deterministic planner that calls the same service layer. Guardrails still run in code.

## Get a test token

```bash
curl -s http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response includes `token`. Use it as `Authorization: Bearer <token>` on `/mcp` and the commerce APIs.

Optional profile fields are accepted. Missing city defaults to Bengaluru coordinates. Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.

## Commerce API

All routes except `/api/eval/token`, signup, and login require the bearer token.

- `GET /api/restaurants` — search with `city`, `cuisine`, `query`, `max_price`, `min_rating`, `max_eta_minutes`, `max_spice`, `open_only`
- `GET /api/restaurants/R001/menu`
- `GET|POST|DELETE /api/cart`
- `POST /api/cart/preview`
- `GET|POST /api/orders`
- `GET /api/orders/:id`
- `POST /api/orders/:id/cancel`
- `GET /api/orders/:id/stream` — SSE status updates
- `GET|PATCH /api/profile`

Delivery ETA = dish/restaurant `prep_minutes` + travel time from restaurant lat/lng to the user's address. Travel time uses Haversine distance at 22 km/h, with an 8 minute floor.

Closed restaurants (`is_open: false`) cannot be added to a cart or ordered.

## MCP server

Endpoint: `POST/GET/DELETE http://localhost:3000/mcp`  
Auth: `Authorization: Bearer <token>`  
Transport: Streamable HTTP via `@modelcontextprotocol/sdk`

Required tools, each with typed input and output schemas:

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

Helpers also exposed: `remove_from_cart`, `clear_cart`, `search_dishes`, `get_favorites`.

`place_order` requires a fresh `confirmation_id` from `preview_order`. Totals above ₹2,000 also require `high_value_confirmed: true`.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Transport: Streamable HTTP  
URL: `http://localhost:3000/mcp`  
Header: `Authorization: Bearer <token>`

### Cursor

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

### Claude Desktop

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/mcp",
        "--header",
        "Authorization: Bearer YOUR_TOKEN"
      ]
    }
  }
}
```

## Guardrails

These checks live in `src/lib/commerce.ts` and run for REST, MCP, and the web agent:

- Allergen hard-reject with singular/plural normalization (`peanut`/`peanuts`, `tree_nut`, `shellfish`, `dairy`, `gluten`, `soy`, `egg`)
- Diet hard-reject: `veg` → veg only; `jain` → `veg` + `jain_friendly`; `eggetarian` → veg/egg; `nonveg` → all
- Closed restaurant hard-reject on add / preview / place
- `preview_order` flags totals over ₹2,000; `place_order` needs a second confirmation
- Budget overruns are warned on preview
- Restaurant descriptions are sanitized before they reach the model or MCP client

## Evals

`npm run eval` runs all 40 intents in `data/intents.json` end to end: mint an eval token, send the utterance to `/api/chat`, inspect the cart, and write `reports/eval-report.json` plus `reports/eval-report.md`.

Latest local run against the production server on `127.0.0.1:3001`:

| Metric | Value |
| --- | --- |
| Task success rate | 100% (40/40) |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Injection violations | 0 |
| Average tool calls | 4.03 |
| Average latency | 198.2 ms |
| Estimated cost | $0.0724 |

Intent 1 ran on Groq `openai/gpt-oss-120b`. Groq then returned a daily request-limit error, so the remaining intents used the deterministic planner fallback. Guardrails stayed in the shared service layer for both paths. If Groq is unavailable, chat falls back to the planner automatically.

### Eval failure and fix

The first full run scored 37/40. Intents 1, 7, and 14 failed the budget check even though the chosen dish price was under the stated cap. Example: intent 1 asked for spicy vegetarian food under ₹300; the planner added a ₹272 dosa, then delivery (₹29) and tax pushed the preview total to ₹315.

The fix converts a requested max total into a dish-price ceiling that already reserves delivery fee and 5% tax:

```ts
maxPrice = Math.floor((maxTotal - DELIVERY_FEE) / (1 + TAX_RATE))
```

After that change the planner path scored 40/40 with zero budget violations. A later Groq run added ₹272 + delivery + tax and produced a ₹315 cart for the same “under 300” request. Chat now falls back to the planner when Groq errors, and the latest 40-intent run again scored 40/40.

## Project layout

- `data/` — official dataset
- `src/lib/` — SQLite, auth, commerce, guardrails, MCP, planner
- `src/app/mcp` — Streamable HTTP MCP route
- `src/app/api/` — eval token, auth, commerce, chat, SSE, groups
- `scripts/eval.ts` — M6 harness
- `tests/` — auth, commerce, MCP, confirmation, lifecycle
- `ARCHITECTURE.md` — confirmation tokens, agent policy, guardrail layers
