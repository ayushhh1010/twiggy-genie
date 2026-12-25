import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { harness, testClient } from "../scripts/harness.ts"
import { restrictions } from "../server/intent.ts"
import type { Cart } from "../server/commerce.ts"

let h: Awaited<ReturnType<typeof harness>>
const profile = { city: "Bengaluru", diet: "veg", budget: 500, allergens: [] }
before(async () => {
  process.env.GENIE_LLM = "local"
  h = await harness()
})
after(async () => {
  await h.close()
})
const tool = async (t: string, name: string, args = {}) =>
  (await h.request("/api/tools/" + name, t, args)).json()

test("spending ceilings handle word order, negation and currency without treating time or quantity as a cap", () => {
  for (const text of [
    "I can spend only 300",
    "I can only spend 300",
    "do not spend more than 300",
    "don't spend over three hundred",
    "I can't spend above 300",
    "please don't go over 300",
    "I only have 300 to spend",
    "I can afford just 300",
    "spend no more than 300",
    "my maximum spend is 300",
    "I can spend up to 300",
    "do not exceed 300",
  ])
    assert.equal(restrictions(text).filters.max_price, 300, text)
  assert.equal(restrictions("under 400 but spend only 300").filters.max_price, 300)
  assert.equal(restrictions("spend less than 300").filters.max_price, 299)
  assert.equal(restrictions("spend only 2,000").filters.max_price, 2000)
  for (const text of [
    "I only have 30 minutes",
    "only 2 dosas",
    "make it two",
    "I can wait only 25 min",
    "rating above 4",
    "I have 3 friends",
  ])
    assert.equal(restrictions(text).filters.max_price, undefined, text)
})

test("late spending cap blocks stale approval, fresh preview, repeated yes and group additions", async () => {
  for (const msg of ["I can spend only 300", "do not spend more than 300"]) {
    for (const localOnly of [true, false]) {
      const t = await h.token(profile)
      const chat = (text: string) => testClient(h.base, localOnly).chat(t, text)
      assert.equal((await chat("order paneer")).data.cart.total, 409)
      const pin = await tool(t, "preview_order")
      const { key } = await (await h.request("/api/share", t, {})).json()
      const r = await chat(msg)
      assert.equal(r.data.cart.limits?.max_price, 300, msg)
      assert.ok(!r.model && !r.preview && r.data.cart.blocked_reason)
      assert.match(r.text, /₹300/)
      await assert.rejects(tool(t, "place_order", { confirmation_id: pin.confirmation_id }))
      await assert.rejects(tool(t, "preview_order"), /limit/)
      await assert.rejects(
        h.request("/api/group", await h.token(profile), { key, dish_id: pin.items[0].id }),
      )
      for (const reply of ["yes", "yes", "review cart", "yes"]) {
        const next = await chat(reply)
        assert.ok(!next.data.orders.length && !next.preview && !next.calls.includes("place_order"))
      }
      await h.request("/api/conversation", t, undefined, "DELETE")
      await assert.rejects(tool(t, "preview_order"), /limit/)
      assert.equal((await tool(t, "view_cart")).limits.max_price, 300)
    }
  }
})

test("milder paneer stays paneer, respects quantity and revokes the earlier approval", async () => {
  for (const qty of [1, 2]) {
    const t = await h.token({ ...profile, budget: 1000 })
    await h.chat(t, "order paneer")
    if (qty === 2) await h.chat(t, "make it two")
    const before = await tool(t, "preview_order")
    const swap = await h.chat(t, "swap the paneer for something less spicy")
    const item = swap.data.cart.items[0]
    assert.match(item.name, /Paneer Butter Masala/i)
    assert.ok(
      swap.preview && item.spice_level < before.items[0].spice_level && !swap.data.orders.length,
    )
    assert.equal(item.quantity, qty)
    assert.equal(swap.data.cart.items.length, 1)
    await assert.rejects(tool(t, "place_order", { confirmation_id: before.confirmation_id }))
    assert.equal((await h.chat(t, "yes")).data.orders.length, 1)
  }
})

test("milder swap repairs a blocked cart without losing its ceiling or auto-confirming", async () => {
  const t = await h.token(profile)
  const before = await h.chat(t, "order paneer")
  const blocked = await h.chat(t, "I can spend only 300")
  assert.ok(blocked.data.cart.blocked_reason)
  const repaired = await h.chat(t, "swap the paneer for something less spicy")
  const item = repaired.data.cart.items[0]
  assert.match(item.name, /Paneer Butter Masala/i)
  assert.ok(item.spice_level < before.data.cart.items[0].spice_level)
  assert.equal(repaired.data.cart.limits.max_price, 300)
  assert.ok(repaired.preview && !repaired.data.orders.length && repaired.data.cart.total <= 300)
  const switched = await h.chat(t, "swap the paneer for a dosa")
  assert.ok(switched.preview && switched.data.cart.total <= 300)
  assert.match(switched.data.cart.items[0].name, /dosa/i)
})

test("when a milder comparable dish is unsafe, ask before any switch and retain restrictions", async () => {
  const t = await h.token(profile)
  const a = await h.chat(t, "order paneer")
  const r = await h.chat(t, "swap the paneer for something less spicy, no dairy")
  assert.ok(!r.preview && !r.calls.includes("add_to_cart"))
  assert.equal(r.data.cart.items[0].id, a.data.cart.items[0].id)
  assert.ok(r.data.cart.blocked_reason)
  assert.equal(r.text.match(/\?/g)?.length, 1)
  assert.ok(r.choices?.length)
  for (const option of r.choices as Cart["items"]) {
    assert.ok(
      !option.allergens.includes("dairy") && option.spice_level < a.data.cart.items[0].spice_level,
    )
    assert.doesNotMatch(option.name, /rasmalai|custard|chikki|jamun|brownie/i)
  }
  const yes = await h.chat(t, "yes")
  assert.ok(!yes.preview && !yes.data.orders.length)
  const selected = await h.chat(t, "first one")
  assert.ok(selected.preview && !selected.data.orders.length)
  assert.equal(selected.data.cart.items.length, 1)
  assert.equal(selected.data.cart.items[0].id, r.choices[0].id)
  assert.ok(!selected.data.cart.blocked_reason)
})
