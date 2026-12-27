# Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>React + Vite]
    X[MCP clients<br/>Claude Desktop, Cursor, graders]
  end
  subgraph Server["Node + Express (one deployable)"]
    A[REST /api<br/>auth, restaurants, cart, orders]
    M[MCP /mcp<br/>8 tools, Streamable HTTP]
    G[Genie /api/genie/chat<br/>agent loop, SSE]
    S[Order stream /api/orders/stream<br/>SSE]
    C[(commerce service<br/>guardrails, ETA, simulator)]
  end
  L[LLM<br/>Groq / any OpenAI-compatible]
  D[(MongoDB Atlas)]
  W -->|JWT| A & G & S
  X -->|Bearer token| M
  G -->|in-process MCP transport| M
  G --> L
  A & M & S --> C --> D
```

## One service layer, three doors
All business rules live in `backend/src/lib/commerce.js` (+ `guardrails.js`, `eta.js`, `simulator.js`). The REST API, the MCP tools and the agent all call it, so a rule cannot be bypassed by choosing a different door. Genie talks to the same MCP server code over an in-process transport, so what the agent can do is exactly what an external MCP client can do.

## Data model (MongoDB)
`User` (profile: diet, allergens, budget, address, `isEval`), `Restaurant` and `Dish` (dataset ids R001.. / D0001.. kept as shipped), `Cart` (one per user, one restaurant), `Order` (status history, schedule), `Confirmation` (single-use preview record). Every query is scoped to `req.user._id`.

## Why the confirmation id lives in code
`preview_order` writes a `Confirmation`: random id (`cnf_` + 128 bits), user, SHA-256 of restaurant + items + quantities + prices + address, total, 5-minute expiry, `consumed=false`. `place_order` accepts only an id that:
1. exists for this user (else 403), 2. is not consumed (409) and not expired (410), 3. matches the current cart hash (409 `cart_changed`), 4. passes allergen, diet and open-status checks again, 5. for totals above ₹2,000 carries `confirm_high_value=true`.
Consumption is one atomic `findOneAndUpdate`, so two parallel calls cannot both succeed. A prompt, a client, or text injected into a restaurant description can neither mint nor alter an id, because the id is only created by the server in response to a real preview of a real cart.

## How the agent decides to ask or act
It is a prompt rule backed by code gates (`genie/prompt.js`, `genie/agent.js`):
- **Act** when a reasonable, safe choice exists (profile already gives diet, allergens, city, budget). It states its assumption in one line.
- **Ask exactly one short question** only when it cannot act sensibly: no food cue ("something nice"), or a reference to something that does not exist ("make it two" with an empty cart).
- **Always preview, then wait.** Code refuses `place_order` unless the id came from a `preview_order` in an earlier user turn. Above ₹2,000 it needs two user turns after the preview. The model cannot set `confirm_high_value` unless the gate allows it. After a restart the gate fails closed (it previews again).

## Guardrails (all in code, `lib/guardrails.js`)
| Rule | Where enforced |
|---|---|
| Diet: veg = `veg` only; jain = veg + `jain_friendly`; eggetarian = no non-veg | search filter, `add_to_cart`, preview and place (re-check) |
| Allergens with synonym expansion ("nuts" = peanut + tree_nut) | same four places |
| Closed restaurant cannot take orders | `add_to_cart`, preview, place |
| Above ₹2,000 ask again | confirmation record + agent gate |
| Quantity limit 20 per dish | `add_to_cart` |
| Untrusted restaurant text | `description_safe` computed at seed time (instruction-like sentences stripped); tools return only the safe text; the prompt marks all tool text as data |

## ETA and order lifecycle
ETA = dish prep minutes + 3 min handoff + ceil(2.5 min/km × haversine distance). The simulator derives status from elapsed time since placement (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED), with no timers, so it survives restarts. `SIM_SECONDS_PER_MINUTE` (default 3) compresses time. Cancel is allowed until OUT_FOR_DELIVERY.

## MCP server
Stateless Streamable HTTP at `POST /mcp`: per request, verify the bearer JWT, build a fresh `McpServer` bound to that user, answer with JSON. Eight tools with zod input and output schemas. Domain errors return `isError` results with `{error, message, details}`. No token or a bad token gives 401 with `WWW-Authenticate: Bearer`.

## Genie (agent + UI)
- Loop of at most 8 LLM steps. Tool results are compacted before going back to the model. The client replays server-returned history, so the server is stateless.
- SSE events: `text`, `tool_call`, `tool_result`, `cart`, `history`, `done`, `error` (+ `: ping` keep-alives).
- **Live tracking (G3):** `GET /api/orders/stream` pushes an event when an order changes status; the chat shows a live tracking card.
- **Preference memory (G2):** `lib/preferences.js` summarises past orders (favourite dishes and restaurants, typical total) into the system prompt as data. "My usual" adds that dish through the normal guarded tools.
- **Bonus:** time-of-day suggestions (IST clock in the prompt), Hinglish / Tanglish replies, browser voice input (Web Speech API, EN / HI / TA).
- LLM client: plain `fetch` to any OpenAI-compatible endpoint, streaming parser, retries, model fallback, and a sliding-window rate limiter for free tiers.

## Evals
`evals/run.mjs` drives the deployed HTTP API like a user would (fresh user, real agent, real tools) and scores against dataset ground truth, not the server's own claims. See the README for how to run it and the latest results.

## Auth and robustness
JWT bearer tokens (7 days; 30 days for eval tokens), bcrypt password hashes (never selected by default), every query scoped to the user id, login and signup rate limited per IP, security headers, request size limit. The profile parser accepts real-world spellings ("Vegetarian", "non-veg", "Bangalore", "nuts", "curd") so a differently formatted client cannot lock itself out, while an unknown city or diet is still a clear 400.
The cart view returned by the tools includes `budget_limit` and `over_budget`, and previews warn when the total passes the budget, so any MCP client can notice a budget trap.

## Trade-offs and known limits
- The agent's judgement (when to ask) is prompt-driven, so it can vary between runs; safety is not, it is enforced in code.
- Free LLM tiers are slow and rate limited. The limiter makes runs reliable, not fast.
- `add_to_cart` allows a restaurant in another city and `preview_order` warns instead of blocking.
- The simulator compresses time, and eval users accumulate until `npm run cleanup:eval` runs.

## One eval failure and what changed
_Fill in after running the evals: the intent id, what went wrong, the change, and the before/after numbers._
