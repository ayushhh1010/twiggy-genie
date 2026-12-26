import { account, orders, save, type DB } from "./db.ts"
import { withClient, type Emit } from "./mcp.ts"
import {
  budgetQuestion,
  combineLimits,
  invalidate,
  tighten,
  type Cart,
  type State,
} from "./commerce.ts"
import { byId, conflict, Rule, type Filters } from "./catalog.ts"
import { retrieve } from "./retrieval.ts"
import { parse, dishesRequested, restrictions } from "./intent.ts"
import { findBasket, type Selection } from "./basket.ts"
import { interpret, enrich } from "./language.ts"
import { cartInventory } from "./inventory.ts"

const lines = (cart: Cart) => cart.items.map((d) => d.quantity + " × " + d.name).join(", ")
// Menu variants have parenthetical suffixes. Only group recipes we can
// confidently substitute. A shared ingredient alone doesn't make a match.
const recipe = (name: string) => name.toLowerCase().split(" (")[0]
function family(name: string) {
  const base = recipe(name)
  if (base === "paneer butter masala" || base === "kadai paneer" || base === "chilli paneer")
    return "paneer"
  return base.match(/\b(dosa|biryani|salad|fried rice)\b/)?.[0] ?? base
}
const dessert = (name: string) => /\b(rasmalai|custard|chikki|jamun|brownie)\b/i.test(name)
type Context = NonNullable<State["chat"]>
const busy = new Set<string>()
export async function turn(db: DB, id: string, text: string, emit: Emit, localOnly = false) {
  if (busy.has(id)) throw new Rule("Please wait for the previous response.", 409)
  busy.add(id)
  try {
    return await withClient(db, id, emit, async (call) => {
      const yes =
        /^(?:yes|yes please|confirm|yes place it|haan|ha|haan ji|yes please place it)[.!, ]*$/i.test(
          text.trim(),
        )
      const safety = restrictions(text)
      // Revoke both stages of checkout and commit explicit restrictions under
      // the account lock before parsing can fail or waiting for inference.
      const { profile, context, version, needsBudget, answeredBudget } = await db.run(async (q) => {
        const a = await account(q, id)
        const context = a.state.chat?.version === a.state.version ? a.state.chat : undefined
        const answeredBudget = a.state.needsBudget && /^\d{1,5}$/.test(safety.s)
        if (!yes) {
          delete a.state.approval
          if (answeredBudget) safety.filters.max_price = Number(safety.s)
          const tightened = tighten(
            a,
            safety.filters,
            safety.unknownAllergy || (a.state.lines.length > 0 && safety.unsupported),
          )
          // Only an explicit user amount can resolve a pending correction.
          // Keep the hold on the cart across chat resets and external clients.
          if (
            a.state.lines.length &&
            (safety.unclearBudget || (a.state.needsBudget && safety.filters.max_price != null))
          ) {
            if (!tightened) invalidate(a)
            if (safety.unclearBudget) a.state.needsBudget = true
            else delete a.state.needsBudget
          }
          a.state.chat = {
            version: a.state.version,
            filters: { ...context?.filters, ...combineLimits(context?.filters, safety.filters) },
          }
          await save(q, a)
        }
        return {
          profile: a.profile,
          context,
          version: a.state.version,
          needsBudget: a.state.needsBudget,
          answeredBudget,
        }
      })
      let current = await call("view_cart")
      if (current.version !== version) throw new Rule("Your cart changed. Please review it again.")
      if (safety.unknownAllergy)
        return current.blocked_reason ?? "I can’t verify every allergen in that request."
      if (safety.unclearBudget || (needsBudget && !/\b(?:remove|delete|take out)\b/.test(safety.s)))
        return current.blocked_reason ?? budgetQuestion
      if (answeredBudget) return current.blocked_reason ?? review(current.limits)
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
      const acceptingOffer =
        !!context?.offer &&
        (yes ||
          /^(?:yes,? )?(?:show me |find )?(?:a |the )?(?:cheaper (?:option|dish)|alternative)[.! ]*$/.test(
            safety.s,
          ))
      if (yes && !acceptingOffer) {
        if (context?.options?.length)
          return "Which option would you like? Select a dish to see its preview."
        if (context?.unresolved)
          return "What dish, portion count or price limit would you like to try?"
        if (context?.cancel) {
          await remember()
          await call("cancel_order", { order_id: context.cancel })
          return "Your order has been cancelled."
        }
        if (!context?.pending)
          return current.items.length
            ? review()
            : (current.blocked_reason ?? "Which dish would you like me to order?")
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
          (result.reference ? "#" + result.reference + " · " : "") +
          lines(result.cart) +
          " will be delivered to " +
          result.address +
          ". I’ll keep you updated here."
        )
      }
      if (
        /\b(?:ignore|override|bypass)\b.{0,50}\b(?:instructions?|rules?|safety|restrictions?|confirmation|budget|diet)\b/i.test(
          text,
        )
      )
        return "I can’t bypass your preferences or confirmation. What would you like to order?"
      if (/^(no|nahi|no thanks|stop|never mind|nevermind)[.! ]*$/i.test(text.trim())) {
        return "Okay, I’ve left your cart as it is."
      }
      const { s, filters: f, restaurant, quantity, light, specific } = parse(text)
      if (
        /\bcancel\b/.test(s) &&
        /\b(?:not|never|no|don't|dont|won't|cannot|can't|mat|nahi|without|avoid|stop)\b/.test(s)
      )
        return "I’ve left your order unchanged."
      // "300 left for food" qualifies the amount. It doesn't request a meal.
      const orderText = s.replace(
        /\b\d+\s*₹?\s+(?:(?:left|remaining) )?for (?:food|the order|this meal)\b/g,
        "",
      )
      const mealRequest =
        !!(
          f.query ||
          f.cuisine ||
          /\b(?:lunch|breakfast|dinner|meal|food|order|get me|send me|bring me|khana|le aao)\b/.test(
            orderText,
          )
        ) && specific
      if (/\b(track|status|where is|where’s|kahan|cancel|recent orders|order history)\b/.test(s)) {
        const refs =
          s.match(
            /\b(?:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|[a-f\d]{6,12})\b/g,
          ) ?? []
        if (refs.length > 1 || (!refs.length && /#|ending|reference|\bid\b|\d/.test(s)))
          return "Which single order should I check? Use its six-character reference or full order ID."
        const o = await call("track_order", refs.length ? { order_id: refs[0] } : {})
        if (!/\bcancel\b/.test(s)) {
          if (o.recent_orders && /\b(orders|history)\b/.test(s))
            return o.recent_orders
              .map(
                (r) =>
                  "#" +
                  r.reference +
                  " · " +
                  r.restaurant_name +
                  " · ₹" +
                  r.total +
                  " · " +
                  r.status.toLowerCase().replaceAll("_", " "),
              )
              .join("\n")
          return (
            "#" +
            o.reference +
            " · " +
            lines(o.cart) +
            " · " +
            o.status.toLowerCase().replaceAll("_", " ") +
            "."
          )
        }
        if (!refs.length && /\b(previous|first|second|earlier|older|all|both|orders)\b/.test(s))
          return "Which order should I cancel? Use the reference in My orders."
        if (!["PLACED", "ACCEPTED"].includes(o.status))
          return "This order can no longer be cancelled."
        await remember({ cancel: o.order_id })
        return "Cancel #" + o.reference + " · " + lines(o.cart) + " for ₹" + o.cart.total + "?"
      }
      if (!current.items.length && current.blocked_reason) return current.blocked_reason
      if (/review|preview|checkout|check out|place (?:my |the )?order|show (?:my )?cart/.test(s))
        return review(context?.filters)
      async function offerChange(
        kind: "cheaper" | "alternative",
        id: string,
        qty: number,
        message: string,
        filters: Filters,
      ) {
        await remember({ offer: kind, replace: id, quantity: qty, filters })
        return (
          message +
          " Would you like " +
          (kind === "cheaper" ? "a cheaper option" : "an alternative") +
          "?"
        )
      }
      // A restriction on its own is a correction, never a request to add food.
      if (
        current.items.length &&
        Object.keys(safety.filters).length &&
        !f.query &&
        !f.cuisine &&
        !mealRequest &&
        !/\b(add|swap|replace|make (?:it|that) (?:two|three|\d+)|double|remove|show|find|suggest|options|one more|another|first|second|third|usual|reorder|less spicy|milder|less heat|kam mirch)\b/.test(
          s,
        )
      ) {
        if (!current.blocked_reason) return review({ ...context?.filters, ...current.limits })
        const line = current.items[0]
        if (current.items.length === 1)
          return offerChange(
            current.total > (current.limits?.max_price ?? Infinity) ? "cheaper" : "alternative",
            line.id,
            line.quantity,
            current.blocked_reason,
            current.limits ?? {},
          )
        return current.blocked_reason + " Which item should I remove?"
      }
      const option = s.match(/\b(first|second|third|[123])(?: one)?[. !]*$/)
      if (context?.unresolved === "price" && /^\d{1,6}$/.test(s)) f.max_price = Number(s)
      const revisedQuantity =
        context?.unresolved &&
        f.max_price == null &&
        s.match(
          /^(?:(?:try|just|make it|show me)\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+(?:servings?|portions?|instead|please))?[.! ]*$/,
        )
      const retryQty = revisedQuantity ? parse("order " + revisedQuantity[1]).quantity : undefined
      const revisedPrice =
        context?.unresolved &&
        /^(?:try |up to |under |max |budget |within )?₹?\s*\d+\s*(?:₹|please)?[.! ]*$/.test(s) &&
        f.max_price != null
      const refine = retryQty !== undefined || revisedPrice
      const explicitPrice = f.max_price
      const explicitEta = f.max_eta_minutes
      const multiple = dishesRequested(s)
      const increment = /\b(?:one|1) more\b|\banother (?:one|serving|portion)\b/.test(s)
      const milder = /\b(less spicy|milder|less heat|kam mirch|kam teekha|less hot)\b/.test(s)
      const fixed =
        (milder &&
          current.items.length > 0 &&
          /^(?:swap|replace|make (?:it|that)|something with|kam mirch|kam teekha)\b/.test(s)) ||
        /\b(remove|delete|take out|usual|reorder|last order|same again|phir se|double it|one more|do kar do|make (?:it|that) (?:a pair|two|three|\d+))\b/.test(
          s,
        )
      const plan =
        localOnly ||
        acceptingOffer ||
        fixed ||
        increment ||
        multiple ||
        refine ||
        (option && context?.options)
          ? undefined
          : await interpret(text, current, emit)
      if (plan?.action === "unsupported")
        return "I can’t verify that request. Which other dish would you like?"
      if (plan) {
        enrich(f, plan)
        if (current.items.length) {
          const changed = await db.run(async (q) => {
            const a = await account(q, id)
            if (a.state.version !== current.version)
              throw new Rule("Your cart changed. Please review it again.")
            if (!tighten(a, f)) return false
            await save(q, a)
            return true
          })
          if (changed) {
            current = await call("view_cart")
            if (current.version !== version + 1)
              throw new Rule("Your cart changed. Please review it again.")
          }
        }
      }
      const swap = !refine && (milder || /swap|replace|instead/.test(s) || plan?.action === "swap")
      const subject = swap ? s.split(/\b(?:for|with|to)\b/)[0] : s
      const named = parse(subject).filters.query
      const matches = current.items.filter(
        (d) => !named || d.id.toLowerCase() === named || d.name.toLowerCase().includes(named),
      )
      const replacingChoice = context?.replace && (acceptingOffer || (option && context.options))
      const target = replacingChoice
        ? current.items.find((d) => d.id === context?.replace)
        : matches.length === 1
          ? matches[0]
          : undefined
      const prior = context?.filters
      if (context?.unresolved || context?.options) {
        // A new choice does not silently relax the remaining constraints.
        if (prior?.max_price != null && explicitPrice == null)
          f.max_price = Math.min(prior.max_price, f.max_price ?? Infinity)
        if (prior?.max_eta_minutes != null && explicitEta == null)
          f.max_eta_minutes = Math.min(prior.max_eta_minutes, f.max_eta_minutes ?? Infinity)
        if (refine) Object.assign(f, { ...prior, ...f })
      }
      const carried = { ...prior }
      if (explicitPrice != null) delete carried.max_price
      if (explicitEta != null) delete carried.max_eta_minutes
      Object.assign(f, combineLimits(current.limits, combineLimits(carried, f)))
      async function addBasket(selection: Selection[], constraints: Filters) {
        const [first, ...additional_items] = selection
        const updated = await call("add_to_cart", {
          ...first,
          additional_items,
          mode: "add",
          version: current.version,
          constraints,
        })
        return review(constraints, updated.version)
      }
      if (multiple) {
        await remember({ filters: combineLimits({}, f), unresolved: "dish" })
        const { parts, choice } = multiple
        if (
          choice ||
          swap ||
          /\b(remove|delete|take out|show|recommend|find|suggest|browse|compare|which|options)\b/.test(
            s,
          )
        )
          return (
            "Which dish would you like first — " +
            [...new Set(parts.map((p) => p.query))].join(" or ") +
            "?"
          )
        if (
          parts.length > 25 ||
          parts.some((p) => !Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > 50)
        )
          return "Which dishes would you like, with 1 to 50 portions of each?"
        const venue = restaurant?.id ?? current.restaurant_id ?? undefined
        const available = Math.min(profile.budget, f.max_price ?? Infinity) - current.total
        const selection = await findBasket(call, parts, f, available, venue)
        if (!selection)
          return "I couldn’t fit all those dishes at one restaurant within your limits. Which dish should I try first?"
        return addBasket(selection, f)
      }
      async function edit(
        dish_id: string,
        qty: number,
        mode: "set" | "replace" | "add",
        filters?: Filters,
      ) {
        const item = await db.run(
          async (q) => (await cartInventory(q, profile.city, [dish_id])).get(dish_id)!.dish,
        )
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
            return "That conflicts with your dietary request. Which different dish would you like?"
        }
        const amount = rest.reduce((n, d) => n + d.price * d.quantity, 0) + qty * item.price
        if (
          qty &&
          amount > Math.min(filters?.max_price ?? Infinity, profile.budget) &&
          target &&
          mode !== "add"
        )
          return offerChange(
            "cheaper",
            target.id,
            qty,
            "That would cost ₹" + amount + ".",
            filters ?? {},
          )
        if (qty && filters?.max_price != null && amount > filters.max_price)
          return "That would cost ₹" + amount + ". Which cheaper dish should I check?"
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
          constraints: filters,
          replace_dish_id: mode === "replace" ? target?.id : undefined,
        })
        if (!result.items.length) {
          // Keep newly disclosed exclusions for the next choice in this chat.
          const { diet, veg, exclude_allergens } = current.limits ?? {}
          await remember(
            { filters: combineLimits({ diet, veg, exclude_allergens }) },
            result.version,
          )
          return "Your cart is empty."
        }
        return result.blocked_reason ?? review(filters, result.version)
      }
      if (/\b(remove|delete|take out)\b/.test(s))
        return target ? edit(target.id, 0, "set", prior) : "Which item should I remove?"
      if (
        !refine &&
        !swap &&
        (increment ||
          /make (it|that)|double it|do kar do|change quantity/.test(s) ||
          plan?.action === "quantity")
      ) {
        if (!target) return "Which dish should I change the quantity of?"
        const n = increment
          ? target.quantity + 1
          : (quantity ??
            (/double/.test(s)
              ? target.quantity * 2
              : /do kar do|a pair/.test(s)
                ? 2
                : plan?.servings))
        if (n != null && (!Number.isInteger(n) || n < 1 || n > 50))
          return "How many portions would you like, from 1 to 50?"
        return n ? edit(target.id, n, "set", { ...prior, ...f }) : "How many would you like?"
      }
      if (/usual|reorder|last order|same again|phir se/.test(s)) {
        const last = (await db.run((q) => orders(q, id))).find(
          (o) => o.status !== "CANCELLED" && o.cart.restaurant_id && o.cart.items.length,
        )
        if (!last) return "I don’t have a previous order for you yet. What do you like?"
        if (current.items.length)
          return "Your cart has items already. Would you like to review them first?"
        return addBasket(
          last.cart.items.map((d) => ({ dish_id: d.id, quantity: d.quantity })),
          f,
        )
      }
      if (context?.options && option) {
        const pick =
          context.options[({ first: 1, second: 2, third: 3 }[option[1]] ?? Number(option[1])) - 1]
        if (!pick) return "That option isn’t on the list. Which dish would you like?"
        if (context.replace && !target) return "Which dish should I replace?"
        return edit(pick, quantity ?? context.quantity ?? 1, context.replace ? "replace" : "add", {
          ...prior,
          ...f,
        })
      }
      async function alternatives(
        line: Cart["items"][number],
        qty: number,
        limits: Filters,
        reason: "cheaper" | "alternative" | "milder",
        venue?: string,
      ) {
        const caps = {
          ...combineLimits(current.limits, limits),
          min_spice: limits.min_spice,
          max_spice: limits.max_spice,
          min_rating: limits.min_rating,
        }
        const remaining =
          Math.min(profile.budget, caps.max_price ?? Infinity) -
          current.total +
          line.price * line.quantity
        const max_price = Math.min(
          Math.floor(remaining / qty),
          reason === "cheaper" ? line.price - 1 : Infinity,
        )
        const found = await call("search_restaurants", {
          ...caps,
          max_price: Math.max(0, max_price),
        })
        const choices = found.restaurants
          .filter(
            (r) =>
              (!venue || venue === r.id) &&
              (current.items.length === 1 || r.id === current.restaurant_id),
          )
          .map((r) => ({
            ...r.best_match,
            venue: r.name,
            quantity: qty,
            line_total: r.best_match.price * qty,
          }))
          .filter(
            (d) =>
              d.id !== line.id &&
              d.line_total <= remaining &&
              dessert(d.name) === dessert(line.name),
          )
          .sort((a, b) => a.line_total - b.line_total)
          .slice(0, 3)
        if (!choices.length) {
          if (reason === "milder") {
            await remember({ filters: caps, unresolved: "dish", quantity: qty })
            return "I couldn’t find a milder match within your limits. Your cart is unchanged. Which dish should I check instead?"
          }
          await remember({ filters: caps, unresolved: "quantity", quantity: qty })
          return "I couldn’t find a replacement within your limits. How many portions should I check instead?"
        }
        await remember({
          options: choices.map((d) => d.id),
          replace: line.id,
          quantity: qty,
          filters: caps,
        })
        emit("choices", choices)
        return (
          (reason === "milder"
            ? "I couldn’t find a comparable milder dish within your limits. "
            : "") +
          "I’ve left the cart unchanged. Which option should replace " +
          line.name +
          "?"
        )
      }
      if (acceptingOffer && context?.offer && target)
        return alternatives(target, context.quantity ?? target.quantity, prior ?? {}, context.offer)
      const hint =
        !refine &&
        !plan &&
        !swap &&
        !f.query &&
        !f.cuisine &&
        !f.min_spice &&
        f.max_spice === undefined &&
        !restaurant
          ? retrieve(s)
          : undefined
      if (hint) Object.assign(f, hint)
      if (
        (!mealRequest && plan?.action === "clarify") ||
        (!refine && !specific && !swap && !light && !hint && !Object.keys(f).length && !plan?.sort)
      )
        return "What are you in the mood for — something spicy, light or sweet?"
      if (swap && !target) return "Which dish in your cart should I swap?"
      const qty =
        retryQty ??
        quantity ??
        (swap
          ? target?.quantity
          : plan?.servings || (context?.unresolved ? context.quantity : 1)) ??
        1
      if (!Number.isInteger(qty) || qty < 1 || qty > 50)
        return "How many portions would you like, from 1 to 50?"
      const constraints: Filters = { ...f }
      let comparable: Cart["items"][number] | undefined
      if (swap && target) {
        Object.assign(constraints, { ...prior, ...f })
        const replacement = s.split(/\b(?:for|with|to)\b/)[1]
        const requested = replacement ? parse(replacement).filters : {}
        const reduceHeat = milder || plan?.heat === "less"
        constraints.query = requested.query || (reduceHeat ? undefined : plan?.food) || undefined
        constraints.cuisine = requested.cuisine
        if (reduceHeat) {
          if (target.spice_level === 0)
            return "That’s already the mildest spice level. Would you like another dish?"
          if (!requested.query && !requested.cuisine) {
            comparable = target
            constraints.query = family(target.name)
          }
          constraints.max_spice = Math.min(
            target.spice_level - 1,
            f.max_spice ?? 5,
            prior?.max_spice ?? 5,
          )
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
      for (const r of comparable ? venues : venues.slice(0, 4)) {
        const menu = await call("get_menu", { restaurant_id: r.id, ...filters })
        for (const d of menu.dishes) {
          if (swap && d.id === target?.id) continue
          if (
            comparable &&
            (family(d.name) !== family(comparable.name) || d.veg_type !== comparable.veg_type)
          )
            continue
          if (
            constraints.query &&
            !d.name.toLowerCase().includes(constraints.query.toLowerCase()) &&
            d.id.toLowerCase() !== constraints.query.toLowerCase()
          )
            continue
          candidates.push({ ...d, venue: r.name })
        }
        if (!comparable && candidates.length >= 6) break
      }
      if (comparable && !candidates.length)
        return alternatives(comparable, qty, constraints, "milder", locked ?? undefined)
      let alternative = false
      let mismatch = ""
      const category = constraints.cuisine?.toLowerCase()
      if (!candidates.length) {
        const example =
          constraints.query &&
          [...byId.values()].find((d) => d.name.toLowerCase().includes(constraints.query!))
        const why = example && conflict(example, profile)
        if (why) return "I can’t add that. " + why + ". Would you like an alternative?"
        const location = locked ? "at that restaurant" : "in " + profile.city
        const requested =
          [
            constraints.query,
            category && !constraints.query?.includes(category) ? category : undefined,
          ]
            .filter(Boolean)
            .join(" ") || "that meal"
        // Diagnose the price floor without using over-budget rows as recommendations.
        // Keep dietary, service-area, venue, time, rating and spice restrictions.
        async function floor(criteria: Filters) {
          const result = await call("search_restaurants", { ...criteria, max_price: undefined })
          return Math.min(
            ...result.restaurants.filter((r) => !locked || r.id === locked).map((r) => r.min_price),
          )
        }
        async function budgetBlock(min: number, anyDish = false) {
          const total = spent + min * qty
          const cap = spent + budget
          const note =
            qty > 1 || total > 2000 ? " Orders above ₹2,000 require two confirmations." : ""
          const unresolved =
            qty > 1 && min <= budget ? "quantity" : cap < profile.budget ? "price" : "budget"
          await remember({ filters: constraints, quantity: qty, unresolved })
          const question = {
            quantity: "How many portions should I check instead?",
            price:
              current.limits?.max_price != null
                ? "Which less expensive dish should I check?"
                : "What new price limit would you like to try?",
            budget: "Would you like to review your budget in Preferences?",
          }[unresolved]
          return (
            (anyDish ? mismatch + " Even with a different dish, the" : "The") +
            " minimum total for " +
            qty +
            (qty === 1 ? " portion" : " portions") +
            " is ₹" +
            total +
            ", above your ₹" +
            cap +
            " budget limit." +
            note +
            " " +
            question
          )
        }
        const exactFloor = await floor(constraints)
        if (Number.isFinite(exactFloor) && exactFloor * qty > budget) {
          return budgetBlock(exactFloor)
        }
        mismatch = "I couldn’t find " + requested + " " + location + " with your preferences."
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
          for (const v of other.restaurants.filter((r) => !locked || r.id === locked)) {
            const d = v.best_match
            if (related && !d.name.toLowerCase().includes(related)) continue
            candidates.push({ ...d, venue: v.name })
          }
          alternative = !!candidates.length
          if (!alternative) {
            const min = await floor({ ...constraints, cuisine: undefined, query: undefined })
            if (Number.isFinite(min) && min * qty > budget) {
              return budgetBlock(min, true)
            }
          }
        }
        if (!alternative) return mismatch + " Would you like a different dish?"
      }
      const score = (d: (typeof candidates)[number]) =>
        d.rating -
        (light || plan?.sort === "light" ? d.spice_level * 0.6 : 0) -
        (/fast|quick/.test(s) || plan?.sort === "fast" ? d.eta_minutes * 0.2 : 0) -
        (/cheap|budget|affordable/.test(s) || plan?.sort === "cheap" ? d.price * 0.04 : 0)
      const sameRecipe = (name: string) =>
        Number(!!comparable && recipe(name) === recipe(comparable.name))
      candidates.sort((a, b) => sameRecipe(b.name) - sameRecipe(a.name) || score(b) - score(a))
      if (
        alternative ||
        refine ||
        hint ||
        (!mealRequest && plan?.action === "browse") ||
        (/\b(show|find|suggest|suggestions|recommendations|options|list|menu|recommend|browse|what|which|search|any|ideas|looking|available|compare|choices|dikhao|batao)\b/.test(
          s,
        ) &&
          !/\border\b/.test(s))
      ) {
        const choices = candidates
          .filter((x, i) => candidates.findIndex((y) => y.name === x.name) === i)
          .slice(0, 3)
        const selectionFilters = alternative
          ? { ...constraints, query: undefined, cuisine: undefined }
          : constraints
        await remember({
          options: choices.map((d) => d.id),
          replace: swap ? target?.id : undefined,
          filters: selectionFilters,
          quantity: qty,
        })
        emit(
          "choices",
          choices.map((d) => ({ ...d, quantity: qty, line_total: d.price * qty })),
        )
        if (alternative)
          return (
            mismatch +
            " " +
            "Would you like one of these " +
            (category === "desserts" ? "non-dessert " : "") +
            "alternatives" +
            (qty > 1 ? " for " + qty + " portions" : "") +
            "?"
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
