import { dishes, restaurants, type Dish, type Restaurant, Rule } from "./catalog.ts"
import type { Query } from "./db.ts"

const ddl = [
  "CREATE TABLE IF NOT EXISTS catalogue_versions (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS restaurants(id text PRIMARY KEY,name text NOT NULL,city text NOT NULL,cuisine text NOT NULL,lat double precision NOT NULL,lng double precision NOT NULL,rating double precision NOT NULL CHECK(rating BETWEEN 0 AND 5),is_open boolean NOT NULL,open_hours text NOT NULL,price_band integer NOT NULL)",
  "CREATE TABLE IF NOT EXISTS dishes(id text PRIMARY KEY,restaurant_id text NOT NULL REFERENCES restaurants(id),name text NOT NULL,price integer NOT NULL CHECK(price>0),spice_level integer NOT NULL CHECK(spice_level BETWEEN 0 AND 5),rating double precision NOT NULL CHECK(rating BETWEEN 0 AND 5),veg_type text NOT NULL CHECK(veg_type IN ('veg','egg','nonveg')),jain_friendly boolean NOT NULL,allergens text[] NOT NULL,prep_minutes integer NOT NULL CHECK(prep_minutes>=0))",
  "CREATE INDEX IF NOT EXISTS venue_menu ON dishes(restaurant_id)",
  "CREATE INDEX IF NOT EXISTS service_area ON restaurants(city,is_open)",
]
// Run once under the schema transaction's advisory lock. Never reset live prices or availability.
export async function seed(q: Query) {
  for (const sql of ddl) await q(sql)
  if ((await q("SELECT version FROM catalogue_versions WHERE version=1")).length) return
  await q(
    "INSERT INTO restaurants SELECT * FROM jsonb_populate_recordset(NULL::restaurants,$1::jsonb)",
    [JSON.stringify(restaurants)],
  )
  await q("INSERT INTO dishes SELECT * FROM jsonb_populate_recordset(NULL::dishes,$1::jsonb)", [
    JSON.stringify(dishes),
  ])
  const [counts] = await q<{ venues: number; items: number }>(
    "SELECT (SELECT count(*)::integer FROM restaurants) venues, (SELECT count(*)::integer FROM dishes) items",
  )
  if (counts.venues !== 120 || counts.items !== 3000) throw Error("Seed validation failed")
  await q("INSERT INTO catalogue_versions(version) VALUES(1)")
}
export type Venue = Restaurant & { menu: Dish[] }
export async function inventory(q: Query, city: string, restaurantId?: string) {
  return q<Venue>(
    "SELECT r.*, json_agg(d ORDER BY d.id) AS menu FROM restaurants r JOIN dishes d ON d.restaurant_id=r.id WHERE r.city=$1 AND ($2::text IS NULL OR r.id=$2) GROUP BY r.id ORDER BY r.id",
    [city, restaurantId ?? null],
  )
}
export async function cartInventory(q: Query, city: string, ids: string[]) {
  if (!ids.length) return new Map<string, { dish: Dish; venue: Restaurant }>()
  // Keep prices and open flags stable through transaction commit, even during menu updates.
  const rows = await q<{ dish: Dish; venue: Restaurant }>(
    "SELECT row_to_json(d) AS dish,row_to_json(r) AS venue FROM dishes d JOIN restaurants r ON d.restaurant_id=r.id WHERE d.id=ANY($1::text[]) AND r.city=$2 FOR SHARE OF r,d",
    [ids, city],
  )
  if (rows.length !== new Set(ids).size) throw new Rule("Dish unavailable in " + city, 404)
  return new Map(rows.map((row) => [row.dish.id, row]))
}
