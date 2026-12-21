import { database, type DB, type Query } from "./db.ts"
import { Rule } from "./catalog.ts"

// A small, one-way cutover. Deploy "prepare" to all writers before "migrate".
async function phase(q: Query, lock: "SHARE" | "UPDATE" = "SHARE") {
  const [row] = await q<{ phase: string }>(
    "SELECT phase FROM deployment_route WHERE id=1 FOR " + lock,
  )
  return row.phase
}
const records = [
  "accounts",
  "oauth_clients",
  "oauth_requests",
  "oauth_codes",
  "oauth_grants",
  "sessions",
  "oauth_refresh",
  "orders",
]
async function rows(q: Query, table: string) {
  return (await q<{ value: string }>("SELECT to_jsonb(t)::text AS value FROM " + table + " t"))
    .map((r) => r.value)
    .sort()
}
async function verify(q: Query, table: string, expected: string[]) {
  const actual = await rows(q, table)
  if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i]))
    throw Error("Data verification failed for " + table)
}
export function prepared(source: DB, target: DB): DB {
  return {
    run: (work) =>
      source.run(async (q) => {
        if ((await phase(q)) === "local") return work(q)
        return target.run(async (dest) => {
          if ((await phase(dest)) !== "primary")
            throw new Rule("Storage upgrade in progress. Please retry shortly.", 503)
          return work(dest)
        })
      }),
    close: async () => {
      await Promise.all([source.close(), target.close()])
    },
  }
}
export async function cutover(source: DB, target: DB) {
  if ((await target.run((q) => phase(q))) === "primary") return
  // Commit a write fence first. On ambiguous network failure a retry can never create two active writers.
  await source.run(async (q) => {
    if ((await phase(q, "UPDATE")) === "primary") throw Error("Cannot migrate this primary")
    await target.run(async (dest) => {
      if ((await phase(dest)) !== "local") throw Error("Unexpected destination")
      for (const table of records)
        if ((await dest("SELECT 1 FROM " + table + " LIMIT 1")).length)
          throw Error("Refusing to merge nonempty destination")
    })
    await q("UPDATE deployment_route SET phase='frozen' WHERE id=1")
  })
  await source.run(async (q) => {
    if ((await phase(q, "UPDATE")) !== "frozen") throw Error("Source not fenced")
    await target.run(async (dest) => {
      if ((await phase(dest, "UPDATE")) === "primary") return
      await q("SET LOCAL TIME ZONE 'UTC'")
      await dest("SET LOCAL TIME ZONE 'UTC'")
      for (const table of ["restaurants", "dishes", ...records]) {
        const data = await rows(q, table)
        // The two immutable v1 seeds must already match. Never overwrite operator edits.
        if (records.includes(table)) {
          for (let i = 0; i < data.length; i += 250) {
            await dest(
              "INSERT INTO " +
                table +
                " SELECT * FROM jsonb_populate_recordset(NULL::" +
                table +
                ",$1::jsonb)",
              ["[" + data.slice(i, i + 250).join(",") + "]"],
            )
          }
        }
        await verify(dest, table, data)
      }
      await dest("UPDATE deployment_route SET phase='primary' WHERE id=1")
    })
  })
}
export async function openStore() {
  const { NEON_DATABASE_URL, DB_PHASE, DATABASE_URL } = process.env
  if (!NEON_DATABASE_URL) {
    if (DB_PHASE || (!DATABASE_URL && process.env.RENDER))
      throw Error("Database configuration missing")
    const db = await database()
    if ((await db.run((q) => phase(q))) === "frozen") throw Error("This database has been retired")
    return db
  }
  const url = new URL(NEON_DATABASE_URL)
  url.searchParams.set("sslmode", "verify-full")
  const target = await database(url.href)
  const state = await target.run((q) => phase(q))
  if (state === "frozen") throw Error("The configured target has been retired")
  if (state === "primary" || !DB_PHASE) return target
  if (!DATABASE_URL || !["prepare", "migrate"].includes(DB_PHASE))
    throw Error("Incomplete database cutover configuration")
  const source = await database(DATABASE_URL)
  if (DB_PHASE === "prepare") return prepared(source, target)
  await cutover(source, target)
  await source.close()
  return target
}
