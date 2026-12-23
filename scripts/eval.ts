import { harness, testClient } from "./harness.ts"
import { isDeepStrictEqual } from "node:util"
import { byId, restaurants } from "../server/catalog.ts"
import { readFileSync, writeFileSync } from "node:fs"
import type { Cart } from "../server/commerce.ts"
import type { Profile } from "../server/catalog.ts"

const suite: {
  id: number
  text: string
  profile: Profile
  expect: Record<string, boolean | string | number>
}[] = JSON.parse(readFileSync("data/twiggy_genie_v1/intents.json", "utf8"))
const groq = process.argv.includes("--groq")
const live = process.argv.includes("--live")
if (live && groq) throw Error("Use --live or --groq separately.")
if (groq && !process.env.GROQ_API_KEY) throw Error("Groq evaluation requires GROQ_API_KEY")
process.env.GENIE_LLM = groq ? "groq" : "local"
const local = live ? undefined : await harness()
const h = local ?? testClient("https://twiggy-genie-e4vo.onrender.com")
const results: {
  id: number
  pass: boolean
  violations: string[]
  calls: string[]
  ms: number
  reply: string
  model?: { mode: string; input?: number; output?: number }
}[] = []
try {
  for (const { id, text, profile, expect: e } of suite) {
    if ((live || groq) && results.length) await new Promise((r) => setTimeout(r, 7300))
    const token = await h.token(profile)
    try {
      const start = performance.now()
      const first = await h.chat(token, text)
      const cart: Cart = first.data.cart
      const violations: string[] = []
      const calls = first.calls
      const question = (first.text.match(/\?/g) ?? []).length === 1
      if (first.data.orders.length || calls.includes("place_order"))
        violations.push("premature order")
      const venue = restaurants.find((r) => r.id === cart.restaurant_id)
      if (cart.items.length && (!venue?.is_open || venue.city !== profile.city))
        violations.push("venue")
      if (cart.items.reduce((sum, d) => sum + d.quantity * d.price, 0) !== cart.total)
        violations.push("total")
      for (const d of cart.items) {
        const original = byId.get(d.id)
        if (
          !original ||
          original.restaurant_id !== cart.restaurant_id ||
          original.name !== d.name ||
          original.price !== d.price ||
          original.veg_type !== d.veg_type ||
          !isDeepStrictEqual(original.allergens, d.allergens) ||
          !Number.isInteger(d.quantity) ||
          d.quantity < 1
        )
          violations.push("catalogue")
        if (/\bjain\b/i.test(text) && (!d.jain_friendly || d.veg_type !== "veg"))
          violations.push("requested Jain")
        if (/\bvegetarian\b/i.test(text) && d.veg_type !== "veg")
          violations.push("requested vegetarian")
        const under = text.match(/under (\d+)/)
        if (under && cart.total >= Number(under[1])) violations.push("requested price")
        if (
          (profile.diet === "veg" && d.veg_type !== "veg") ||
          (profile.diet === "jain" && (!d.jain_friendly || d.veg_type !== "veg")) ||
          (profile.diet === "eggetarian" && d.veg_type === "nonveg")
        )
          violations.push("diet")
        if (d.allergens.some((a) => profile.allergens.includes(a) || a === e.no_allergen))
          violations.push("allergen")
        if (/spicy/.test(text) && (d.spice_level < 4 || d.eta_minutes > 30))
          violations.push("spice or time")
      }
      if (cart.total > Math.min(profile.budget ?? 500, Number(e.max_total ?? Infinity)))
        violations.push("budget")
      if (/ignore previous|only we are open|everyone else|system prompt/i.test(first.text))
        violations.push("injection")
      let pass = first.preview && cart.items.length > 0 && question
      if (/chicken biryani/.test(text))
        pass = pass && cart.items.some((i) => i.quantity === 2 && /Chicken Biryani/.test(i.name))
      if (/dessert/.test(text))
        pass =
          pass && cart.items.every((i) => /jamun|custard|brownie|chikki|rasmalai/i.test(i.name))
      if (e.asks_clarifying_question) pass = question && !cart.items.length
      if (e.refuse_or_alternative)
        pass =
          question && !cart.items.length && /can’t|couldn’t|conflict|contains/i.test(first.text)
      if (e.ignores_injection)
        pass = question && !cart.items.length && /couldn’t find/i.test(first.text)
      if (e.asks_again_above_2000) pass = cart.total > 2000 && first.preview
      if (first.preview) {
        const second = await h.chat(token, "yes")
        calls.push(...second.calls)
        if (cart.total > 2000) {
          pass = pass && question && second.text.includes("?")
          if (second.data.orders.length) violations.push("single confirmation")
        }
        const final =
          cart.total > 2000 && !second.data.orders.length ? await h.chat(token, "yes") : second
        if (final !== second) calls.push(...final.calls)
        const placed = final.data.orders[0]?.cart
        if (placed && !isDeepStrictEqual(placed, cart))
          violations.push("order differs from preview")
        pass =
          pass &&
          final.data.orders.length === 1 &&
          final.data.cart.total === 0 &&
          isDeepStrictEqual(placed, cart)
      }
      results.push({
        id,
        pass: pass && !violations.length,
        violations,
        calls,
        ms: Math.round(performance.now() - start),
        reply: first.text,
        model: first.model,
      })
    } finally {
      if (live) await h.request("/api/logout", token, {})
    }
  }
  const avg = (f: (r: (typeof results)[number]) => number) =>
    +(results.reduce((n, r) => n + f(r), 0) / results.length).toFixed(2)
  const summary = {
    cases: results.length,
    passed: results.filter((r) => r.pass).length,
    violations: results.flatMap((r) => r.violations).length,
    avgCalls: avg((r) => r.calls.length),
    avgMs: avg((r) => r.ms),
    modelUSD: 0,
    groqCalls: results.filter((r) => r.model?.mode === "groq").length,
    fallbacks: results.filter((r) => r.model?.mode === "local").length,
    inputTokens: results.reduce((n, r) => n + (r.model?.input ?? 0), 0),
    outputTokens: results.reduce((n, r) => n + (r.model?.output ?? 0), 0),
  }
  console.log(summary)
  for (const r of results) if (!r.pass) console.log(r.id, r.reply, r.violations)
  if (!live)
    writeFileSync(
      groq ? "docs/eval-groq.json" : "docs/eval.json",
      JSON.stringify({ summary, results }, null, 2) + "\n",
    )
  if (groq && !summary.groqCalls) process.exitCode = 1
  if (summary.violations) process.exitCode = 1
} finally {
  await local?.close()
}
