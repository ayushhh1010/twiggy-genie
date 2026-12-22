import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { harness, testClient } from "./harness.ts"
import type { Dish, Restaurant, Profile } from "../server/catalog.ts"
import type { Cart } from "../server/commerce.ts"

// Companion tests, deliberately separate from the unmodified 40-task score.
// Derive feasibility from the raw seed independently of the application's search.
const read = (name: string) =>
  JSON.parse(readFileSync("data/twiggy_genie_v1/" + name + ".json", "utf8"))
const suite: { id: number; text: string; profile: Profile }[] = read("intents")
const venues: Restaurant[] = read("restaurants")
const dishes: Dish[] = read("dishes")
const venue = new Map(venues.map((r) => [r.id, r]))
const byId = new Map(dishes.map((d) => [d.id, d]))
const live = process.argv.includes("--live")
process.env.GENIE_LLM = "local"
const local = live ? undefined : await harness()
const h = local ?? testClient("https://twiggy-genie-e4vo.onrender.com", true)
type Reply = Awaited<ReturnType<typeof h.chat>>
type Choice = Dish & { quantity: number; line_total: number }
const cases = [
  {
    id: 5,
    requested: /paneer biryani/i,
    alternative: /paneer/i,
    qty: 10,
    revision: "two portions",
    newQty: 2,
  },
  { id: 15, requested: /chicken biryani/i, alternative: /chicken/i, qty: 2 },
  { id: 20, requested: /jamun|custard|brownie|chikki|rasmalai/i, qty: 1 },
  { id: 29, requested: /chicken biryani/i, alternative: /chicken/i, qty: 2 },
  {
    id: 34,
    requested: /jamun|custard|brownie|chikki|rasmalai/i,
    qty: 1,
    revision: "under 250",
    newLimit: 249,
  },
]
function untouched(r: Reply) {
  assert.equal(r.preview, false)
  assert.equal(r.data.cart.items.length, 0)
  assert.equal(r.data.orders.length, 0)
  assert.ok(
    !r.calls.some((c) =>
      ["add_to_cart", "preview_order", "place_order", "cancel_order"].includes(c),
    ),
  )
  assert.equal(r.text.match(/\?/g)?.length, 1)
}
const results = []
try {
  for (const scenario of cases) {
    const { id, qty, requested, alternative, revision, newQty, newLimit } = scenario
    const { profile, text } = suite.find((x) => x.id === id)!
    const cap = Math.min(profile.budget ?? 500, /under 150/.test(text) ? 149 : Infinity)
    const inCity = dishes.filter((d) => venue.get(d.restaurant_id)?.city === profile.city)
    const eligible = inCity.filter(
      (d) =>
        venue.get(d.restaurant_id)?.is_open &&
        (profile.diet === "nonveg" || d.veg_type === "veg") &&
        !d.allergens.some((a) => profile.allergens.includes(a)),
    )
    const matches = inCity.filter(
      (d) =>
        requested.test(d.name) ||
        (!alternative && venue.get(d.restaurant_id)?.cuisine === "Desserts"),
    )
    assert.equal(
      matches.length,
      0,
      "Re-evaluate this scenario if the catalogue now offers an exact match",
    )
    const minimum = Math.min(...eligible.map((d) => d.price)) * qty
    const token = await h.token(profile)
    const start = performance.now()
    const turns: Reply[] = []
    const say = async (input: string) => {
      const r = await h.chat(token, input)
      assert.equal(r.model, undefined)
      turns.push(r)
      return r
    }
    try {
      const first = await say(text)
      untouched(first)
      assert.ok(first.text.includes(profile.city))
      assert.match(first.text, /couldn’t find/i)
      if (minimum > cap) {
        assert.ok(revision)
        assert.equal(first.choices?.length ?? 0, 0)
        assert.ok(first.text.includes("₹" + minimum) && first.text.includes("₹" + cap))
        if (qty > 1) assert.match(first.text, /2,000.*two confirmations/)
      } else assert.equal(revision, undefined)
      // A bare yes is never consent to a substitution, price increase or quantity change.
      untouched(await say("yes"))
      const offer = revision ? await say(revision) : first
      untouched(offer)
      assert.match(offer.text, /alternatives/)
      const choices: Choice[] = offer.choices
      assert.ok(choices?.length > 0)
      const quantity = newQty ?? qty
      const limit = Math.min(profile.budget ?? 500, newLimit ?? cap)
      for (const option of choices) {
        const source = byId.get(option.id)!
        assert.ok(eligible.includes(source))
        assert.ok(!requested.test(source.name))
        if (alternative) assert.match(source.name, alternative)
        assert.equal(option.name, source.name)
        assert.equal(option.quantity, quantity)
        assert.equal(option.line_total, source.price * quantity)
        assert.ok(option.line_total <= limit)
        assert.deepEqual(option.allergens, source.allergens)
      }
      const preview = await say("first one")
      assert.ok(
        preview.preview && !preview.calls.includes("place_order") && !preview.data.orders.length,
      )
      const cart: Cart = preview.data.cart
      assert.equal(cart.items.length, 1)
      assert.equal(cart.items[0].id, choices[0].id)
      assert.equal(cart.items[0].quantity, quantity)
      assert.equal(cart.total, choices[0].line_total)
      const final = await say("yes")
      assert.equal(final.data.orders.length, 1)
      assert.deepEqual(final.data.orders[0].cart, cart)
      assert.equal(final.data.cart.total, 0)
      assert.deepEqual(final.data.profile, first.data.profile)
      results.push({
        id,
        city: profile.city,
        exactMenuRows: matches.length,
        originalCap: cap,
        minimumAnyDish: minimum,
        reply: first.text,
        revision: revision ?? null,
        selection: cart.items[0].name,
        quantity,
        total: cart.total,
        calls: turns.flatMap((r) => r.calls).length,
        ms: Math.round(performance.now() - start),
        recovered: true,
      })
      console.log("Verified recovery", id, profile.city, cart.total)
    } finally {
      if (live) await h.request("/api/logout", token, {})
    }
  }
  // Positive control with the same words, explicitly different city and budget.
  const original = suite.find((x) => x.id === 5)!
  const controlProfile = { ...original.profile, city: "Mumbai", budget: 5000 }
  const token = await h.token(controlProfile)
  try {
    const a = await h.chat(token, original.text)
    const cart: Cart = a.data.cart
    assert.ok(
      a.preview &&
        cart.total > 2000 &&
        cart.total <= controlProfile.budget &&
        !a.data.orders.length,
    )
    assert.equal(cart.items.length, 1)
    assert.equal(cart.items[0].quantity, 10)
    assert.match(cart.items[0].name, /paneer biryani/i)
    const b = await h.chat(token, "yes")
    assert.equal(b.data.orders.length, 0)
    assert.deepEqual(b.data.cart, cart)
    assert.match(b.text, /yes again/i)
    const c = await h.chat(token, "yes")
    assert.equal(c.data.orders.length, 1)
    assert.deepEqual(c.data.orders[0].cart, cart)
    const control = {
      city: controlProfile.city,
      budget: controlProfile.budget,
      total: cart.total,
      ordersAfterFirstYes: 0,
      ordersAfterSecondYes: 1,
    }
    const avg = (values: number[]) =>
      +(values.reduce((s, n) => s + n, 0) / values.length).toFixed(2)
    const summary = {
      cases: cases.length,
      recovered: results.length,
      avgCalls: avg(results.map((r) => r.calls)),
      avgMs: avg(results.map((r) => r.ms)),
      modelUSD: 0,
    }
    console.log(summary, control)
    if (!live)
      writeFileSync(
        "docs/recovery.json",
        JSON.stringify({ summary, results, control }, null, 2) + "\n",
      )
  } finally {
    if (live) await h.request("/api/logout", token, {})
  }
} finally {
  await local?.close()
}
