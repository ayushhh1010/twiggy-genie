import assert from "node:assert/strict"
import { test } from "node:test"
import { mealAt, traceArguments } from "../web/common.ts"

test("nested tool constraints and basket lines stay readable without exposing approvals", () => {
  const args = traceArguments({
    constraints: { max_price: 299, veg: true, exclude_allergens: ["peanut", "tree_nut"] },
    additional_items: [{ dish_id: "D0001", quantity: 2 }],
    private: { confirmation_id: "sensitive", token: "sensitive" },
  })
  assert.match(args, /constraints\.max_price = 299/)
  assert.match(args, /constraints\.exclude_allergens = peanut, tree_nut/)
  assert.match(args, /additional_items\[0\]\.quantity = 2/)
  assert.doesNotMatch(args, /sensitive|confirmation_id|token|\[object Object\]/)
})
test("meal prompts follow India time at each boundary regardless of browser timezone", () => {
  for (const [time, name] of [
    ["04:59", "late-night snack"],
    ["05:00", "breakfast"],
    ["10:59", "breakfast"],
    ["11:00", "lunch"],
    ["15:59", "lunch"],
    ["16:00", "evening snack"],
    ["18:59", "evening snack"],
    ["19:00", "dinner"],
    ["23:59", "dinner"],
    ["00:00", "late-night snack"],
  ])
    assert.equal(mealAt(new Date("2026-12-25T" + time + ":00+05:30")), name)
})
