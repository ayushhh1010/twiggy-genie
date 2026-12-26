# Twiggy Genie

[Open the live app](https://twiggy-genie-e4vo.onrender.com) · [Health check](https://twiggy-genie-e4vo.onrender.com/healthz) · [Get a test token](#get-a-test-token)

Connect at `https://twiggy-genie-e4vo.onrender.com/mcp` using Streamable HTTP with OAuth or a private bearer header. Open the app first if the free service is asleep. Allow about a minute for startup.

[![Checks](https://github.com/ayushhh1010/twiggy-genie/actions/workflows/checks.yml/badge.svg)](https://github.com/ayushhh1010/twiggy-genie/actions/workflows/checks.yml)

Order simulated food through Genie or any Streamable HTTP MCP client that supports OAuth or bearer headers. The same eight typed tools serve both paths. The catalogue covers 120 restaurants and 3,000 dishes in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune.

[Architecture and trade-offs](ARCHITECTURE.md) · [Per-intent results](docs/eval.json) · [Original dataset guide](data/twiggy_genie_v1/README.md)

## Test logins and reviewer access

* **Guest demo.** Open the [live app](https://twiggy-genie-e4vo.onrender.com/) in a fresh private window. No login is required. Wait for the empty cart and Bengaluru profile. All placements, cancellations and delivery updates are simulated.
* **Sign-up and login test.** Click the avatar, choose **Create account**, enter a unique test email such as `review-<random-id>@example.test` and a fresh password of at least 10 characters. Use fictional delivery details. Sign out and sign back in with those credentials. Use a second private browser profile and a distinct test account to check isolation. Each signup has its own cart. There is no shared password or pre-seeded login.
* **Automated MCP tests.** [Mint a test token](#get-a-test-token) for a new profile. This account is separate from the browser guest. Use OAuth with a registered test account to share state between an assistant and the web UI. Never put tokens in a public URL or issue.

## Feature status

| Area | Status | What to check |
| --- | --- | --- |
| Accounts and commerce | Implemented | Profiles, six-city seed, filters, distance-based estimates, single-restaurant carts and simulated order history |
| Remote MCP | Implemented | Eight typed tools on `/mcp`, bearer tokens, OAuth, five-minute single-use previews and a second approval above ₹2,000 |
| Genie chat | Implemented | Streaming text, expandable tool calls, live cart, clarification, quantity changes, swaps, explicit approval and cancellation |
| Guardrails | Implemented for supported inputs | Profile and cart restrictions are enforced on the server. Natural language is open-ended. Check the interpreted limits and listed ingredients. |
| Memory and tracking | Implemented | “My usual” previews a previous order. SSE updates order status and cart state. |
| Group orders and Hinglish | Implemented | One-hour revocable invitations, host checkout, “do kar do” and “haan” |
| Voice | Browser-dependent | Speech input, draft review and read-aloud. Automated tests simulate speech events. Physical microphone quality remains device-dependent. |
| Suggestions | Time-based | India-time meal prompts. No weather integration. |
| Evaluation and availability | Limited | Five original requests have no matching menu rows. The free host can sleep and model quotas can cause local fallback. |

## Run locally

Use Node.js 22.17+ on the 22.x line and npm. The checked-in seed is ready to use. No model key, Docker daemon or database account is required.

```sh
npm ci
npm run build
npm start
```

Open [Genie](http://127.0.0.1:3000) or use `http://127.0.0.1:3000/mcp`. Local PostgreSQL data lives under ignored `local/pgdata`. Run a single embedded instance. Set `DATABASE_URL` before startup for managed PostgreSQL. `npm run dev` builds the UI once and watches server files. Rebuild after UI edits.

Try “order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian”. Inspect the tool trace. Try “make it two” or “swap it for something less spicy”. A request that exceeds the budget stops for review. “Yes” is a separate turn after preview. An order above ₹2,000 requires a second yes. No payment or real delivery occurs.

In Genie, try “order paneer”, then “I can spend only 300” or “do not spend more than 300”. Genie saves the ₹300 ceiling on the whole cart before model inference. Earlier approvals expire and checkout stays blocked while the total exceeds the ceiling. Try “swap the paneer for something less spicy”. Genie keeps the portion count and looks for a milder version of the same recipe first. If no comparable dish fits the restrictions, Genie asks you to choose before changing the cart. External MCP clients should apply a new spending ceiling using `add_to_cart` with `mode: "restrict"` and `constraints.max_price` on an existing cart.

Guests start vegetarian in Bengaluru with a ₹500 budget and no listed allergies. Edit preferences via the city selector. Enter a delivery address and optional coordinates. Create an account from the avatar to keep a profile and history. The app reads only the supplied dietary fields. It cannot assess kitchen cross-contact.

## Connect your assistant

1. Create a registered [Twiggy account](https://twiggy-genie-e4vo.onrender.com) and set your city, address, diet, allergens and budget. Guest sessions are separate.
2. In a remote MCP client, add `https://twiggy-genie-e4vo.onrender.com/mcp` as a Streamable HTTP server. Select **OAuth** with dynamic client registration. In ChatGPT use a custom app if your account and workspace have [developer access](https://developers.openai.com/plugins/build/auth/). Client availability depends on the host.
3. Verify the callback shown in the consent page. Sign in to Twiggy and allow access. Ask “Show my cart”, then request a meal and review the preview. Check that the same cart appears in Genie. Disconnect from **My account → Connect an MCP client → Disconnect all OAuth assistants**.

The server supports [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), S256 PKCE and rotating refresh tokens. The scope is `twiggy`. The resource is the exact server URL ending in `/mcp`. Public clients use `none` and confidential clients use `client_secret_post`. The [OAuth exercise](scripts/oauth-flow.ts) covers discovery, approval, denial, SDK calls, shared cart, replay and revocation. The browser does not need the Groq key. A remote assistant uses its own model.

## Language and privacy

The live app uses [GPT-OSS 120B through Groq](https://console.groq.com/docs/model/openai/gpt-oss-120b) to interpret English and Hinglish. To enable this locally set `GENIE_LLM=groq` and `GROQ_API_KEY` in the server environment. Use a free-only key if you need zero spend. Without a key or during provider failures, local rules and retrieval handle supported requests. Expand the chat trace for the model path and MCP calls.

The checked box below the composer allows sending your current food message and cart item names and quantities to Groq. Keep personal details out of messages. Uncheck it for local processing or send `localOnly: true` with the chat request. The saved profile and address are excluded from model context. Review [Groq data handling](https://console.groq.com/docs/your-data). Voice features depend on browser support.

## Get a test token

For the live service, set `BASE` (PowerShell `$base`) to `https://twiggy-genie-e4vo.onrender.com` in the examples below. Leave the local value to test your own server.

`POST /api/eval/token` creates a new independent user on every request. It returns JSON with a single `token` field. The seven-day token works for both MCP and the HTTP API. Keep it private.

```sh
BASE=http://127.0.0.1:3000
TOKEN=$(curl -fsS "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).token")
npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call \
  --tool-name get_menu --tool-arg restaurant_id=R001
```

In PowerShell the equivalent smoke test is

```powershell
$base = 'http://127.0.0.1:3000'
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
npx -y @modelcontextprotocol/inspector --cli "$base/mcp" --transport http --header "Authorization: Bearer $token" --method tools/call --tool-name view_cart
```

For an existing account, sign in and open **My account → Connect an MCP client**. Confirm your password to mint a revocable MCP-only token. Configure your client's Streamable HTTP URL to end in `/mcp` and set `Authorization: Bearer <token>`. Use this option for clients that support custom headers. The [Inspector CLI](https://modelcontextprotocol.io/docs/tools/inspector) works without browser CORS setup.

Diet values are `veg`, `jain`, `eggetarian` and `nonveg`. Supported allergen IDs are `dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy` and `tree_nut`. Use catalogue city spelling. A profile may also supply `address`, `lat` and `lng`. Without coordinates the city restaurant centroid is used.

## Tool guide

For a broad request, leave out `query` and `cuisine`. For example, a spicy vegetarian dish under ₹300 in 30 minutes without peanuts or dairy maps to `{"veg":true,"min_spice":4,"max_price":299,"max_eta_minutes":30,"exclude_allergens":["peanut","dairy"]}`. Use the same filters for the menu and pass them as `constraints` when adding the dish. Check the individual dish's ETA and price in `best_match`. Restaurant-level minimums can come from different dishes.

The server also recognizes short preference queries such as “spicy vegetarian dish” and “spicy dosa”. A named food remains required and a preference can only tighten a supplied limit. For an uncapped positive spice minimum, spicy matches appear first within each menu. Remote search and menu calls log only the tool and result count under `mcp.catalogue`.

All input objects are validated. Results include structured content and a JSON text representation. Errors use MCP tool errors. The same commerce operations are available over `POST /api/tools/<name>` with a JSON body.

| Tool | Example arguments | Effect |
| --- | --- | --- |
| search_restaurants | `{"veg":true,"max_price":299,"min_rating":4,"max_eta_minutes":30,"min_spice":4}` | Open, eligible venues and best match per venue |
| get_menu | `{"restaurant_id":"R001"}` | Eligible dishes with rating, allergens and ETA |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` | Add servings. Set mode to set for absolute quantity, use zero to remove, or replace with replace_dish_id |
| view_cart | `{}` | Items, version, ETA, INR total and budget |
| preview_order | `{}` | Delivery summary and five-minute confirmation_id |
| place_order | `{"confirmation_id":"<from preview>"}` | One-use checkout. AWAITING_CONFIRMATION requires another user approval and the newly returned ID |
| track_order | `{}`, `{"recent_limit":2}` or `{"order_id":"abc123"}` | Latest order and recent history, or one order by UUID or unique suffix |
| cancel_order | `{"order_id":"<uuid>"}` | Full ID only. Cancel before PREPARING |

**Recovering an order in a new chat.** Ask “Show my last two Twiggy orders” or “Track my order ending abc123”. With no ID, `track_order` returns the latest order and `recent_orders` summaries with full IDs, references, timestamps, restaurants, totals and statuses. The default is five summaries, configurable from one to ten. Supplying an ID returns just the matched order. Short references accept the last 6–12 hexadecimal characters, ignoring case. Ambiguous references require a longer suffix or UUID. Only the signed-in owner can retrieve an order. Checkout confirmations expire independently and cannot be recovered from history.

For an existing custom ChatGPT connection, [refresh the tool metadata](https://developers.openai.com/plugins/deploy/connect-chatgpt) after server updates and start a new chat. Tool descriptions describe the transaction. ChatGPT controls its own permission prompts. Twiggy still validates a single-use confirmation, rechecks the cart, and requires a second confirmation for totals above ₹2,000.

Search and menu also accept `query`, `cuisine`, `diet`, `exclude_allergens`, `min_price` and `max_spice`. Search supports `include_closed`, `city` and `limit`. Price filters are per dish. The profile budget applies to the full cart. All cart lines must share an open restaurant in the delivery city. Time estimates combine prep minutes and distance-based travel. Simulated status advances every 15 seconds, reaching delivery at 60 seconds.

Browser routes include `POST /api/signup` (email, password of at least ten characters, profile), `POST /api/login`, `POST /api/logout`, `GET /api/me`, `PUT /api/profile`, `POST /api/chat` (message), `GET /api/events`, `GET /healthz` (liveness) and `GET /readyz` (database). Chat streams tool calls, summaries, previews and text. EventSource pushes changes to orders and carts. Group links allow additions for one hour. Test with a separate browser session.

For an atomic multi-item add, use `{"dish_id":"D0001","quantity":1,"additional_items":[{"dish_id":"D0003","quantity":1}],"constraints":{"max_price":900,"veg":true}}`. The entire add fails if any line is ineligible. Pass temporary limits in `add_to_cart.constraints` when using a remote assistant. Search filters alone do not set cart limits. The full-cart price, ETA, diet and allergen restrictions persist across cart edits, new chats, group additions and checkout. They can only tighten until you empty the cart. A successful checkout also resets them.

For a later correction, call `view_cart` and use the current version and an existing line's dish ID in `add_to_cart`. For example, `{"dish_id":"D0001","mode":"restrict","version":1,"constraints":{"max_price":199,"exclude_allergens":["dairy"]}}` tightens limits without changing quantities. Omit `constraints` in this mode to revoke a preview after a decline. An external assistant has to relay these changes to the server. Refresh cached tool schemas if this mode is missing. If the cart returns `blocked_reason`, help the user remove or replace conflicting lines. Always show a fresh preview and wait for explicit approval before placing.

Genie checks dietary corrections before contacting the model, including in local-only mode. Try “order paneer” followed by “I can’t have dairy”. A dairy-containing cart stays visible with checkout blocked until you remove or replace the conflicting items. An allergy list containing an unverified ingredient, such as “peanuts and kiwi”, blocks the entire request even when one ingredient is recognized. Clear an existing cart or use **New chat** if it is empty to begin a different request. The catalogue only describes declared allergens. It cannot establish that a kitchen is safe for a particular allergy.

### Checking revised restrictions

Start with an empty Bengaluru vegetarian cart and a ₹500 profile budget. Disable model sharing to exercise the local planner. Send “order paneer”, then try one correction per fresh cart.

| Follow-up | Expected behavior |
| --- | --- |
| “My budget is now 300”, “300 is my limit” or “I only have 300 left for food” | The ₹409 cart remains visible. The ₹300 cap blocks old and new approvals. |
| “My budget is now lower” | Checkout pauses for a rupee amount. Reply “300” to set the cap. A higher answer cannot relax a stricter existing cap. |
| “Dairy makes me sick” | Dairy is excluded. The paneer remains blocked until removed or replaced with an eligible dish. |
| “Kiwi and dairy make me sick” | The menu cannot verify the full list. Clear the blocked cart before starting over. |

A plain “yes” cannot resolve an unclear spending limit, pick an alternative or authorize a blocked cart. After a valid change, review the new preview before confirming. These examples test the supplied catalogue and cannot establish real-world food safety.

## Voice on mobile

Tap the microphone and wait for the red dot and “Listening…” before speaking. The red square stops recording and the × discards it. Review the final text in the message box and tap Send. Speech alone cannot submit an order. “Read aloud” controls replies independently. The browser handles English (India) recognition and may send audio to its speech provider. Recognition availability and accuracy depend on the browser, network and microphone. Typed input remains available.

Run `npm run build`, install the test browser with `npx playwright-core install chromium` if needed, then run `npm run test:voice`. The test runs Chromium at five screen sizes against a disposable local database with speech events simulated and model calls disabled. It checks capture, cancellation, blocked access, draft preservation, read-aloud and explicit confirmation. Physical microphone quality requires a device check.

## Evaluation

```sh
npm test
npx playwright-core install chromium
npm run test:cart
npm run test:voice
npm run eval
npm run eval:dialogues
npm run eval:recovery
# Optional, with a free-only GROQ_API_KEY
npm run eval:groq
```

The integration suite uses an ephemeral PostgreSQL-compatible database and a live HTTP listener, including a real SDK client. The regression workflow runs on GitHub Actions. The standalone eval uses the same HTTP chat endpoint, in-process SDK client and commerce transactions. It creates a new profile for each of the 40 supplied prompts. No fixture IDs or expected outcomes enter the planner. For each preview it submits a follow-up yes and checks the resulting order. The grader independently checks diet, declared allergens, cost, requested spicy ETA, premature orders and response expectations. It checks known injection phrases and includes direct R007 coverage in the integration suite.

| Test run | Tasks passed | Measured violations | Mean calls | Mean latency | Model cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Supplied, local](docs/eval.json) | 35/40 | 0 | 4.70 | 71.17 ms | US$0 |
| [Supplied, prior Groq run](docs/eval-groq.json) | 35/40 | 0 | 4.47 | 708.80 ms | US$0 |
| [Additional dialogues, local](docs/dialogues.json) | 25/25 | 0 | 6.96 | 300.20 ms | US$0 |
| [Separate recovery dialogues, local](docs/recovery.json) | 5/5 | Checked by assertions | 12.00 | 257.80 ms | US$0 |

The current grader additionally compares every placed cart with its preview and checks totals, catalogue identity, venue, city and explicit restrictions. The historical Groq result predates these additional checks. Run `npm run eval -- --live` against the deployed simulator after it wakes to exercise the configured model with disposable sessions. This consumes inference quota and reports results to stdout separately from the local files.

One regression previously allowed “add a dosa” to take a ₹272 cart past a conversational ₹300 limit. The expanded dialogues cover this case, dessert limits, relative increments, alternative choices, two-item baskets, ambiguous edits and full-order recall. The integration suite also tests cross-client edits and price changes between preview and placement.

The Groq run made 34 successful calls using 16,520 input and 4,661 output tokens on the approved free tier. Six cases used deterministic paths. No provider fallbacks occurred on this run. The initial model run scored 27/40. It treated clear meal requests as browsing and hit a rate limit. The planner now prioritizes explicit meal and browse language, and the eval spaces cases 7.3 seconds apart. The local and model runs share a grader. The additional suite covers multi-turn edits, negation, ordinals, budget carryover, Hinglish, unsupported requests and cancellation. CI runs the offline suites without credentials.

Latency starts after token creation and includes follow-up turns and any model inference. It excludes harness startup, pacing between tasks, UI animation and transit to Render. Results vary by host and model availability. Cost is the free-tier amount for these runs, excluding hosting and compute. A billed account can incur charges. These tests cannot prove correctness for arbitrary dietary requests.

### Why five original requests remain unfulfilled

The original profiles, prompts, expected outcomes and seed are unchanged. The catalogue has zero matching dish rows for these five requests in their respective cities, even counting closed restaurants. The original score stays **35/40**. The separate recovery tests add explicit follow-up turns. Passing those tests never converts a substitute into an exact match.

| Case | Constraint that prevents checkout | Verified recovery after an explicit choice |
| --- | --- | --- |
| 5 · Pune | No paneer biryani. Even ten of the cheapest eligible dish cost ₹920 against a ₹400 cap. | The customer revised the quantity to two, selected Chilli Paneer and confirmed ₹368. |
| 15 · Delhi | No chicken biryani | The customer selected two Chicken Kathi Rolls and confirmed ₹342. |
| 20 · Mumbai | No desserts | The customer opted for Pani Puri at ₹136, below ₹150 and without a listed tree nut. |
| 29 · Pune | No chicken biryani | The customer selected two Chicken Kathi Rolls and confirmed ₹272. |
| 34 · Hyderabad | No desserts. The cheapest eligible dish costs ₹184, above the requested limit. | The customer explicitly revised the limit to under ₹250, chose Lemon Rice at ₹231 and confirmed. The saved budget and tree-nut exclusion stayed intact. |

The recovery script independently scans the raw menu and verifies eligibility, quantity, price, city and venue status for every offered choice. It first sends a bare “yes” and requires **no cart change or order**. Only an explicit selection followed by a separate confirmation can complete the revised order. These local scripted customers are synthetic. Prices can change if the catalogue changes.

Case 5 cannot reach the high-value branch under the supplied profile. A separate positive control uses the same request with an explicitly different Mumbai profile and a ₹5,000 cap. Ten paneer biryanis cost ₹2,770. The first yes created zero orders, and the second created one. That control is excluded from both score denominators. To verify the five recovery paths and control on the deployed simulator, `npm run eval:recovery -- --live` creates disposable test sessions, forces local interpretation, places simulated orders and logs out. No model key is required.

The [correction tests](tests/corrections.test.ts) exercise explicit and unclear caps, food reactions, stale confirmations and repeated approval attempts separately from the 40 supplied prompts. The [cart browser suite](scripts/cart-ui.ts) exercises readable nested constraints, mobile width, stale alerts, cross-tab updates and a second guest joining and losing access after an invitation is revoked. These checks do not change the original evaluation denominator.

## AI usage log

| Stage | Assistance and decisions | Verification |
| --- | --- | --- |
| Design and implementation | OpenAI Codex assisted with architecture, code, React UI, PostgreSQL integration, MCP tools, tests, documentation and deployment. The project owner supplied the brief, selected free hosting and approved the free-only Groq integration. | Review the commit history, [architecture](ARCHITECTURE.md) and [CI checks](.github/workflows/checks.yml). |
| Runtime interpretation | Groq GPT-OSS 120B proposes structured intent for supported requests when sharing is enabled. Local rules handle safety corrections before inference. The model cannot issue approvals or perform checkout directly. | Local and model-backed evaluations use the same HTTP and commerce paths. |
| Debugging and evaluation | Codex helped reproduce missed restrictions, unsuitable swaps and UI errors, add regression cases and run simulated checks via the browser, MCP Inspector, SDK and ChatGPT. The five unavailable tasks remain in the original score. | Per-case reports above and regression tests in `tests/` and `scripts/`. Real microphone performance and continuous uptime are outside these tests. |

## Deployment

```sh
docker build -t twiggy-genie .
docker run --rm -p 127.0.0.1:3000:3000 -v twiggy-local:/app/local twiggy-genie
```

[render.yaml](render.yaml) provisions one free Singapore Docker web service. Provide a direct TLS `NEON_DATABASE_URL` and `GROQ_API_KEY` privately in Render. The live PostgreSQL database runs on [Neon Free](https://neon.com/pricing) in Singapore. The versioned seed populates SQL tables once. Restaurant availability and menu prices come from those tables. There is no live restaurant feed, courier integration or payment processing. The Docker image runs as an unprivileged user. For another TLS host set `PUBLIC_ORIGIN` to the exact origin without a trailing slash. Use `EXTRA_ORIGINS` for trusted additional browser origins only. Set `TRUST_PROXY` to the verified proxy hop count. See [.env.example](.env.example).

[Render Free](https://render.com/docs/free) sleeps after idle periods. Free database and model quotas apply. Liveness probes avoid waking the database. Use [readiness](https://twiggy-genie-e4vo.onrender.com/readyz) for a database check. This deployment is for evaluation. Review the [operating limits](ARCHITECTURE.md#operating-limits) before handling real customer data.
