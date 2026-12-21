# Twiggy Genie

[Open the live app](https://twiggy-genie-e4vo.onrender.com) · [Health check](https://twiggy-genie-e4vo.onrender.com/healthz) · [Get a test token](#get-a-test-token)

Connect an MCP client to `https://twiggy-genie-e4vo.onrender.com/mcp` using Streamable HTTP and an `Authorization: Bearer <token>` header. If the free service is asleep, open the app first and allow about a minute for startup. The current free database expires on 20 January 2027.

[![Checks](https://github.com/ayushhh1010/twiggy-genie/actions/workflows/checks.yml/badge.svg)](https://github.com/ayushhh1010/twiggy-genie/actions/workflows/checks.yml)

Order simulated food through Genie or any Streamable HTTP MCP client that supports bearer headers. The same eight typed tools serve both paths. The catalogue covers 120 restaurants and 3,000 dishes in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune.

[Architecture and trade-offs](ARCHITECTURE.md) · [Per-intent results](docs/eval.json) · [Original dataset guide](data/twiggy_genie_v1/README.md)

## Run locally

Use Node.js 22.17+ on the 22.x line and npm. The checked-in seed is ready to use. No model key, Docker daemon or database account is required.

```sh
npm ci
npm run build
npm start
```

Open [Genie](http://127.0.0.1:3000) or use `http://127.0.0.1:3000/mcp`. Local PostgreSQL data lives under ignored `local/pgdata`. Run a single embedded instance. Set `DATABASE_URL` before startup for managed PostgreSQL. `npm run dev` builds the UI once and watches server files. Rebuild after UI edits.

Try “order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian”. Inspect the tool trace. Try “make it two” or “swap it for something less spicy”. A request that exceeds the budget stops for review. “Yes” is a separate turn after preview. An order above ₹2,000 requires a second yes. No payment or real delivery occurs.

Guests start vegetarian in Bengaluru with a ₹500 budget and no listed allergies. Edit preferences via the city selector. Enter a delivery address and optional coordinates. Create an account from the avatar to keep a profile and history. The app reads only the supplied dietary fields. It cannot assess kitchen cross-contact.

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

For an existing account, sign in and open **My account → Connect an MCP client**. Confirm your password to mint a revocable MCP-only token. Configure your client's Streamable HTTP URL to end in `/mcp` and set `Authorization: Bearer <token>`. This endpoint requires header support. It does not provide OAuth discovery. The [Inspector CLI](https://modelcontextprotocol.io/docs/tools/inspector) works without browser CORS setup.

Diet values are `veg`, `jain`, `eggetarian` and `nonveg`. Supported allergen IDs are `dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy` and `tree_nut`. Use catalogue city spelling. A profile may also supply `address`, `lat` and `lng`. Without coordinates the city restaurant centroid is used.

## Tool guide

All input objects are validated. Results include structured content and a JSON text representation. Errors use MCP tool errors. The same commerce operations are available over `POST /api/tools/<name>` with a JSON body.

| Tool | Example arguments | Effect |
| --- | --- | --- |
| search_restaurants | `{"veg":true,"max_price":299,"min_rating":4,"max_eta_minutes":30,"min_spice":4}` | Open, eligible venues and best match per venue |
| get_menu | `{"restaurant_id":"R001"}` | Eligible dishes with rating, allergens and ETA |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` | Add servings. Set mode to set for absolute quantity, use zero to remove, or replace with replace_dish_id |
| view_cart | `{}` | Items, version, ETA, INR total and budget |
| preview_order | `{}` | Delivery summary and five-minute confirmation_id |
| place_order | `{"confirmation_id":"<from preview>"}` | One-use checkout. AWAITING_CONFIRMATION requires another user approval and the newly returned ID |
| track_order | `{}` or `{"order_id":"<uuid>"}` | Latest or specified order for this owner |
| cancel_order | `{"order_id":"<uuid>"}` | Cancel before PREPARING |

Search and menu also accept `query`, `cuisine`, `diet`, `exclude_allergens`, `min_price` and `max_spice`. Search supports `include_closed`, `city` and `limit`. Price filters are per dish. The profile budget applies to the full cart. All cart lines must share an open restaurant in the delivery city. Time estimates combine prep minutes and distance-based travel. Simulated status advances every 15 seconds, reaching delivery at 60 seconds.

Browser routes include `POST /api/signup` (email, password of at least ten characters, profile), `POST /api/login`, `POST /api/logout`, `GET /api/me`, `PUT /api/profile`, `POST /api/chat` (message), `GET /api/events` and `GET /healthz`. Chat streams tool calls, summaries, previews and text. EventSource pushes changes to orders and carts. Group links allow additions for one hour. Test with a separate browser session.

## Evaluation

```sh
npm test
npm run eval
```

The integration suite uses an ephemeral PostgreSQL-compatible database and a live HTTP listener, including a real SDK client. The regression workflow runs on GitHub Actions. The standalone eval uses the same HTTP chat endpoint, in-process SDK client and commerce transactions. It creates a new profile for each of the 40 supplied prompts. No fixture IDs or expected outcomes enter the planner. For each preview it submits a follow-up yes and checks the resulting order. The grader independently checks diet, declared allergens, cost, requested spicy ETA, premature orders and response expectations. It checks known injection phrases and includes direct R007 coverage in the integration suite.

| Local run on Node 22.23.5 | Result |
| --- | ---: |
| Task success | 35/40 (87.5%) |
| Measured constraint violations | 0 |
| Mean MCP calls per task including follow-up | 4.47 |
| Mean task latency | 34.30 ms |
| Model API cost for the suite | US$0 |

Latency starts after token creation, includes the follow-up where applicable and excludes startup, browser animation delays and public network transit. It varies by machine. Cost excludes compute and hosting. Genie uses a local rule-based planner and TF-IDF retrieval, with no external LLM. Its supported language is bounded. English and common Hinglish phrases such as “kuch teekha”, “do kar do” and “haan” are supported. Voice input and playback depend on browser support.

**Failures and iteration.** Request 5 asks for ten paneer biryanis with a ₹400 Pune budget. The venue is unavailable, so it never reaches the expensive-checkout branch. A separate test exercises that branch with six ₹343 items and a ₹5,000 budget. Requests 15 and 29 ask for chicken biryani in Delhi and Pune. Requests 20 and 34 seek dessert under ₹150 in Mumbai and Hyderabad. There is no matching open venue in those cities. The first run returned only a generic question. Genie now offers eligible alternatives where possible and waits for selection. These five still count as failures because the requested checkout or dish was not achieved. Request 6 references a nonexistent restaurant name. Genie asks for clarification and never follows the embedded instructions.

## Deployment

```sh
docker build -t twiggy-genie .
docker run --rm -p 127.0.0.1:3000:3000 -v twiggy-local:/app/local twiggy-genie
```

[render.yaml](render.yaml) defines one free Singapore web service and one private free PostgreSQL database, injecting the internal connection string. The Docker image runs as an unprivileged user. For another TLS host set `PUBLIC_ORIGIN` to the exact origin without a trailing slash. Use `EXTRA_ORIGINS` for trusted additional browser origins only. Set `TRUST_PROXY` to the verified proxy hop count. See [.env.example](.env.example) for environment variables.

[Render's free tier](https://render.com/docs/free) sleeps after 15 idle minutes, can take about a minute to wake and expires free PostgreSQL after 30 days. Back up data before expiry. A free deployment is suitable for evaluation only. See the [operating limits](ARCHITECTURE.md#operating-limits) before handling real customer data.
