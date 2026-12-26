# Twiggy Genie

The service simulates commerce. It accepts no payments and sends no requests to restaurants. One Node process serves the React bundle, authenticated REST commands, Genie SSE and Streamable HTTP MCP. Both deployments use PostgreSQL semantics. Local mode embeds PGlite for a single process. Production uses a connection pool.

```mermaid
flowchart LR
    Web[React] -->|cookie + POST| Genie[Genie planner]
    Genie -->|SDK Client, in-memory transport| Tools[MCP tool registry]
    External[External MCP clients] -->|bearer + Streamable HTTP| Tools
    Web -->|cart edits| API[HTTP handlers]
    Tools --> Commands[Commerce commands]
    API --> Commands
    Genie -.->|structured intent only| Groq[GPT-OSS 120B]
    External -->|OAuth with PKCE| Consent[Consent and token service]
    Consent --> DB
    Commands --> DB[(PostgreSQL)]
    DB --> Status[Order status projection]
    Status -->|SSE| Web
```

## Request and identity boundaries

* The server derives the owner exclusively from a random session token. A guest, an eval user and a registered account all have independent UUIDs. A signup creates a fresh cart. Web cookies are HttpOnly and SameSite=Lax with Secure on Render or a configured HTTPS origin. The remote MCP route accepts only bearer tokens. Account-issued external tokens cannot use HTTP account endpoints.
* Passwords use Node scrypt with a random 32-byte salt, N=32768, r=8, p=3 and timing-safe comparison. A per-process concurrency bound and per-IP throttles limit memory load. Only token digests are persisted for authentication. Sessions last seven days. The hourly cleanup removes expired sessions and abandoned anonymous accounts older than eight days.
* Origin checks run before authenticated routes. A browser origin must be configured. Non-browser clients may omit Origin. Use a trusted reverse proxy, TLS and the correct proxy-hop count. Do not give external MCP credentials to an untrusted agent.
* Accounts hold profile and versioned cart state in JSONB. Locking a single account row serializes cart commands, preview issuance, placement and cancellation. Session and order rows have owner foreign keys. Order snapshots preserve quantities, prices and address independent of later profile changes. The service records only short-lived conversation state, not a full chat transcript.
* Group invitations are 256-bit capabilities, stored as digests and sent in URL fragments. The join page posts the key in JSON. The host lock protects additions. Only one active invitation per host is valid, for up to an hour. Revocation, clearing or placement closes it. Participants can see eligible menu items and add one serving, subject to both profiles. They cannot read the host’s address or place the order through this endpoint.

## Remote authorization

The same origin serves protected-resource discovery for /mcp and the authorization server. The SDK implements registration and authorization-code validation with S256 PKCE. The provider permits HTTPS or loopback callbacks and binds consent to an HttpOnly nonce, exact origin, registered redirect and fresh password check. The consent screen shows the requested callback because dynamic registration alone establishes no client trust. Only approve expected destinations.

The single `twiggy` scope grants the eight MCP tools. Codes last 90 seconds. Access tokens last up to an hour and cannot use account endpoints. Rotation replaces access and refresh tokens within a 30-day grant. Reusing a spent refresh token revokes the grant. Clients can revoke a token, and the user can disconnect all assistants in My account. Database rows contain digests for session tokens, refresh tokens, codes and confidential client secrets.

## Why checkout lives in code

Genie checks allergy disclosures before inference, including phrases such as “I can’t eat milk products”. It checks every entry in an explicit allergy list. If an entry cannot be mapped to menu metadata, the server blocks the cart even if another entry is recognized. With an empty cart, New chat starts a different request. With items present, the hold survives New chat until the user clears the cart. These rules cover the supported vocabulary and declared allergens. They cannot establish kitchen cross-contact safety.

Before planning a non-affirmative turn, Genie revokes either stage of pending approval and saves tighter limits against an existing cart. This transaction survives a failed edit or model call. External assistants can relay a decline or new limits through `add_to_cart` in `restrict` mode. Cart-specific corrections leave the saved profile unchanged.

If the current lines conflict with new limits, `blocked_reason` explains why preview, placement and group additions are paused. The user can reduce quantities, remove lines or select a compliant replacement. An unverifiable dietary requirement blocks checkout until the cart is cleared. Saying yes to a cheaper alternative starts a search. Choosing a replacement requires a selection, a new preview and separate confirmation.

Cart limits are stored alongside the versioned lines in PostgreSQL, independently of conversation state. Each successful edit can lower the price and ETA ceilings or tighten dietary restrictions. Explicit exclusions accumulate until the cart empties. Group additions, UI edits and external tools all use the same write transaction. Preview and placement independently validate the entire cart against current menu data and saved limits. Older pending previews with recoverable chat filters inherit them when loaded and may require a fresh preview.

An assistant can hallucinate an ID, retry a timed-out request, or receive misleading instructions. The database is the authority over whether a cart is eligible for checkout.

1. Every mutation must pass the same server-side city, open, diet, allergen, single-restaurant, quantity and budget checks. A rejected edit rolls back. A successful edit increments the version and clears outstanding approval.
2. Preview reconstructs the cart from source IDs and prices, issues a random single-use ID, stores its digest, a snapshot hash, an expiry five minutes away and the approval stage. Only the latest preview is usable. Genie retains its pending ID server-side in the user's private conversation state so the browser never has to submit it. Pending IDs are excluded from the trace.
3. Placement rechecks the owner, current eligibility, hash, token and deadline under the same row lock. A total strictly above ₹2,000 rotates the ID on the first attempt and returns AWAITING_CONFIRMATION without creating an order. The second attempt requires the new ID.
4. Insertion, cart clearing, approval invalidation and invitation revocation commit together. A concurrent loser cannot reuse the ID. After an ambiguous network failure, track the latest order before retrying.

Genie accepts a short list of standalone approvals such as “yes” and “haan”. Other input disarms the chat approval. No restaurant text can produce an approval. A remote client is responsible for actually showing the preview and asking its user. Possession of a valid ID proves a preview happened, not that a human read it. Stronger proof would require independent user authorization.

## Deciding when to ask

The local planner extracts dish names, city-scoped restaurants, quantity, price, spice, time and diet from the message. It uses word and character-trigram TF-IDF nearest-neighbour retrieval for colloquial food requests. Its index contains only dish names, cuisines and curated phrases. Retrieved hints can suggest options, never confirm orders. This path works independently of Groq.

With Groq enabled, Genie sends the current request and cart item names and quantities to GPT-OSS 120B for structured interpretation. It excludes saved profile fields, credentials, history and restaurant descriptions from the payload. Free text can still contain personal information. The browser offers a local mode, and obvious credential, email and long number patterns bypass inference. Local mode is also available via `localOnly: true` on chat. The model returns validated slots, never executable calls or confirmation IDs. Explicit exclusions are unioned, numeric caps take the stricter value and the commerce transaction verifies profile and cart limits again. Requests time out after 6.5 seconds. A capacity bound, provider backoff and local fallback protect the free quota. Trace metadata reports the path, token usage when available and elapsed time.

* A definite, feasible food request can edit the cart and trigger a preview. “Make it two” uses the existing line. A swap replaces a line atomically, with a strictly lower spice threshold for “less spicy”.
* A vague request, ambiguous line, uncertain match or unsupported constraint calls for one question. A user can select an offered option by ordinal. Alternatives are opt-in. The planner will not silently cross a city boundary.
* “One more” increments the uniquely identified line. “Dosa or idli” asks for a choice. For “dosa and idli”, Genie checks eligible menus for a complete combination at one venue. A single versioned add commits the entire basket or rolls it back. If there is no match, Genie asks which dish to try first.
* “My usual” restores all lines and quantities of the latest non-cancelled order into an empty cart, subject to current availability, prices, restrictions and fresh approval. Suggestions use the time in India. Voice recognition fills the composer for manual review. Speech services depend on the browser and may process audio remotely.
* The official SDK connects Genie to the same registry via a linked transport. External clients use stateless Streamable HTTP. Each call has server-side input and output validation. The UI receives call names, redacted arguments, duration, result summaries, options, previews and text deltas.

## Unavailable dishes and budget corrections

An explicit spending ceiling is combined with the strictest existing cart limit before model inference. If an existing cart receives an unclear budget revision, the account transaction records `needsBudget`, invalidates outstanding checkout approvals and pauses preview and positive cart edits. A numeric answer in Genie can resolve the hold. A subsequent chat reset, external preview, group addition or bare “yes” cannot resolve it. Removing the final item resets cart-specific restrictions. Profile limits still apply to the next basket.

Reaction statements such as “Dairy makes me sick” feed the same exclusion checks as explicit allergies. When the subject includes an ingredient the catalogue cannot verify, the cart retains its separate dietary hold. Cart-edit errors in the browser are tied to the cart version that produced them, so a newer HTTP or SSE snapshot dismisses stale warnings.

When a constrained search returns no candidates, Genie checks the price floor through the same authenticated catalogue tools. Removing the price filter for this calculation leaves diet, allergens, location, open status, spice, rating and ETA in place. Above-limit dishes from that diagnostic call never become choice buttons. Genie uses the remaining cart budget and requested number of servings to calculate what can be offered.

If a different dish fits, Genie labels it as an alternative and shows the quantity, line total and declared allergens. A plain yes cannot pick an option. If the price floor also rules out substitutes, Genie asks for a revised quantity or price limit. Revising a single constraint preserves the other filters. The saved profile budget remains a hard limit. A specific selection triggers the usual transactional cart checks against current prices. Only a subsequent checkout preview arms confirmation. The versioned conversation state prevents selection from an obsolete cart.

The recovery evaluation checks the raw files separately, including closed venues, and fails if the data changes enough to make an originally unavailable dish possible. It validates each proposed option against the source, the initial refusal to act on a bare yes, the later selection, preview and confirmed order. The original evaluation still scores the original request independently.

## Data and simulator assumptions

PostgreSQL holds one row per restaurant and dish. An advisory lock protects schema setup and the versioned first seed. The checked-in dataset still provides known vocabulary and reference coordinates. Search and menus read the database. Cart and checkout transactions hold shared locks on live item and restaurant rows and recalculate price and eligibility. The trusted schema excludes restaurant descriptions entirely. The dataset includes 430 zero-spice items despite documenting a minimum of one. Preserve 0–5. Treat is_open as authoritative and open_hours as display metadata. Veg permits only veg rows. Jain also requires jain_friendly. Eggetarian accepts veg and egg. Nonveg permits all three. Declared allergens are always excluded. The dataset cannot establish kitchen cross-contact safety.

Travel is the ceiling of great-circle kilometres divided by 25 km/h, converted to minutes. Provide paired latitude and longitude in Preferences for a specific location. Free-text addresses are delivery labels. With no coordinates the reference point is the mean of the city's 20 restaurant coordinates. Restaurant ETA is the fastest eligible dish. A cart uses the slowest dish at its one venue. Prices are whole rupees with no invented fees. Profile budget is a hard cap until changed.

Orders progress on elapsed time since the persisted creation timestamp. The five states start at 0, 15, 30, 45 and 60 seconds. Cancellation is possible only before PREPARING. Reads compute the state, so restarts need no timer recovery. Web SSE polls authoritative state every two seconds per connection, sends changes and reconnects periodically. This accelerated simulation runs independently of displayed delivery ETA.

## One-time transfer to Neon

The live deployment uses a bounded Node pg pool and a direct TLS connection with full verification. A new installation sets only NEON_DATABASE_URL, leaving DB_PHASE unset. The old Render installation also had DATABASE_URL. To migrate, deploy the same version to all writers with DB_PHASE=prepare. Verify the destination seed and a blank account database. Once old writers drain, deploy DB_PHASE=migrate. The old route acquires a write fence before the copy. The destination transaction checks all catalogue and account records by canonical JSON, including sessions, orders, grants and carts, before committing the primary marker. A mismatch leaves writes paused for investigation. Fix the cause and retry with the same destination. Never restart a pre-fence build or reopen the retired store for writes. After success the primary marker bypasses the legacy connection on subsequent starts. DB_PHASE=primary requires this marker. The former database remains a frozen snapshot until expiry.

## Operating limits

Use the free deployment for evaluation. For sustained traffic, move the connection limiter and per-user chat mutex to shared infrastructure, switch polling to a change feed, add durable backups, versioned migrations, account recovery and abuse monitoring. Cart and checkout integrity already use database transactions. The guest and eval endpoints intentionally create disposable accounts and should be restricted or removed outside evaluation. No uptime, real food safety, traffic routing or payment guarantee is implied.
