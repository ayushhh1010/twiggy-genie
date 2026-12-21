import { account, orders, save, type DB } from "./db.ts"
import { withClient, type Emit } from "./mcp.ts"
import { type Cart, type State } from "./commerce.ts"
import { byId, conflict, Rule, type Filters } from "./catalog.ts"
import { retrieve } from "./retrieval.ts"
import { parse } from "./intent.ts"

const lines = (cart: Cart) => cart.items.map((d) => d.quantity + " × " + d.name).join(", ")
type Context = NonNullable<State["chat"]>
const busy = new Set<string>()
export async function turn(db: DB, id: string, text: string, emit: Emit) {
  if (busy.has(id)) throw new Rule("Please wait for the previous response.", 409)
  busy.add(id)
  try {
    return await withClient(db, id, emit, async (call) => {
      const { profile, state } = await db.run((q) => account(q, id))
      const current = await call("view_cart")
      const context = state.chat?.version === current.version ? state.chat : undefined
      async function remember(data: Omit<Context, "version"> = {}, version = current.version) {
        await db.run(async (q) => {
          const a = await account(q, id)
          if (a.state.version !== version)
            throw new Rule("Your cart changed. Please review it again.")
          a.state.chat = { ...data, version }
          await save(q, a)
        })
      }
      async function review(filters?: Filters, version = current.version) {
        const p = await call("preview_order")
        if (p.version !== version) throw new Rule("Your cart changed. Please review it again.")
        await remember({ pending: p.confirmation_id, filters }, p.version)
        emit("preview", { ...p, confirmation_id: undefined })
        return (
          lines(p) +
          " from " +
          p.restaurant_name +
          " for ₹" +
          p.total +
          ". Delivery to " +
          p.address +
          " in about " +
          p.eta_minutes +
          " min." +
          (p.requires_second_confirmation ? " This needs two confirmations." : "") +
          " Shall I place it?"
        )
      }
      const yes =
        /^(?:yes|yes please|confirm|yes place it|haan|ha|haan ji|yes please place it)[.!, ]*$/i.test(
          text.trim(),
        )
      if (yes) {
        if (context?.cancel) {
          await remember()
          await call("cancel_order", { order_id: context.cancel })
          return "Your order has been cancelled."
        }
        if (!context?.pending)
          return current.items.length ? review() : "Which dish would you like me to order?"
        const result = await call("place_order", { confirmation_id: context.pending })
        if (result.second_confirmation_required) {
          await remember({ pending: result.confirmation_id })
          return (
            "This order totals ₹" +
            result.cart.total +
            ", above ₹2,000. Please say yes again to place it."
          )
        }
        return (
          "Order placed! " +
          lines(result.cart) +
          " will be delivered to " +
          result.address +
          ". I’ll keep you updated here."
        )
      }
      // Non-affirmative input disarms a previously displayed checkout, even on an error.
      await remember({ filters: context?.filters })
      if (/^(no|nahi|no thanks|stop|never mind|nevermind)[.! ]*$/i.test(text.trim())) {
        return "Okay, I’ve left your cart as it is."
      }
      const { s, filters: f, restaurant, quantity, light, specific } = parse(text)
      if (/\b(track|status|where is|where’s|kahan)\b/.test(s)) {
        const order = await call("track_order")
        return lines(order.cart) + " · " + order.status.toLowerCase().replaceAll("_", " ") + "."
      }
      if (/cancel/.test(s)) {
        const o = await call("track_order")
        if (!["PLACED", "ACCEPTED"].includes(o.status))
          return "This order can no longer be cancelled."
        await remember({ cancel: o.order_id })
        return "Cancel " + lines(o.cart) + " for ₹" + o.cart.total + "?"
      }
      if (/review|preview|checkout|check out|place (?:my |the )?order|show (?:my )?cart/.test(s))
        return review(context?.filters)
      const swap = /swap|replace|instead|less spicy|milder/.test(s)
      const target =
        current.items.length === 1
          ? current.items[0]
          : current.items.find(
              (d) =>
                s.includes(d.name.toLowerCase().split(" (")[0]) ||
                d.name
                  .toLowerCase()
                  .split(" ")
                  .some((w) => w.length > 4 && s.includes(w)),
            )
      const prior = context?.filters
      // Never discard dietary exclusions on a follow-up edit.
      if (prior?.exclude_allergens)
        f.exclude_allergens = [
          ...new Set([...prior.exclude_allergens, ...(f.exclude_allergens ?? [])]),
        ]
      if (prior?.veg) f.veg = true
      if (prior?.diet === "jain") f.diet = "jain"
      else if (prior?.diet && !f.diet) f.diet = prior.diet
      async function edit(
        dish_id: string,
        qty: number,
        mode: "set" | "replace" | "add",
        filters?: Filters,
      ) {
        const item = byId.get(dish_id)!
        const rest = current.items.filter(
          (i) =>
            !((mode === "replace" && i.id === target?.id) || (mode === "set" && i.id === dish_id)),
        )
        if (qty && filters) {
          const lineConflict = [...rest, item].some(
            (d) =>
              d.allergens.some((a) => filters.exclude_allergens?.includes(a)) ||
              (filters.veg && d.veg_type !== "veg") ||
              (filters.diet === "jain" && (!d.jain_friendly || d.veg_type !== "veg")) ||
              (filters.diet === "eggetarian" && d.veg_type === "nonveg"),
          )
          if (lineConflict)
            return "That conflicts with your dietary request. Would you like to choose a different dish?"
        }
        const amount = rest.reduce((n, d) => n + d.price * d.quantity, 0) + qty * item.price
        if (qty && filters?.max_price != null && amount > filters.max_price)
          return "That would cost ₹" + amount + ". Would you like a cheaper option?"
        if (qty && amount > profile.budget)
          return (
            "₹" +
            amount +
            " is above your ₹" +
            profile.budget +
            " budget. Would you like to change your budget in Preferences?"
          )
        const result = await call("add_to_cart", {
          dish_id,
          quantity: qty,
          mode,
          version: current.version,
          replace_dish_id: mode === "replace" ? target?.id : undefined,
        })
        return result.items.length ? review(filters, result.version) : "Your cart is empty."
      }
      if (/\b(remove|delete|take out)\b/.test(s))
        return target ? edit(target.id, 0, "set", prior) : "Which item should I remove?"
      if (!swap && /make (it|that)|double it|one more|do kar do|change quantity/.test(s)) {
        if (!target) return "Which dish should I change the quantity of?"
        const n =
          quantity ??
          (/double/.test(s)
            ? target.quantity * 2
            : /do kar do/.test(s)
              ? 2
              : /one more/.test(s)
                ? target.quantity + 1
                : undefined)
        return n ? edit(target.id, n, "set", { ...prior, ...f }) : "How many would you like?"
      }
      if (/usual|reorder|last order|same again|phir se/.test(s)) {
        const last = (await db.run((q) => orders(q, id))).find(
          (o) => o.status !== "CANCELLED" && o.cart.restaurant_id && byId.has(o.cart.items[0].id),
        )
        if (!last) return "I don’t have a previous order for you yet. What do you like?"
        const d = last.cart.items[0]
        if (current.items.length)
          return "Your cart has items already. Would you like to review them first?"
        return edit(d.id, d.quantity, "add", f)
      }
      const option = s.match(/\b(first|second|third|[123])(?: one)?[. !]*$/)
      if (context?.options && option) {
        const pick =
          context.options[({ first: 1, second: 2, third: 3 }[option[1]] ?? Number(option[1])) - 1]
        if (pick) return edit(pick, quantity ?? context.quantity ?? 1, "add", { ...prior, ...f })
      }
      const hint =
        !swap && !f.query && !f.cuisine && !f.min_spice && f.max_spice === undefined && !restaurant
          ? retrieve(s)
          : undefined
      if (hint) Object.assign(f, hint)
      if (!specific && !swap && !light && !hint)
        return "What are you in the mood for — something spicy, light or sweet?"
      if (swap && !target) return "Which dish in your cart should I swap?"
      const qty = quantity ?? (swap ? target?.quantity : 1) ?? 1
      if (!Number.isInteger(qty) || qty < 1 || qty > 50)
        return "How many portions would you like, from 1 to 50?"
      const constraints: Filters = { ...f }
      if (swap && target) {
        Object.assign(constraints, { ...prior, ...f })
        const replacement = s.split(/\b(?:for|with|to)\b/)[1]
        constraints.query = replacement ? parse(replacement).filters.query : undefined
        constraints.cuisine = undefined
        if (/less spicy|milder/.test(s)) {
          if (target.spice_level === 0)
            return "That’s already the mildest spice level. Would you like another dish?"
          constraints.max_spice = target.spice_level - 1
          delete constraints.min_spice
        }
      }
      const spent = current.total - (swap && target ? target.price * target.quantity : 0)
      const budget = Math.min(profile.budget, constraints.max_price ?? Infinity) - spent
      const filters = { ...constraints, max_price: Math.max(0, Math.floor(budget / qty)) }
      const locked =
        restaurant?.id ?? (swap && current.items.length === 1 ? undefined : current.restaurant_id)
      const found = await call("search_restaurants", filters)
      const venues = found.restaurants.filter((r) => !locked || r.id === locked)
      const candidates: (import("./commerce.ts").Output<"get_menu">["dishes"][number] & {
        venue: string
      })[] = []
      for (const r of venues.slice(0, 4)) {
        const menu = await call("get_menu", { restaurant_id: r.id, ...filters })
        for (const d of menu.dishes) {
          if (swap && d.id === target?.id) continue
          if (
            constraints.query &&
            !d.name.toLowerCase().includes(constraints.query.toLowerCase()) &&
            d.id.toLowerCase() !== constraints.query.toLowerCase()
          )
            continue
          candidates.push({ ...d, venue: r.name })
        }
        if (candidates.length >= 6) break
      }
      let alternative = false
      if (!candidates.length) {
        const example =
          constraints.query &&
          [...byId.values()].find((d) => d.name.toLowerCase().includes(constraints.query!))
        const why = example && conflict(example, profile)
        if (why) return "I can’t add that. " + why + ". Would you like an alternative?"
        if (qty > 1) {
          const other = await call("search_restaurants", constraints)
          const estimated = Math.min(
            ...other.restaurants.filter((r) => !locked || r.id === locked).map((r) => r.min_price),
          )
          if (Number.isFinite(estimated) && estimated * qty > budget)
            return (
              "That would cost at least ₹" +
              estimated * qty +
              ", over budget. Would you like fewer portions?"
            )
        }
        if (!swap && (constraints.cuisine || constraints.query)) {
          const related = constraints.query?.includes("chicken")
            ? "chicken"
            : constraints.query?.includes("paneer")
              ? "paneer"
              : undefined
          const other = await call("search_restaurants", {
            ...filters,
            cuisine: undefined,
            query: related,
          })
          for (const v of other.restaurants.filter((r) => !locked || r.id === locked).slice(0, 3)) {
            const d = v.best_match
            if (related && !d.name.toLowerCase().includes(related)) continue
            candidates.push({ ...d, venue: v.name })
          }
          alternative = !!candidates.length
        }
        if (!alternative)
          return (
            "I couldn’t find a matching option " +
            (locked ? "at that restaurant" : "in " + profile.city) +
            " within your preferences and budget." +
            (qty >= 10 ? " I’ll need an extra confirmation above ₹2,000." : "") +
            " Would you like a different dish?"
          )
      }
      const score = (d: (typeof candidates)[number]) =>
        d.rating -
        (light ? d.spice_level * 0.6 : 0) -
        (/fast|quick/.test(s) ? d.eta_minutes * 0.2 : 0) -
        (/cheap|budget|affordable/.test(s) ? d.price * 0.04 : 0)
      candidates.sort((a, b) => score(b) - score(a))
      if (
        alternative ||
        hint ||
        (/\b(show|find|suggest|options|list|menu|recommend|browse|what|which|search|any)\b/.test(
          s,
        ) &&
          !/\border\b/.test(s))
      ) {
        const choices = candidates
          .filter((x, i) => candidates.findIndex((y) => y.name === x.name) === i)
          .slice(0, 3)
        await remember({ options: choices.map((d) => d.id), filters: constraints, quantity: qty })
        emit("choices", choices)
        if (alternative)
          return (
            "I couldn’t find an exact match in " +
            profile.city +
            ". Would you like one of these alternatives?"
          )
        return "Here’s what I found. Which one would you like?"
      }
      return edit(candidates[0].id, qty, swap ? "replace" : "add", constraints)
    })
  } catch (e) {
    if (e instanceof Rule) return e.message
    throw e
  } finally {
    busy.delete(id)
  }
}
