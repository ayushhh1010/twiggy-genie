import { cartInventory } from "./inventory.ts"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import {
  conflict,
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
const cartSchema = z.object({
  version: z.int(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(timed.extend({ quantity: z.int() })),
  total: z.int(),
  budget: z.int(),
  eta_minutes: z.int(),
  currency: z.literal("INR"),
})
export type Cart = z.infer<typeof cartSchema>
const orderSchema = z.object({
  order_id: z.uuid(),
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
    mode: z.enum(["add", "set", "replace"]).default("add"),
    replace_dish_id: id.optional().describe("Old line for atomic replacement"),
    version: z.int().optional(),
    constraints: filters
      .optional()
      .describe("Additional limits for this edit. max_price caps the full cart."),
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
const byOrder = z
  .object({ order_id: z.uuid().optional().describe("Defaults to latest order") })
  .strict()
export const specs = {
  search_restaurants: [
    searchIn,
    searchOut,
    "Find open restaurants and matching dishes in the delivery city. Prices are INR. Dietary restrictions always apply.",
  ],
  get_menu: [
    menuIn,
    menuOut,
    "List eligible dishes with ETA, allergens and spice, including menus of closed venues.",
  ],
  add_to_cart: [
    edit,
    cartSchema,
    "Add, set quantity, remove (quantity 0) or replace a line in the user's single-restaurant cart. Resets confirmations.",
  ],
  view_cart: [empty, cartSchema, "See the current cart, total and default budget."],
  preview_order: [
    empty,
    previewSchema,
    "Review the cart and delivery address. Show the user the preview and ask for confirmation. Valid for five minutes.",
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
    "Only after an explicit yes. Above INR 2000 relay the second preview and wait for another yes before calling again with the new ID.",
  ],
  track_order: [byOrder, orderSchema, "Track an order owned by this user."],
  cancel_order: [byOrder.required(), orderSchema, "Cancel user's order before preparation starts."],
} as const
export type Tool = keyof typeof specs
export type Output<K extends Tool> = z.infer<(typeof specs)[K][1]>
type Line = { id: string; quantity: number }
export type State = {
  lines: Line[]
  version: number
  approval?: { digest: string; expires: number; snapshot: string; second: boolean }
  chat?: {
    pending?: string
    filters?: Filters
    options?: string[]
    quantity?: number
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
  return {
    version: a.state.version,
    restaurant_id: r?.id ?? null,
    restaurant_name: r?.name ?? null,
    items,
    total,
    budget: a.profile.budget,
    eta_minutes: Math.max(0, ...items.map((i) => i.eta_minutes)),
    currency: "INR",
  }
}
export function invalidate(a: Account) {
  a.state.version++
  delete a.state.approval
  delete a.state.chat
}
export async function change(q: Query, a: Account, f: z.infer<typeof edit>) {
  if (f.version !== undefined && f.version !== a.state.version)
    throw new Rule("Cart changed. Refresh and retry.", 409)
  const d = (await cartInventory(q, a.profile.city, [f.dish_id])).get(f.dish_id)?.dish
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
  if (a.state.lines.some((l) => l.quantity > 50)) throw new Rule("Maximum 50 of each dish")
  invalidate(a)
  const updated = await cart(q, a)
  const caps = f.constraints
  if (count && caps) {
    if (
      updated.total > (caps.max_price ?? Infinity) ||
      updated.eta_minutes > (caps.max_eta_minutes ?? Infinity)
    )
      throw new Rule("This cart exceeds your requested price or delivery limit.")
    for (const line of updated.items) {
      if (
        (caps.veg && line.veg_type !== "veg") ||
        conflict(line, {
          ...a.profile,
          diet: caps.diet ?? a.profile.diet,
          allergens: caps.exclude_allergens ?? [],
        })
      )
        throw new Rule("Cart conflicts with your dietary request.")
    }
    if (d.spice_level < (caps.min_spice ?? 0) || d.spice_level > (caps.max_spice ?? 5))
      throw new Rule("This dish no longer matches your spice preference.")
  }
  return updated
}
function snapshot(c: Cart, address: string) {
  return hash(JSON.stringify([c, address]))
}
async function preview(q: Query, a: Account, second = false) {
  const c = await cart(q, a)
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
    case "track_order":
    case "cancel_order": {
      const id = specs[name][0].parse(args).order_id
      const [o] = await orders(q, a.id, id)
      if (!o) throw new Rule("No matching order", 404)
      if (name === "cancel_order") {
        if (!["PLACED", "ACCEPTED"].includes(o.status)) throw new Rule("Cancellation window closed")
        await q("UPDATE orders SET cancelled=true WHERE id=$1 AND owner=$2", [id, a.id])
        o.status = "CANCELLED"
      }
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
