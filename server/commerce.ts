import { cartInventory } from "./inventory.ts"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import {
  conflict,
  preferenceFilters,
  filters,
  travel,
  Rule,
  search,
  menu,
  menuIn,
  menuOut,
  searchIn,
  searchOut,
  timed,
  type Filters,
} from "./catalog.ts"
import {
  account,
  save,
  orders,
  secret,
  hash,
  stages,
  type Account,
  type Query,
  type DB,
} from "./db.ts"

const id = z.string().regex(/^D\d{4}$/)
type Limits = Pick<Filters, "max_price" | "max_eta_minutes" | "exclude_allergens" | "veg" | "diet">
// Limits can only tighten while this cart has items, including across clients.
export function combineLimits(previous: Limits = {}, next: Limits = {}): Limits {
  const limits: Limits = {}
  for (const key of ["max_price", "max_eta_minutes"] as const) {
    const cap = Math.min(previous[key] ?? Infinity, next[key] ?? Infinity)
    if (Number.isFinite(cap)) limits[key] = cap
  }
  const excluded = new Set([
    ...(previous.exclude_allergens ?? []),
    ...(next.exclude_allergens ?? []),
  ])
  if (excluded.size) limits.exclude_allergens = [...excluded]
  if (previous.veg || next.veg) limits.veg = true
  const strictest = (["jain", "veg", "eggetarian"] as const).find(
    (d) => previous.diet === d || next.diet === d,
  )
  if (strictest) limits.diet = strictest
  return limits
}
const cartSchema = z.object({
  blocked_reason: z
    .string()
    .optional()
    .describe("Checkout is blocked until the cart is corrected."),
  version: z.int(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(timed.extend({ quantity: z.int() })),
  total: z.int(),
  budget: z.int(),
  limits: filters
    .pick({
      max_price: true,
      max_eta_minutes: true,
      exclude_allergens: true,
      veg: true,
      diet: true,
    })
    .optional(),
  eta_minutes: z.int(),
  currency: z.literal("INR"),
})
export type Cart = z.infer<typeof cartSchema>
const orderSchema = z.object({
  order_id: z.uuid(),
  reference: z
    .string()
    .regex(/^[a-f0-9]{6}$/)
    .describe("Last six characters of the order ID"),
  status: z.enum(stages),
  created_at: z.string(),
  address: z.string(),
  cart: cartSchema,
})
export type Order = z.infer<typeof orderSchema>
const edit = z
  .object({
    dish_id: id,
    quantity: z.int().min(0).max(50).default(1).describe("Units to add. Zero removes the dish."),
    restaurant_id: z.string().optional(),
    mode: z
      .enum(["add", "set", "replace", "restrict"])
      .default("add")
      .describe(
        "restrict uses an existing dish_id as a cart reference. It revokes approvals and tightens optional constraints without changing quantities.",
      ),
    replace_dish_id: id.optional().describe("Old line for atomic replacement"),
    version: z.int().optional(),
    additional_items: z
      .array(z.strictObject({ dish_id: id, quantity: z.int().min(1).max(50) }))
      .max(24)
      .optional()
      .describe("Optional extra lines for one atomic add from the same restaurant."),
    constraints: filters
      .optional()
      .describe(
        "Price (full cart), ETA, diet and exclusions persist until the cart empties. Spice applies to new dishes.",
      ),
  })
  .strict()
const previewSchema = cartSchema.extend({
  confirmation_id: z.string(),
  expires_at: z.string(),
  requires_second_confirmation: z.boolean(),
  address: z.string(),
})
const approval = z.object({ confirmation_id: z.string().min(1).max(150) }).strict()
const empty = z.object({}).strict()
const tracking = z.strictObject({
  order_id: z
    .union([z.uuid(), z.string().regex(/^[a-fA-F0-9]{6,12}$/)])
    .optional()
    .describe(
      "Full order ID or its last 6–12 hex characters. Omit for the latest order and recent history.",
    ),
  recent_limit: z
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Recent summary count when order_id is omitted. Defaults to 5."),
})
const summary = orderSchema
  .pick({ order_id: true, reference: true, created_at: true, status: true })
  .extend({
    restaurant_name: cartSchema.shape.restaurant_name,
    total: z.int(),
    currency: z.literal("INR"),
  })
const tracked = orderSchema.extend({ recent_orders: z.array(summary).max(10).optional() })
export const specs = {
  search_restaurants: [
    searchIn,
    searchOut,
    "Find eligible restaurants and dishes in the user's city. For a broad request omit query and cuisine. Spicy means min_spice=4. Each best_match is a dish satisfying all supplied filters. Use best_match.id as dish_id and its own price and eta_minutes for the dish.",
  ],
  get_menu: [
    menuIn,
    menuOut,
    "Check a restaurant's menu with the same filters as search_restaurants, including min_spice=4 for spicy. Omit query unless a dish was named. Each dish has its own ETA, price and declared allergens. Closed venues cannot take orders.",
  ],
  add_to_cart: [
    edit,
    cartSchema,
    "Add a dish by dish_id, set quantity, remove (quantity 0) or replace a line. Include the requested diet, allergen, price, spice and ETA filters in constraints. Mode restrict records revised limits or a decline without editing lines. Resets confirmations.",
  ],
  view_cart: [empty, cartSchema, "See the current cart, total and default budget."],
  preview_order: [
    empty,
    previewSchema,
    "Returns the simulated order total, items, delivery details and a single-use confirmation ID valid for five minutes. No order is placed.",
  ],
  place_order: [
    approval,
    orderSchema.partial().extend({
      status: z.enum([...stages, "AWAITING_CONFIRMATION"]),
      cart: cartSchema,
      address: z.string(),
      second_confirmation_required: z.boolean(),
      confirmation_id: z.string().optional(),
      expires_at: z.string().optional(),
    }),
    "Places a simulated food order for the confirmed cart using the confirmation ID from preview_order. Totals above INR 2000 require a second confirmation. No payments or real deliveries.",
  ],
  track_order: [
    tracking,
    tracked,
    "Tracks a simulated order by full ID or unique suffix. Without an ID, returns the latest order and recent_orders with IDs, timestamps, totals and statuses for this account.",
  ],
  cancel_order: [
    z.strictObject({ order_id: z.uuid().describe("Full ID from placement or tracking") }),
    orderSchema,
    "Cancels one simulated order by full ID before preparation starts.",
  ],
} as const
export type Tool = keyof typeof specs
export type Output<K extends Tool> = z.infer<(typeof specs)[K][1]>
type Line = { id: string; quantity: number }
export type State = {
  lines: Line[]
  limits?: Limits
  unverifiedDiet?: boolean
  needsBudget?: boolean
  version: number
  approval?: { digest: string; expires: number; snapshot: string; second: boolean }
  chat?: {
    pending?: string
    filters?: Filters
    options?: string[]
    replace?: string
    offer?: "cheaper" | "alternative"
    quantity?: number
    unresolved?: "quantity" | "price" | "budget" | "dish"
    cancel?: string
    version: number
  }
}
export async function cart(q: Query, a: Account): Promise<Cart> {
  const available = await cartInventory(
    q,
    a.profile.city,
    a.state.lines.map((l) => l.id),
  )
  const items = a.state.lines.map((line) => {
    const { dish: d, venue: r } = available.get(line.id)!
    const why = conflict(d, a.profile)
    if (why) throw new Rule(why)
    if (!r.is_open) throw new Rule("Restaurant is closed")
    return { ...d, quantity: line.quantity, eta_minutes: d.prep_minutes + travel(r, a.profile) }
  })
  const r = items.length ? available.get(items[0].id)!.venue : null
  if (items.some((d) => d.restaurant_id !== r?.id)) throw new Rule("Choose one restaurant per cart")
  const total = items.reduce((sum, d) => sum + d.quantity * d.price, 0)
  if (total > a.profile.budget)
    throw new Rule(
      "₹" +
        total +
        " exceeds your ₹" +
        a.profile.budget +
        " budget. Change the budget in your profile first.",
    )
  const result: Cart = {
    version: a.state.version,
    restaurant_id: r?.id ?? null,
    restaurant_name: r?.name ?? null,
    items,
    total,
    budget: a.profile.budget,
    limits: a.state.limits,
    eta_minutes: Math.max(0, ...items.map((i) => i.eta_minutes)),
    currency: "INR",
  }
  const reason = limitViolation(result, a)
  if (reason) result.blocked_reason = reason
  return result
}
export function invalidate(a: Account) {
  a.state.version++
  if (!a.state.lines.length) {
    delete a.state.limits
    delete a.state.unverifiedDiet
    delete a.state.needsBudget
  }
  delete a.state.approval
  delete a.state.chat
}
// Commit limits separately so a failed edit cannot roll back a safety correction.
export function tighten(a: Account, next: Limits, unverified = false) {
  if (!a.state.lines.length) {
    // Even a first-turn allergy disclosure must survive a follow-up or direct
    // MCP add. Starting a new chat with an empty cart resets this hold.
    if (!unverified || a.state.unverifiedDiet) return false
    invalidate(a)
    a.state.unverifiedDiet = true
    return true
  }
  const limits = combineLimits(a.state.limits, next)
  if (isDeepStrictEqual(limits, a.state.limits ?? {}) && (!unverified || a.state.unverifiedDiet))
    return false
  a.state.limits = limits
  if (unverified) a.state.unverifiedDiet = true
  invalidate(a)
  return true
}
function limitViolation(c: Cart, a: Account) {
  if (a.state.unverifiedDiet)
    return (
      "I can’t verify every dietary requirement from this menu. " +
      (c.items.length ? "Clear this cart" : "Start a new chat") +
      " for a different request."
    )
  if (a.state.needsBudget) return budgetQuestion
  const caps = c.limits
  if (!caps) return
  if (caps.max_price != null && c.total > caps.max_price)
    return (
      "Your cart totals ₹" +
      c.total +
      ", above your ₹" +
      caps.max_price +
      " limit. Reduce the order or start a new cart."
    )
  if (caps.max_eta_minutes != null && c.eta_minutes > caps.max_eta_minutes)
    return (
      "Delivery takes " +
      c.eta_minutes +
      " minutes, above your " +
      caps.max_eta_minutes +
      " minute limit. Choose a faster option."
    )
  for (const line of c.items) {
    if (
      (caps.veg && line.veg_type !== "veg") ||
      conflict(line, {
        ...a.profile,
        diet: caps.diet ?? a.profile.diet,
        allergens: caps.exclude_allergens ?? [],
      })
    )
      return "Cart conflicts with your dietary request. Remove or replace the conflicting items before checkout."
  }
}
export const budgetQuestion = "Checkout is paused. What is your new total budget in rupees?"
export async function change(q: Query, a: Account, f: z.infer<typeof edit>) {
  if (f.constraints) f = { ...f, constraints: preferenceFilters(f.constraints) }
  if (f.version !== undefined && f.version !== a.state.version)
    throw new Rule("Cart changed. Refresh and retry.", 409)
  const extras = f.additional_items ?? []
  if (f.mode === "restrict") {
    if (
      !a.state.lines.some((l) => l.id === f.dish_id) ||
      extras.length ||
      f.quantity !== 1 ||
      f.replace_dish_id
    )
      throw new Rule("Use one existing dish ID without quantity changes to update cart limits.")
    if (!tighten(a, f.constraints ?? {})) invalidate(a)
    return cart(q, a)
  }
  if (extras.length && (f.mode !== "add" || !f.quantity))
    throw new Rule("Multiple items require add mode and positive quantities.")
  const inventory = await cartInventory(q, a.profile.city, [
    f.dish_id,
    ...extras.map((x) => x.dish_id),
  ])
  const d = inventory.get(f.dish_id)?.dish
  if (!d || (f.restaurant_id && d.restaurant_id !== f.restaurant_id))
    throw new Rule("Unknown dish", 404)
  const old = f.mode === "replace" ? f.replace_dish_id : d.id
  const found = a.state.lines.find((l) => l.id === old)
  if ((!f.quantity || f.mode === "replace") && !found) throw new Rule("Choose a cart item first")
  const count = f.quantity + (f.quantity && f.mode === "add" ? (found?.quantity ?? 0) : 0)
  a.state.lines = a.state.lines.filter((l) => l.id !== old)
  const other = a.state.lines.find((l) => l.id === d.id)
  if (other) other.quantity += count
  else if (count) a.state.lines.push({ id: d.id, quantity: count })
  for (const extra of extras) {
    const line = a.state.lines.find((l) => l.id === extra.dish_id)
    if (line) line.quantity += extra.quantity
    else a.state.lines.push({ id: extra.dish_id, quantity: extra.quantity })
  }
  if (a.state.lines.some((l) => l.quantity > 50)) throw new Rule("Maximum 50 of each dish")
  if (count && f.constraints) a.state.limits = combineLimits(a.state.limits, f.constraints)
  invalidate(a)
  if (!a.state.lines.length)
    await q("UPDATE accounts SET share_hash=NULL,share_expiry=NULL WHERE id=$1", [a.id])
  const updated = await cart(q, a)
  // Permit incremental removal from a blocked basket, never an increase.
  const reduction = !extras.length && found && f.mode !== "replace" && count < found.quantity
  if (updated.blocked_reason && !reduction) throw new Rule(updated.blocked_reason)
  const caps = f.constraints
  if (count && caps) {
    for (const { dish } of inventory.values()) {
      if (dish.spice_level < (caps.min_spice ?? 0) || dish.spice_level > (caps.max_spice ?? 5))
        throw new Rule("This dish no longer matches your spice preference.")
    }
  }
  return updated
}
function snapshot(c: Cart, address: string) {
  return hash(JSON.stringify([c, address]))
}
async function preview(q: Query, a: Account, second = false) {
  const c = await cart(q, a)
  if (c.blocked_reason) throw new Rule(c.blocked_reason)
  if (!c.items.length) throw new Rule("Cart is empty")
  const address = a.profile.address || a.profile.city
  const confirmation_id = secret(),
    expires = Date.now() + 300000
  a.state.approval = {
    digest: hash(confirmation_id),
    expires,
    snapshot: snapshot(c, address),
    second,
  }
  return {
    ...c,
    confirmation_id,
    expires_at: new Date(expires).toISOString(),
    requires_second_confirmation: c.total > 2000 && !second,
    address,
  }
}
async function place(q: Query, a: Account, token: string) {
  const pin = a.state.approval
  const c = await cart(q, a),
    address = a.profile.address || a.profile.city
  if (c.blocked_reason) throw new Rule(c.blocked_reason)
  if (
    !pin ||
    pin.expires <= Date.now() ||
    pin.digest !== hash(token) ||
    pin.snapshot !== snapshot(c, address) ||
    !c.items.length
  )
    throw new Rule("Invalid or expired confirmation. Preview your cart again.", 409)
  if (c.total > 2000 && !pin.second) {
    const { confirmation_id, expires_at } = await preview(q, a, true)
    return {
      status: "AWAITING_CONFIRMATION",
      cart: c,
      address,
      confirmation_id,
      expires_at,
      second_confirmation_required: true,
    }
  }
  const id = randomUUID()
  await q("INSERT INTO orders(id,owner,cart,address) VALUES($1,$2,$3,$4)", [
    id,
    a.id,
    JSON.stringify(c),
    address,
  ])
  a.state.lines = []
  invalidate(a)
  await q("UPDATE accounts SET share_hash=NULL,share_expiry=NULL WHERE id=$1", [a.id])
  return { ...(await orders(q, a.id, id))[0], second_confirmation_required: false }
}
async function execute(q: Query, a: Account, name: Tool, args: unknown) {
  switch (name) {
    case "search_restaurants":
      return search(q, a.profile, searchIn.parse(args))
    case "get_menu":
      return menu(q, a.profile, menuIn.parse(args))
    case "view_cart":
      empty.parse(args)
      return cart(q, a)
    case "add_to_cart":
      return change(q, a, edit.parse(args))
    case "preview_order":
      empty.parse(args)
      return preview(q, a)
    case "place_order":
      return place(q, a, approval.parse(args).confirmation_id)
    case "track_order": {
      const { order_id, recent_limit } = tracking.parse(args)
      const results = await orders(q, a.id, order_id, recent_limit ?? 5)
      const latest = results[0]
      if (!latest) throw new Rule("No matching order", 404)
      if (order_id) return latest
      return {
        ...latest,
        recent_orders: results.map(({ order_id, reference, created_at, status, cart }) => ({
          order_id,
          reference,
          created_at,
          status,
          restaurant_name: cart.restaurant_name,
          total: cart.total,
          currency: cart.currency,
        })),
      }
    }
    case "cancel_order": {
      const id = specs[name][0].parse(args).order_id
      const [o] = await orders(q, a.id, id)
      if (!o) throw new Rule("No matching order", 404)
      if (!["PLACED", "ACCEPTED"].includes(o.status)) throw new Rule("Cancellation window closed")
      await q("UPDATE orders SET cancelled=true WHERE id=$1 AND owner=$2", [id, a.id])
      o.status = "CANCELLED"
      return o
    }
  }
}
export async function invoke<K extends Tool>(
  db: DB,
  user: string,
  name: K,
  args: unknown,
): Promise<Output<K>> {
  return db.run(async (q) => {
    const a = await account(q, user)
    const result = specs[name][1].parse(await execute(q, a, name, args))
    if (["preview_order", "add_to_cart", "place_order"].includes(name)) await save(q, a)
    return result as Output<K>
  })
}
