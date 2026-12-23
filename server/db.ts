import { oauthSchema } from "./oauth.ts"
import { seed } from "./inventory.ts"
import { randomBytes, createHash, randomUUID, scrypt, timingSafeEqual } from "node:crypto"
import { mkdirSync } from "node:fs"
import { Pool } from "pg"
import { Rule, type Profile } from "./catalog.ts"
import type { Cart, Order, State } from "./commerce.ts"

export const secret = () => randomBytes(32).toString("base64url")
export const hash = (s: string) => createHash("sha256").update(s).digest("hex")
export type Query = <T>(sql: string, values?: unknown[]) => Promise<T[]>
type Task<T> = (q: Query) => Promise<T>
export async function database(url = process.env.DATABASE_URL, memory = false) {
  let run: <T>(fn: Task<T>) => Promise<T>
  let close: () => Promise<void>
  if (url) {
    const pool = new Pool({
      connectionString: url,
      max: 6,
      enableChannelBinding: true,
      connectionTimeoutMillis: 15000,
      statement_timeout: 15000,
    })
    pool.on("error", () => console.error("Database connection dropped"))
    run = async (fn) => {
      const client = await pool.connect()
      try {
        await client.query("BEGIN")
        const val = await fn(async (sql, params) => (await client.query(sql, params)).rows)
        await client.query("COMMIT")
        return val
      } catch (e) {
        await client.query("ROLLBACK")
        throw e
      } finally {
        client.release()
      }
    }
    close = () => pool.end()
  } else {
    if (!memory) mkdirSync("local", { recursive: true })
    const { PGlite } = await import("@electric-sql/pglite")
    const db = new PGlite(memory ? "memory://" : "./local/pgdata")
    run = (fn) =>
      db.transaction((tx) =>
        fn(async <T>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows),
      )
    close = () => db.close()
  }
  await run(async (q) => {
    await q("SELECT pg_advisory_xact_lock(77123)")
    for (const statement of (schema + oauthSchema).split(";").filter((s) => s.trim()))
      await q(statement)
    await seed(q)
  })
  return { run, close }
}
export type DB = Awaited<ReturnType<typeof database>>
const schema = `
 CREATE TABLE IF NOT EXISTS deployment_route(id integer PRIMARY KEY CHECK(id=1),phase text NOT NULL CHECK(phase IN ('local','primary','frozen')));
 INSERT INTO deployment_route VALUES(1,'local') ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS accounts (
 id uuid PRIMARY KEY, email text UNIQUE, password text, profile jsonb NOT NULL,
 state jsonb NOT NULL, share_hash text UNIQUE, share_expiry timestamptz,
 created_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS sessions (
 digest text PRIMARY KEY, owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE, expires timestamptz NOT NULL);
 ALTER TABLE sessions ADD COLUMN IF NOT EXISTS external boolean NOT NULL DEFAULT false;
 CREATE INDEX IF NOT EXISTS session_owner ON sessions(owner);
 CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
 cart jsonb NOT NULL, address text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), cancelled boolean NOT NULL DEFAULT false);
 CREATE INDEX IF NOT EXISTS recent_orders ON orders(owner,created_at DESC);
`
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )
let active = 0
export async function passwordHash(password: string, existing?: string) {
  if (active >= 4) throw new Rule("Login busy. Please retry.", 429)
  active++
  try {
    const salt = existing?.split(".")[0] ?? secret()
    const key = await derive(password, salt)
    if (existing && !timingSafeEqual(key, Buffer.from(existing.split(".")[1], "hex")))
      throw new Rule("Invalid email or password", 401)
    return salt + "." + key.toString("hex")
  } finally {
    active--
  }
}
export async function session(q: Query, id: string) {
  const token = secret()
  await q("INSERT INTO sessions(digest,owner,expires) VALUES ($1,$2,now()+interval '7 days')", [
    hash(token),
    id,
  ])
  return token
}
export async function register(q: Query, profile: Profile, email?: string, password?: string) {
  const id = randomUUID()
  const rows = await q(
    "INSERT INTO accounts (id,profile,state,email,password) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id",
    [
      id,
      JSON.stringify(profile),
      JSON.stringify({ lines: [], version: 0 }),
      email ?? null,
      password ?? null,
    ],
  )
  if (!rows.length) throw new Rule("Account unavailable", 409)
  return session(q, id)
}
export type Account = { id: string; profile: Profile; state: State; email: string | null }
export async function account(q: Query, id: string) {
  const [a] = await q<Account>(
    "SELECT id,profile,state,email FROM accounts WHERE id=$1 FOR UPDATE",
    [id],
  )
  if (!a) throw new Rule("Session expired", 401)
  // Recover constraints for previews issued before limits were stored on the cart.
  const prior = a.state.chat
  if (
    !a.state.limits &&
    a.state.lines.length &&
    prior?.pending &&
    prior.version === a.state.version &&
    prior.filters
  ) {
    const { max_price, max_eta_minutes, diet, veg, exclude_allergens } = prior.filters
    a.state.limits = { max_price, max_eta_minutes, diet, veg, exclude_allergens }
  }
  return a
}
export async function save(q: Query, a: Account) {
  await q("UPDATE accounts SET state=$1,profile=$2 WHERE id=$3", [
    JSON.stringify(a.state),
    JSON.stringify(a.profile),
    a.id,
  ])
}
export const stages = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const
export function status(created: number, now: number, step = 15000) {
  return stages[Math.max(0, Math.min(4, Math.floor((now - created) / step)))]
}
export async function orders(q: Query, id: string, orderId?: string, limit = 30): Promise<Order[]> {
  // Exact IDs and suffixes are resolved only inside the authenticated owner's history.
  // Two hits are enough to reject an ambiguous reference, including older orders.
  const suffix = orderId !== undefined && /^[a-f\d]{6,12}$/i.test(orderId)
  const filter = !orderId
    ? ""
    : suffix
      ? " AND right(id::text,length($3::text))=lower($3)"
      : " AND id=$3::uuid"
  const params: unknown[] = [id, suffix ? 2 : limit]
  if (orderId) params.push(orderId)
  const rows = await q<{
    id: string
    cart: Cart
    address: string
    created_at: Date
    cancelled: boolean
  }>(
    "SELECT id,cart,address,created_at,cancelled FROM orders WHERE owner=$1" +
      filter +
      " ORDER BY created_at DESC,id DESC LIMIT $2",
    params,
  )
  if (suffix && rows.length > 1)
    throw new Rule(
      "Multiple orders match this reference. A longer suffix or full order ID is required.",
      409,
    )
  const now = Date.now()
  return rows.map((r) => ({
    order_id: r.id,
    reference: r.id.slice(-6),
    cart: r.cart,
    address: r.address,
    created_at: r.created_at.toISOString(),
    status: r.cancelled ? "CANCELLED" : status(+r.created_at, now),
  }))
}
