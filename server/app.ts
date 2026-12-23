import { installOAuth } from "./oauth.ts"
import express, { type Request, type Response, type NextFunction } from "express"
import helmet from "helmet"
import { rateLimit } from "express-rate-limit"
import { z } from "zod"
import { setTimeout as pause } from "node:timers/promises"
import {
  type DB,
  hash,
  passwordHash,
  session,
  register,
  account,
  orders,
  save,
  secret,
} from "./db.ts"
import { Rule, profileSchema, menu } from "./catalog.ts"
import { specs, cart, invoke, invalidate, change, combineLimits, type Tool } from "./commerce.ts"
import { remote } from "./mcp.ts"
import { turn } from "./agent.ts"

const credentials = z.object({
  email: z.email().max(254).toLowerCase(),
  password: z.string().min(10).max(200),
})
function stream(res: Response) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  })
  res.flushHeaders()
  return (event: string, value: unknown) => {
    if (!res.destroyed) res.write("event: " + event + "\ndata: " + JSON.stringify(value) + "\n\n")
  }
}
function origins() {
  const explicit = [process.env.PUBLIC_ORIGIN, process.env.RENDER_EXTERNAL_URL].filter(Boolean)
  const port = process.env.PORT ?? 3000
  const local = ["http://localhost:" + port, "http://127.0.0.1:" + port]
  return [
    ...(explicit.length ? explicit : local),
    ...(process.env.EXTRA_ORIGINS ?? "").split(",").filter(Boolean),
  ]
}
const limit = (max: number) =>
  rateLimit({ windowMs: 60000, limit: max, standardHeaders: "draft-8", legacyHeaders: false })
const cookie = (req: Request) =>
  req.headers.cookie?.match(/(?:^|; *)twiggy=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1]
const bearer = (req: Request) =>
  req.get("authorization")?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/i)?.[1]
function setCookie(res: Response, token: string) {
  res.cookie("twiggy", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: !!process.env.RENDER || process.env.PUBLIC_ORIGIN?.startsWith("https:"),
    maxAge: 7 * 86400000,
  })
}
export function createApp(db: DB) {
  const app = express()
  app.disable("x-powered-by")
  if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY))
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "default-src": ["'self'"],
          "style-src": ["'self'"],
          "upgrade-insecure-requests": null,
        },
      },
    }),
  )
  // Liveness probes must not wake a suspended free database.
  app.get("/healthz", (_, res) => {
    res.json({ ok: true })
  })
  app.get("/readyz", async (_, res) => {
    await db.run((q) => q("SELECT 1"))
    res.json({ ok: true })
  })
  const issuer = origins()[0]!
  installOAuth(app, db, issuer)
  app.use(express.static("dist"))
  app.use((req, res, next) => {
    const origin = req.get("origin")
    if (origin && !origins().includes(origin)) throw new Rule("Origin denied", 403)
    if (origin) {
      res.set("Access-Control-Allow-Origin", origin)
      res.set(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
      )
      res.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
    }
    res.set("Cache-Control", "no-store")
    if (req.method === "OPTIONS") {
      res.sendStatus(204)
      return
    }
    next()
  })
  app.use(express.json({ limit: "32kb" }))
  app.use("/api", limit(360))
  app.post("/api/eval/token", limit(90), async (req, res) => {
    const profile = profileSchema.parse(req.body)
    const token = await db.run((q) => register(q, profile))
    res.json({ token })
  })
  app.post("/api/guest", limit(20), async (_, res) => {
    setCookie(
      res,
      await db.run((q) =>
        register(q, { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 }),
      ),
    )
    res.json({ ok: true })
  })
  app.post(["/api/signup", "/api/login"], limit(10), async (req, res) => {
    const { email, password } = credentials.parse(req.body)
    let token: string
    if (req.path.endsWith("signup")) {
      const profile = profileSchema.parse(req.body.profile)
      const key = await passwordHash(password)
      token = await db.run((q) => register(q, profile, email, key))
    } else {
      const [user] = await db.run((q) =>
        q<{ id: string; password: string }>("SELECT id,password FROM accounts WHERE email=$1", [
          email,
        ]),
      )
      await passwordHash(password, user?.password)
      if (!user) throw new Rule("Invalid email or password", 401)
      token = await db.run((q) => session(q, user.id))
    }
    setCookie(res, token)
    res.json({ ok: true })
  })
  app.use("/mcp", limit(600))
  app.use(["/api", "/mcp"], async (req, res, next) => {
    const token = bearer(req) ?? (req.baseUrl === "/api" ? cookie(req) : undefined)
    const entry =
      token &&
      (
        await db.run((q) =>
          q<{ owner: string; external: boolean }>(
            "SELECT owner,external FROM sessions WHERE digest=$1 AND expires>now() AND (grant_id IS NULL OR EXISTS(SELECT 1 FROM oauth_grants WHERE id=sessions.grant_id AND expires>now()))",
            [hash(token)],
          ),
        )
      )[0]
    if (!entry) {
      res.set(
        "WWW-Authenticate",
        'Bearer realm="Twiggy", resource_metadata="' +
          issuer +
          '/.well-known/oauth-protected-resource/mcp", scope="twiggy"',
      )
      throw new Rule("Sign in required", 401)
    }
    if (entry.external && req.baseUrl !== "/mcp") throw new Rule("MCP-only token", 403)
    res.locals.id = entry.owner
    res.locals.token = token
    next()
  })
  app.post("/mcp", (req, res) => remote(db, res.locals.id, req, res))
  app.all("/mcp", (_, res) => {
    res.set("Allow", "POST")
    res.sendStatus(405)
  })
  app.post("/api/access", limit(5), async (req, res) => {
    const password = credentials.shape.password.parse(req.body?.password)
    const id = res.locals.id
    const [user] = await db.run((q) =>
      q<{ password: string }>("SELECT password FROM accounts WHERE id=$1 AND email IS NOT NULL", [
        id,
      ]),
    )
    if (!user) throw new Rule("Sign in with a registered account first", 403)
    await passwordHash(password, user.password)
    const token = secret()
    await db.run(async (q) => {
      await account(q, id)
      await q("DELETE FROM sessions WHERE owner=$1 AND external AND grant_id IS NULL", [id])
      await q(
        "INSERT INTO sessions(digest,owner,expires,external) VALUES ($1,$2,now()+interval '7 days',true)",
        [hash(token), id],
      )
    })
    res.json({ token })
  })
  app.delete("/api/connections", async (_, res) => {
    await db.run(async (q) => {
      await q("DELETE FROM oauth_codes WHERE owner=$1", [res.locals.id])
      await q("DELETE FROM oauth_grants WHERE owner=$1", [res.locals.id])
    })
    res.json({ ok: true })
  })
  app.delete("/api/access", async (_, res) => {
    await db.run((q) =>
      q("DELETE FROM sessions WHERE owner=$1 AND external AND grant_id IS NULL", [res.locals.id]),
    )
    res.json({ ok: true })
  })
  app.post("/api/logout", async (_, res) => {
    await db.run((q) => q("DELETE FROM sessions WHERE digest=$1", [hash(res.locals.token)]))
    res.clearCookie("twiggy")
    res.json({ ok: true })
  })
  async function snapshot(id: string) {
    return db.run(async (q) => {
      const a = await account(q, id)
      return {
        profile: a.profile,
        email: a.email,
        cart: await cart(q, a),
        orders: await orders(q, id),
      }
    })
  }
  app.get("/api/me", async (_, res) => {
    res.json(await snapshot(res.locals.id))
  })
  app.put("/api/profile", async (req, res) => {
    const profile = profileSchema.parse(req.body)
    await db.run(async (q) => {
      const a = await account(q, res.locals.id)
      a.profile = profile
      if (req.body.clear_cart === true) {
        a.state.lines = []
        await q("UPDATE accounts SET share_hash=NULL,share_expiry=NULL WHERE id=$1", [a.id])
      }
      invalidate(a)
      await cart(q, a)
      await save(q, a)
    })
    res.json(await snapshot(res.locals.id))
  })
  app.post("/api/tools/:name", async (req, res) => {
    const name = req.params.name as Tool
    if (!Object.hasOwn(specs, name)) throw new Rule("Unknown tool", 404)
    res.json(await invoke(db, res.locals.id, name, req.body))
  })
  app.delete("/api/conversation", async (_, res) => {
    await db.run(async (q) => {
      const a = await account(q, res.locals.id)
      invalidate(a)
      await save(q, a)
    })
    res.json({ ok: true })
  })
  app.delete("/api/cart", async (_, res) => {
    await db.run(async (q) => {
      const a = await account(q, res.locals.id)
      a.state.lines = []
      invalidate(a)
      await save(q, a)
      await q("UPDATE accounts SET share_hash=NULL WHERE id=$1", [a.id])
    })
    res.json({ ok: true })
  })
  app.post("/api/share", async (_, res) => {
    const key = secret()
    await db.run(async (q) => {
      const a = await account(q, res.locals.id)
      if (!a.state.lines.length) throw new Rule("Add the first item before inviting friends.")
      await q(
        "UPDATE accounts SET share_hash=$1,share_expiry=now()+interval '1 hour' WHERE id=$2",
        [hash(key), a.id],
      )
    })
    res.json({ key })
  })
  app.delete("/api/share", async (_, res) => {
    await db.run((q) => q("UPDATE accounts SET share_hash=NULL WHERE id=$1", [res.locals.id]))
    res.json({ ok: true })
  })
  app.post("/api/group", async (req, res) => {
    const { key, dish_id } = z
      .object({ key: z.string().length(43), dish_id: z.string().optional() })
      .parse(req.body)
    const result = await db.run(async (q) => {
      const [row] = await q<{ id: string }>(
        "SELECT id FROM accounts WHERE share_hash=$1 AND share_expiry>now() FOR UPDATE",
        [hash(key)],
      )
      if (!row) throw new Rule("This invitation has expired", 404)
      const host = await account(q, row.id)
      const { restaurant_id, total, limits, blocked_reason } = await cart(q, host)
      if (!restaurant_id) throw new Rule("Group closed")
      if (blocked_reason)
        throw new Rule("This group order is paused while the host reviews the cart.")
      const guest = await account(q, res.locals.id)
      const available = await menu(q, host.profile, {
        restaurant_id,
        ...combineLimits(limits, {
          diet: guest.profile.diet,
          exclude_allergens: guest.profile.allergens,
        }),
        max_price: Math.max(
          0,
          Math.min(host.profile.budget, limits?.max_price ?? Infinity) - total,
        ),
      })
      if (dish_id) {
        if (!available.dishes.some((d) => d.id === dish_id)) throw new Rule("Unavailable dish")
        await change(q, host, { dish_id, quantity: 1, mode: "add" })
        await save(q, host)
      }
      return available
    })
    res.json(result)
  })
  app.get("/api/events", async (_, res) => {
    const emit = stream(res)
    let last = ""
    try {
      for (let tick = 0; tick < 180 && !res.destroyed; tick++) {
        if (tick % 10 === 0) {
          const live = await db.run((q) =>
            q("SELECT 1 FROM sessions WHERE digest=$1 AND expires>now()", [hash(res.locals.token)]),
          )
          if (!live.length) break
          res.write(": live\n\n")
        }
        const data = await snapshot(res.locals.id)
        const json = JSON.stringify(data)
        if (json !== last) {
          emit("update", data)
          last = json
        }
        await pause(2000)
      }
    } finally {
      res.end()
    }
  })
  app.post("/api/chat", limit(120), async (req, res) => {
    const text = z.string().trim().min(1).max(1000).parse(req.body?.message)
    const emit = stream(res)
    try {
      const reply = await turn(db, res.locals.id, text, emit, req.body?.localOnly === true)
      for (const part of reply.match(/\S+\s*/g) ?? []) {
        if (res.destroyed) break
        emit("delta", part)
        if (!bearer(req)) await pause(24)
      }
      emit("done", await snapshot(res.locals.id))
    } catch (e) {
      if (!(e instanceof Rule)) console.error("Chat failed", e instanceof Error ? e.name : "error")
      emit(
        "failure",
        e instanceof Rule ? e.message : "Unable to complete request. Check your cart.",
      )
    } finally {
      res.end()
    }
  })
  app.use((err: unknown, _: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err)
    if (err instanceof Rule) res.status(err.status).json({ error: err.message })
    else if (err instanceof z.ZodError)
      res
        .status(400)
        .json({ error: err.issues.map((i) => i.path.join(".") + " " + i.message).join(", ") })
    else if (err instanceof SyntaxError) res.status(400).json({ error: "Invalid JSON" })
    else if ((err as { status?: number }).status === 413)
      res.status(413).json({ error: "Request too large" })
    else {
      console.error("Request failed", err instanceof Error ? err.name : "error")
      res.status(500).json({ error: "Service unavailable" })
    }
  })
  return app
}
