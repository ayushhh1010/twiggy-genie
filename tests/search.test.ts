import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { harness } from "../scripts/harness.ts"
import { specs, type Output } from "../server/commerce.ts"
let h: Awaited<ReturnType<typeof harness>>
const profile = { city: "Bengaluru", diet: "nonveg", allergens: [], budget: 500 }
before(async () => {
  process.env.GENIE_LLM = "local"
  h = await harness()
})
after(async () => {
  await h.close()
})
async function tool(token: string, name: string, args: object = {}) {
  return (await h.request("/api/tools/" + name, token, args)).json()
}
test("first broad MCP search leads directly to a compliant menu, cart and preview", async () => {
  const t = await h.token(profile)
  const client = new Client({ name: "first-search", version: "1.0" })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(h.base + "/mcp"), {
      requestInit: { headers: { authorization: "Bearer " + t } },
    }),
  )
  try {
    const call = async <K extends keyof typeof specs>(name: K, args = {}) => {
      const result = await client.callTool({ name, arguments: args })
      assert.ok(!result.isError, name)
      return specs[name][1].parse(result.structuredContent) as Output<K>
    }
    const limits = {
      veg: true,
      max_price: 299,
      max_eta_minutes: 30,
      exclude_allergens: ["peanut", "dairy"],
      min_spice: 4,
    }
    const { restaurants: hits } = await call("search_restaurants", limits)
    assert.deepEqual(hits.map((r) => r.best_match.id).sort(), ["D2114", "D2421"])
    const first = hits[0]
    const menu = await call("get_menu", { restaurant_id: first.id, ...limits })
    assert.deepEqual(menu.dishes[0], first.best_match)
    await call("add_to_cart", { dish_id: first.best_match.id, constraints: limits })
    const preview = await call("preview_order")
    assert.equal(preview.total, first.best_match.price)
    assert.equal(preview.items.length, 1)
    assert.ok(preview.total < 300 && preview.eta_minutes <= 30)
    assert.equal(preview.items[0].veg_type, "veg")
    assert.ok(preview.items[0].spice_level >= 4)
    assert.ok(!preview.items[0].allergens.some((a) => limits.exclude_allergens.includes(a)))
    assert.equal((await (await h.request("/api/me", t)).json()).orders.length, 0)
    const tools = (await client.listTools()).tools
    for (const name of ["search_restaurants", "get_menu"]) {
      const tool = tools.find((x) => x.name === name)!
      const properties = tool.inputSchema.properties as Record<string, { description?: string }>
      assert.match(properties.min_spice.description ?? "", /spicy.*4/i)
      assert.match(properties.query.description ?? "", /omit/i)
      assert.match(tool.description!, /min_spice/i)
    }
  } finally {
    await client.close()
  }
})
test("broad preference text is interpreted consistently by search, menu and cart", async () => {
  const t = await h.token(profile)
  const caps = {
    max_price: 299,
    max_eta_minutes: 30,
    exclude_allergens: ["peanut", "dairy"],
    min_spice: 1,
  }
  const search = async (f: object) =>
    specs.search_restaurants[1].parse(await tool(t, "search_restaurants", f)).restaurants
  for (const query of [
    "spicy vegetarian dish",
    "something spicy veg",
    "spicy vegetarian food",
    "spicy vegetarian meal",
  ]) {
    const constraints = { ...caps, query }
    const hits = await search(constraints)
    assert.deepEqual(hits.map((r) => r.best_match.id).sort(), ["D2114", "D2421"], query)
    const m = await tool(t, "get_menu", { ...constraints, restaurant_id: "R085" })
    assert.deepEqual(
      m.dishes.map((d: { id: string }) => d.id),
      ["D2114"],
    )
  }
  const weak = await search({ ...caps, veg: true })
  assert.equal(weak.length, 7)
  assert.equal(weak[0].best_match.id, "D2114")
  const dosas = await search({ ...caps, query: "spicy vegetarian dosa" })
  assert.deepEqual(
    dosas.map((r) => r.best_match.id),
    ["D2114"],
  )
  // A restaurant named Dosa Junction serves a spicy chole, not a matching dosa.
  const venue = await search({ ...caps, query: "Dosa Junction 97", min_spice: 4 })
  assert.equal(venue[0].id, "R097")
  const wrongMenu = await tool(t, "get_menu", {
    ...caps,
    restaurant_id: "R097",
    query: "spicy dosa",
  })
  assert.deepEqual(wrongMenu.dishes, [])
  assert.equal((await search({ ...caps, query: "spicy vegetarian pizza" })).length, 0)
  assert.equal((await search({ ...caps, query: "spicy vegetarian", max_spice: 2 })).length, 0)
  assert.equal((await search({ ...caps, query: "spicy vegetarian", min_spice: 5 })).length, 0)
  assert.equal((await search({ ...caps, query: "spicy vegetarian", max_price: 270 })).length, 0)
  assert.equal(
    (await search({ ...caps, query: "spicy vegetarian", max_eta_minutes: 16 })).length,
    0,
  )
  assert.equal(
    (
      await search({
        ...caps,
        query: "spicy vegetarian",
        exclude_allergens: ["peanut", "dairy", "gluten"],
      })
    ).length,
    1,
  )
  const mild = await search({ ...caps, query: "not spicy vegetarian dosa" })
  assert.ok(mild.length && mild.every((r) => r.best_match.spice_level <= 2))
  assert.equal((await search({ ...caps, query: "D2118", min_spice: 4 })).length, 0)
  assert.equal((await search({ ...caps, query: "spicy vegetarian", cuisine: "Italian" })).length, 0)
  assert.equal((await search({ ...caps, query: "spicy vegetarian", city: "Pune" })).length, 0)
  await assert.rejects(
    tool(t, "add_to_cart", {
      dish_id: "D2118",
      constraints: { ...caps, query: "spicy vegetarian" },
    }),
    /spice/i,
  )
  assert.equal((await tool(t, "view_cart")).total, 0)
})
