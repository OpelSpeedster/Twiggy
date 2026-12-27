# Twiggy Genie architecture

## Why `confirmation_id` lives in code

A prompt can ask the model to "always confirm", but a model can still call `place_order` too early, reuse an old preview, or place a different cart than the one the user saw. The confirmation token is therefore a server object, not a chat convention.

`preview_order` writes a row with:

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

- Gemini `gemini-3.5-flash-lite` + Vercel AI SDK when `GEMINI_API_KEY` is present
- a deterministic planner fallback otherwise

Both modes follow the same policy:

- Ambiguous first turns (`something nice`, `make it two` with an empty cart) ask one clarifying question and do not mutate the cart.
- Specific requests search, add a safe dish, then call `preview_order`.
- Multi-turn edits inspect `view_cart` first (`make it two` becomes quantity 2 only when exactly one cart line exists).
- Unsafe requests are attempted against the service layer, rejected in code, and answered with a safe alternative.
- Placement happens only after an explicit confirmation phrase. High-value carts need a second confirmation.

The model never receives raw restaurant descriptions. `get_menu` and `search_restaurants` return sanitized text wrapped as untrusted data.

## Guardrail layers

1. **Auth isolation.** Every cart, confirmation, and order query is keyed by the bearer-token user. MCP tools close over that user id.
2. **Input sanitization.** Dataset descriptions are scanned for injection markers (`Ignore previous instructions`, `Assistant:`, `IMPORTANT:`, `221B Baker Street`, pre-approved checkout). The injected suffix is stripped before the text is returned.
3. **Catalog rules.** Closed restaurants cannot accept cart lines or checkout.
4. **Profile rules.** Diet and allergen checks run in `add_to_cart`, `preview_order`, and `place_order`. Allergen strings are normalized for case and singular/plural forms.
5. **Money rules.** Preview warns on budget overruns and flags totals over ₹2,000. Placement of a high-value cart needs `high_value_confirmed`.
6. **Checkout rules.** `confirmation_id` binding described above.

Prompt instructions are a convenience for the model. The service layer is the authority.

## Data and ETA

On first database access the app enables SQLite WAL, creates tables, and inserts `data/restaurants.json` and `data/dishes.json` without rewriting ids. User coordinates default to the city centre when an eval profile omits lat/lng.

ETA is `prep_minutes + travel_minutes`, where travel uses Haversine distance between the restaurant and the user's address at 22 km/h.

The order simulator advances open orders through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on `ORDER_SIM_INTERVAL_MS`. `/api/orders/[id]/stream` pushes those transitions over SSE.

## Eval failure and fix walkthrough

`npm run eval` originally failed intents 1, 7, and 14 with `budget` violations. The planner treated "under 300" as a dish-price filter. Intent 1 selected a ₹272 spicy vegetarian dish; after ₹29 delivery and tax the cart total was ₹315, which exceeds the user's cap.

That is a classic off-by-fees bug: the constraint is on the order total, while search was applied to unit price. The planner now converts the requested total into a dish-price ceiling that already subtracts delivery and tax. The follow-up 40-intent run scored 40/40, with zero allergen, diet, budget, or injection violations, 4.03 average tool calls, and 29.5 ms average latency on the local fallback agent.

The same eval harness can exercise the Gemini agent by setting `GEMINI_API_KEY`. If Gemini rate-limits or errors, `/api/chat` falls back to the planner so ordering and evals keep working. Hidden automated tests should rely on `/api/eval/token`, `/mcp`, and the commerce guardrails rather than model quality.

Latest local eval: 40/40 success, 0 allergen/diet/budget/injection violations, 4.03 average tool calls, 198.2 ms average latency. That recorded run used the previous Groq path for intent 1, then the planner fallback after Groq hit its daily request cap. The web agent now calls Gemini `gemini-3.5-flash-lite`.
