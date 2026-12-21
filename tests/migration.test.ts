import { test } from "node:test"
import assert from "node:assert/strict"
import { database, hash, register } from "../server/db.ts"
import { cutover, prepared } from "../server/migrate.ts"
import { invoke } from "../server/commerce.ts"

test("one-way upgrade preserves sessions and active carts, rejects merges and safely retries", async () => {
  const source = await database(process.env.TEST_SOURCE_URL ?? "", true)
  const target = await database(process.env.TEST_TARGET_URL ?? "", true)
  const db = prepared(source, target)
  try {
    const profile = { city: "Bengaluru", diet: "veg", budget: 500, allergens: [] } as const
    const token = await db.run((q) => register(q, { ...profile, allergens: [] }))
    const [{ owner }] = await db.run((q) =>
      q<{ owner: string }>("SELECT owner FROM sessions WHERE digest=$1", [hash(token)]),
    )
    await invoke(db, owner, "add_to_cart", { dish_id: "D0001", quantity: 1 })
    await target.run((q) => q("INSERT INTO oauth_clients(id,metadata) VALUES ('existing','{}')"))
    await assert.rejects(cutover(source, target), /nonempty/)
    await target.run((q) => q("DELETE FROM oauth_clients WHERE id='existing'"))
    await target.run((q) => q("UPDATE dishes SET price=123 WHERE id='D0001'"))
    await assert.rejects(cutover(source, target), /verification failed/)
    await assert.rejects(
      db.run((q) => q("SELECT 1")),
      /upgrade/,
    )
    assert.equal((await target.run((q) => q("SELECT id FROM accounts"))).length, 0)
    await target.run((q) => q("UPDATE dishes SET price=343 WHERE id='D0001'"))
    await cutover(source, target)
    await cutover(source, target)
    assert.equal(
      (
        await target.run((q) =>
          q<{ owner: string }>("SELECT owner FROM sessions WHERE digest=$1", [hash(token)]),
        )
      )[0].owner,
      owner,
    )
    assert.equal((await invoke(target, owner, "view_cart", {})).total, 343)
    const preview = await invoke(db, owner, "preview_order", {})
    await invoke(target, owner, "place_order", { confirmation_id: preview.confirmation_id })
    assert.equal((await invoke(db, owner, "view_cart", {})).total, 0)
    assert.equal((await source.run((q) => q("SELECT id FROM orders"))).length, 0)
  } finally {
    await db.close()
  }
})
