import { inventory } from "./inventory.ts"
import type { Query } from "./db.ts"
import { readFileSync } from "node:fs"
import { z } from "zod"

export class Rule extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}
export const cities = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"])
export const allergens = [
  "peanut",
  "tree_nut",
  "soy",
  "dairy",
  "egg",
  "gluten",
  "shellfish",
] as const
const allergies = z.array(z.enum(allergens))
export const profileSchema = z
  .object({
    city: z.enum(cities),
    diet,
    allergens: allergies.default([]),
    budget: z.int().min(1).max(100000).default(500),
    address: z.string().trim().min(1).max(200).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine((v) => (v.lat == null) === (v.lng == null), "Supply both latitude and longitude")
export type Profile = z.infer<typeof profileSchema>
const rating = z.number().min(0).max(5)
const rid = z.string().regex(/^R\d{3}$/),
  did = z.string().regex(/^D\d{4}$/)
const restaurant = z.object({
  id: rid,
  name: z.string(),
  city: z.enum(cities),
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating,
  is_open: z.boolean(),
  open_hours: z.string(),
  price_band: z.int(),
})
const dish = z.object({
  id: did,
  restaurant_id: rid,
  name: z.string(),
  price: z.int().positive(),
  spice_level: z.int().min(0).max(5),
  rating,
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  allergens: allergies,
  prep_minutes: z.int(),
})
export type Dish = z.infer<typeof dish>
export type Restaurant = z.infer<typeof restaurant>
function read(name: string) {
  return JSON.parse(
    readFileSync(new URL("../data/twiggy_genie_v1/" + name + ".json", import.meta.url), "utf8"),
  )
}
// The schema strips descriptions before any string reaches search, the agent or MCP.
export const restaurants = z.array(restaurant).length(120).parse(read("restaurants"))
export const dishes = z.array(dish).length(3000).parse(read("dishes"))
export const byId = new Map(dishes.map((d) => [d.id, d]))
export const menus = new Map(
  restaurants.map((r) => [r.id, dishes.filter((d) => d.restaurant_id === r.id)]),
)
if (byId.size !== 3000 || menus.size !== 120 || [...menus.values()].some((m) => m.length !== 25))
  throw Error("Invalid catalogue")
const centers = new Map(
  cities.map((city) => {
    const list = restaurants.filter((r) => r.city === city)
    const mean = (k: "lat" | "lng") => list.reduce((a, r) => a + r[k], 0) / list.length
    return [city, { lat: mean("lat"), lng: mean("lng") }]
  }),
)
export function travel(r: Restaurant, p: Profile) {
  const center = centers.get(p.city)!
  const lat = p.lat ?? center.lat,
    lng = p.lng ?? center.lng,
    rad = Math.PI / 180
  const h =
    Math.sin(((lat - r.lat) * rad) / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(r.lat * rad) * Math.sin(((lng - r.lng) * rad) / 2) ** 2
  return Math.ceil((2 * 6371 * Math.asin(Math.sqrt(Math.min(1, h))) * 60) / 25)
}
function allowed(d: Dish, t: Profile["diet"]) {
  return (
    t === "nonveg" ||
    (t === "eggetarian" && d.veg_type === "egg") ||
    (d.veg_type === "veg" && (t !== "jain" || d.jain_friendly))
  )
}
export function conflict(d: Dish, p: Profile) {
  const hit = d.allergens.find((a) => p.allergens.includes(a))
  return hit
    ? "Contains " + hit.replace("_", " ")
    : !allowed(d, p.diet)
      ? "Conflicts with your " + p.diet + " diet"
      : null
}
export const spicyLevel = 4
export const filters = z.object({
  query: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      "Optional name or ID such as dosa or D0001. Omit for broad requests such as something spicy. Use the separate preference filters.",
    ),
  cuisine: z
    .string()
    .max(60)
    .optional()
    .describe("Named cuisine such as South Indian. Omit if unspecified."),
  veg: z.boolean().optional().describe("True for vegetarian dishes only, excluding eggs."),
  diet: diet.optional(),
  exclude_allergens: allergies
    .optional()
    .describe(
      "Exclude dishes declaring ANY of these allergens. Use peanut for peanuts and dairy for milk.",
    ),
  min_rating: rating.optional().describe("Minimum restaurant rating"),
  min_price: z.int().nonnegative().optional(),
  max_price: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Inclusive INR ceiling per dish in search, full total for the cart. Under ₹300 means 299.",
    ),
  max_eta_minutes: z
    .int()
    .nonnegative()
    .optional()
    .describe("Inclusive delivery time in minutes, including preparation and travel."),
  min_spice: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe(
      "Spicy means 4 or higher on Twiggy's 0–5 scale. Use 4 for spicy, 5 for extra spicy. Omit for no preference.",
    ),
  max_spice: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Inclusive spice ceiling on the same scale. Use 2 for mild."),
})
export type Filters = z.infer<typeof filters>

// Some assistants put preferences in the literal query as well as the typed
// fields. Consume only known modifiers. Keep dish names and unknown words
// mandatory, and intersect every modifier with the client's original limits.
export function preferenceFilters<T extends Filters>(input: T): T {
  if (!input.query) return input
  const f = { ...input }
  let q = input.query.toLowerCase()
  const mild = /\b(?:mild|not[- ](?:too )?spicy|non[- ]?spicy|less spicy)\b/g
  const hot = /\b(?:(?:extra|very) )?spicy\b/g
  const veg = /\b(?:vegetarian|veg)\b/g
  q = q
    .replace(mild, () => {
      f.max_spice = Math.min(f.max_spice ?? 5, 2)
      return " "
    })
    .replace(hot, (word) => {
      f.min_spice = Math.max(f.min_spice ?? 0, word.startsWith("extra") ? 5 : spicyLevel)
      return " "
    })
  if (!/\bnon[- ]?veg/.test(q)) {
    q = q.replace(veg, () => {
      f.veg = true
      return " "
    })
  }
  if (q === input.query.toLowerCase()) return input
  f.query =
    q
      .replace(/\b(?:something|food|dishes|dish|meals?|options?|a|an)\b/g, " ")
      .replace(/[,!?]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || undefined
  return f
}
export const searchIn = filters
  .extend({
    city: z.enum(cities).optional(),
    include_closed: z.boolean().optional(),
    limit: z.int().min(1).max(20).optional(),
  })
  .strict()
export const menuIn = filters.extend({ restaurant_id: rid }).strict()
export const timed = dish.extend({ eta_minutes: z.int() })
export const searchOut = z.object({
  restaurants: z.array(
    restaurant.extend({
      eta_minutes: z.int(),
      min_price: z.int(),
      matching_dishes: z.int(),
      best_match: timed.describe(
        "Eligible dish. Use this dish's id, price, spice_level, allergens and eta_minutes, not restaurant-level minimums.",
      ),
    }),
  ),
})
export const menuOut = z.object({ restaurant, dishes: z.array(timed) })
// Dish words such as "dosa" also occur in restaurant brands. In isolation
// they must match the food. A venue phrase or its ID can still select a venue.
const dishWords = new Set(dishes.flatMap((d) => d.name.toLowerCase().split(/\s+/)))
function match(r: Restaurant, p: Profile, f: Filters, items: Dish[]) {
  const travelTime = travel(r, p)
  const query = (f.query ?? "").toLowerCase()
  const words = query.split(/\s+/)
  const venue = [r.name, r.id, r.cuisine].join(" ").toLowerCase()
  const venuePhrase = words.length > 1 && r.name.toLowerCase().includes(query)
  return items
    .filter((d) => {
      const food = [d.name, d.id].join(" ").toLowerCase()
      return (
        words.every(
          (w) => food.includes(w) || ((venuePhrase || !dishWords.has(w)) && venue.includes(w)),
        ) &&
        r.cuisine.toLowerCase().includes((f.cuisine ?? "").toLowerCase()) &&
        r.rating >= (f.min_rating ?? 0) &&
        !conflict(d, p) &&
        (!f.veg || d.veg_type === "veg") &&
        (!f.diet || allowed(d, f.diet)) &&
        !f.exclude_allergens?.some((a) => d.allergens.includes(a)) &&
        d.price >= (f.min_price ?? 0) &&
        d.price <= (f.max_price ?? Infinity) &&
        d.spice_level >= (f.min_spice ?? 0) &&
        d.spice_level <= (f.max_spice ?? 5) &&
        d.prep_minutes + travelTime <= (f.max_eta_minutes ?? Infinity)
      )
    })
    .map((d) => ({ ...d, eta_minutes: travelTime + d.prep_minutes }))
    .sort((a, b) => {
      // For an open-ended heat request surface a spicy match ahead of milder
      // ones even if a client supplied a low floor. Keep all eligible dishes.
      if (f.min_spice && f.max_spice == null) {
        const hotter = Number(b.spice_level >= spicyLevel) - Number(a.spice_level >= spicyLevel)
        if (hotter) return hotter
      }
      return b.rating - a.rating || a.price - b.price
    })
}
export async function search(q: Query, p: Profile, f: z.infer<typeof searchIn>) {
  f = preferenceFilters(f)
  const results = (await inventory(q, p.city))
    .filter(
      (r) => r.city === p.city && (!f.city || r.city === f.city) && (r.is_open || f.include_closed),
    )
    .flatMap(({ menu: items, ...r }) => {
      const matches = match(r, p, f, items)
      return matches.length
        ? [
            {
              ...r,
              eta_minutes: Math.min(...matches.map((m) => m.eta_minutes)),
              min_price: Math.min(...matches.map((m) => m.price)),
              matching_dishes: matches.length,
              best_match: matches[0],
            },
          ]
        : []
    })
  return {
    restaurants: results
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes)
      .slice(0, f.limit ?? 20),
  }
}
export async function menu(q: Query, p: Profile, f: z.infer<typeof menuIn>) {
  f = preferenceFilters(f)
  const [venue] = await inventory(q, p.city, f.restaurant_id)
  if (!venue) throw new Rule("Restaurant unavailable in " + p.city, 404)
  const { menu: items, ...restaurant } = venue
  return { restaurant, dishes: match(restaurant, p, f, items) }
}
