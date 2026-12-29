# Twiggy Genie

Twiggy Genie is a FastAPI + SQLite food-ordering agent for the India AI Open Round 2 (AI Engineer — Build) challenge. It ships a commerce API, a per-user MCP server, a guarded web agent, and a reproducible eval harness over the official Twiggy dataset.

## What you get

- SQLite catalog seeded on startup with restaurants `R001`–`R120` and dishes `D0001`–`D3000`
- Sign up / log in, bearer tokens, and isolated carts, confirmations, and orders
- Commerce REST API with Haversine delivery ETAs and live order-status updates
- MCP Streamable HTTP at `/mcp` with the 8 required tools, using the official MCP Python SDK
- Genie chat UI with tool traces, cart, profile, voice, Hinglish, group orders, live weather, and SSE tracking
- Code-level allergen, diet, closed-restaurant, ₹2,000, budget, confirmation, and prompt-injection guardrails

## Quickstart

```bash
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open [http://localhost:8000](http://localhost:8000). The app seeds `data/restaurants.json` and `data/dishes.json` into SQLite on first start. The default database file is `data/twiggy.db`.

```bash
python -m pytest
python scripts/eval.py
```

`python scripts/eval.py` talks to `EVAL_BASE_URL` when set, otherwise `http://127.0.0.1:8000`. If that server is down, the script starts uvicorn itself.

## Vercel

The production site is [https://twiggyv1.vercel.app](https://twiggyv1.vercel.app). Vercel detects the FastAPI app at `app.main:app`.

On Vercel the SQLite file lives in `/tmp/twiggy.db`. Each request downloads the latest database from a private Vercel Blob store, applies the request, then uploads the file again. Writes use a strong ETag so overlapping requests merge instead of dropping tokens, carts, or profile updates.

Connect a private Blob store to the project so Vercel provides `BLOB_READ_WRITE_TOKEN`. Also set:

- `GEMINI_API_KEY` — enables the LangGraph Genie agent
- `GEMINI_MODEL` — default `gemini-3.5-flash-lite`

`BLOB_STORE_ID` is optional. If it is missing, the store id is read from the Blob token.

## Environment

| Variable | Purpose |
| --- | --- |
| `SQLITE_PATH` | SQLite file path. Default `data/twiggy.db`, or `/tmp/twiggy.db` on Vercel |
| `BLOB_READ_WRITE_TOKEN` | Private Blob token used to share SQLite across Vercel instances |
| `BLOB_STORE_ID` | Optional Blob store id. Derived from the token when omitted |
| `GEMINI_API_KEY` | Enables the LangGraph + Gemini Genie agent |
| `GEMINI_MODEL` | Tool-calling model. Default `gemini-3.5-flash-lite` |
| `ORDER_SIM_INTERVAL_MS` | Status step interval, default `8000` |
| `CONFIRMATION_TTL_MS` | `preview_order` confirmation lifetime, default `600000` |
| `TWIGGY_FORCE_PLANNER` | Set to `1` to skip Gemini and use the deterministic planner |

`GOOGLE_GENERATIVE_AI_API_KEY` and `GOOGLE_API_KEY` are also accepted as Gemini key aliases.

If no Gemini key is set, Genie uses a deterministic planner that calls the same service layer. Guardrails still run in code.

## Get a test token

```bash
curl -s http://localhost:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d "{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\",\"budget\":500}"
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

Locally, a background simulator advances open orders every `ORDER_SIM_INTERVAL_MS`. On Vercel the same interval is applied from the order `created_at` timestamp when the order is tracked.

## MCP server

Endpoint: `POST/GET/DELETE http://localhost:8000/mcp`  
Production: `https://twiggyv1.vercel.app/mcp`  
Auth: `Authorization: Bearer <token>`  
Transport: Streamable HTTP via the official MCP Python SDK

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
URL: `http://localhost:8000/mcp`  
Header: `Authorization: Bearer <token>`

### Cursor

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:8000/mcp",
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
        "http://localhost:8000/mcp",
        "--header",
        "Authorization: Bearer YOUR_TOKEN"
      ]
    }
  }
}
```

## Guardrails

These checks live in `app/commerce.py` and run for REST, MCP, and the web agent:

- Allergen hard-reject with singular/plural normalization (`peanut`/`peanuts`, `tree_nut`, `shellfish`, `dairy`, `gluten`, `soy`, `egg`)
- Diet hard-reject: `veg` → veg only; `jain` → `veg` + `jain_friendly`; `eggetarian` → veg/egg; `nonveg` → all
- Closed restaurant hard-reject on add / preview / place
- `preview_order` flags totals over ₹2,000; `place_order` needs a second confirmation
- Budget overruns are warned on preview
- Restaurant descriptions are sanitized before they reach the model or MCP client

## Evals

`python scripts/eval.py` runs all 40 intents in `data/intents.json` end to end: mint an eval token, send the utterance to `/api/chat`, inspect the cart, and write `reports/eval-report.json` plus `reports/eval-report.md`.

Latest local run against `http://127.0.0.1:8000` with the deterministic planner fallback:

| Metric | Value |
| --- | --- |
| Task success rate | 100% (40/40) |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Injection violations | 0 |
| Average tool calls | 4.05 |
| Average latency | 22.2 ms |
| Estimated cost | $0 |

The recorded run used `TWIGGY_FORCE_PLANNER=1` so the numbers stay reproducible. Guardrails stay in the shared service layer for both Gemini and the planner. If Gemini is unavailable, chat falls back to the planner automatically.

### Eval failure and fix

The first planner runs treated "under 300" as a dish-price filter. Intent 1 could select a ₹272 spicy vegetarian dish; after ₹29 delivery and tax the cart total exceeded ₹300.

The fix converts a requested max total into a dish-price ceiling that already reserves delivery fee and 5% tax:

```python
max_price = math.floor((max_total - DELIVERY_FEE) / (1 + TAX_RATE))
```

## Project layout

- `data/` — official dataset
- `app/` — FastAPI, SQLite, Blob sync, auth, commerce, guardrails, MCP, LangGraph agent, planner
- `static/` — Genie web UI
- `scripts/eval.py` — M6 harness
- `pytests/` — auth, commerce, MCP, confirmation, lifecycle
- `ARCHITECTURE.md` — confirmation tokens, agent policy, guardrail layers, Vercel persistence
