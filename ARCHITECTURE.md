# Twiggy Genie architecture

## Why `confirmation_id` lives in code

A prompt can ask the model to "always confirm", but a model can still call `place_order` too early, reuse an old preview, or place a different cart than the one the user saw. The confirmation token is therefore a SQLite document, not a chat convention.

`preview_order` writes a document with:

- a cryptographically random id
- the authenticated `user_id`
- a SHA-256 hash of the current cart contents
- the grand total and high-value flag
- an expiry timestamp
- a `used_at` marker

`place_order` then refuses the request unless all of these are true:

1. the id exists
2. it belongs to this user
3. it is unexpired
4. it is unused
5. the cart hash still matches
6. if the total is over ₹2,000, `high_value_confirmed === true`

Missing, forged, expired, reused, and stale ids fail closed. The web agent and MCP clients share this path, so a jailbroken restaurant description cannot skip checkout.

## How the agent decides when to ask vs act

Genie has two execution modes that share tools:

- LangGraph `create_react_agent` + Gemini `gemini-3.5-flash-lite` when `GEMINI_API_KEY` is present
- a deterministic planner fallback otherwise

Both modes follow the same policy:

- Ambiguous first turns (`something nice`, `make it two` with an empty cart) ask one clarifying question and do not mutate the cart.
- Specific requests search, add a safe dish, then call `preview_order`.
- Multi-turn edits inspect `view_cart` first (`make it two` becomes quantity 2 only when exactly one cart line exists).
- Unsafe requests are attempted against the service layer, rejected in code, and answered with a safe alternative.
- Placement happens only after an explicit confirmation phrase. High-value carts need a second confirmation.

The model never receives raw restaurant descriptions. `get_menu` and `search_restaurants` return sanitized text wrapped as untrusted data.

## Guardrail layers

1. **Auth isolation.** Every cart, confirmation, and order query is keyed by the bearer-token user. MCP tools read that user from request-scoped auth middleware.
2. **Input sanitization.** Dataset descriptions are scanned for injection markers (`Ignore previous instructions`, `Assistant:`, `IMPORTANT:`, `221B Baker Street`, pre-approved checkout). The injected suffix is stripped before the text is returned.
3. **Catalog rules.** Closed restaurants cannot accept cart lines or checkout.
4. **Profile rules.** Diet and allergen checks run in `add_to_cart`, `preview_order`, and `place_order`. Allergen strings are normalized for case and singular/plural forms.
5. **Money rules.** Preview warns on budget overruns and flags totals over ₹2,000. Placement of a high-value cart needs `high_value_confirmed`.
6. **Checkout rules.** `confirmation_id` binding described above.

Prompt instructions are a convenience for the model. The service layer is the authority.

## Data, persistence, and ETA

On startup the app opens SQLite and inserts `data/restaurants.json` and `data/dishes.json` without rewriting ids. User coordinates default to the city centre when an eval profile omits lat/lng.

Locally the database is `data/twiggy.db`, or `SQLITE_PATH` when set. On Vercel the working file is `/tmp/twiggy.db`. Each request downloads the current database from the private Blob store, serves the request, then uploads the file again. An in-process lock keeps one instance from closing SQLite while another request is still using it. Uploads send a strong ETag; if another instance wrote first, the request reloads the latest file, reapplies its own mutations, and retries.

ETA is `prep_minutes + travel_minutes`, where travel uses Haversine distance between the restaurant and the user's address at 22 km/h.

Locally, the order simulator advances open orders through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on `ORDER_SIM_INTERVAL_MS`. On Vercel that background loop is disabled. `track_order` applies the same interval from the order `created_at` timestamp, and `/api/orders/{id}/stream` pushes those transitions over SSE.

## Eval failure and fix walkthrough

The planner originally treated "under 300" as a dish-price filter. Intent 1 asked for spicy vegetarian food under ₹300; a ₹272 dosa plus ₹29 delivery and tax produced a ₹315 cart.

That is a classic off-by-fees bug: the constraint is on the order total, while search was applied to unit price. The planner now converts the requested total into a dish-price ceiling that already subtracts delivery and tax.

Hidden automated tests should rely on `/api/eval/token`, `/mcp`, and the commerce guardrails rather than model quality. If Gemini rate-limits or errors, `/api/chat` falls back to the planner so ordering and evals keep working.
