import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { harness } from "./harness.ts"

process.env.GENIE_LLM = "local"
const h = await harness()
process.env.PUBLIC_ORIGIN = h.base
const browser = await chromium.launch().catch(async (e) => {
  await h.close()
  throw e
})
try {
  const host = await browser.newContext({ viewport: { width: 1366, height: 850 } })
  const page = await host.newPage()
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(9000)
  await page.goto(h.base)
  const send = async (text: string) => {
    await page.getByRole("textbox", { name: "Message Genie" }).fill(text)
    await page.getByRole("button", { name: "Send message" }).click()
    await page.getByRole("button", { name: "Yes, place order" }).waitFor()
  }
  await send("order a dosa, no peanuts")
  const trace = page.locator("details.trace")
  await trace.locator("summary").click()
  const body = await trace.innerText()
  assert.doesNotMatch(body, /\[object Object\]|confirmation_id/)
  assert.match(body, /constraints\.exclude_allergens = peanut/)
  assert.match(body, /preview_order/)
  await page.setViewportSize({ width: 360, height: 720 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1366, height: 850 })
  await trace.locator("summary").click()
  const plus = page.getByRole("button", { name: /Add one .*Dosa/ })
  const minus = page.getByRole("button", { name: /Remove one .*Dosa/ })
  await plus.click()
  const warning = page.getByRole("alert").filter({ hasText: /budget/i })
  await warning.waitFor()
  await minus.click()
  await page.getByText("Your cart is empty").waitFor()
  await warning.waitFor({ state: "detached" })
  assert.equal(await page.getByRole("button", { name: "Yes, place order" }).count(), 0)

  // A successful update in another tab should also dismiss the old warning.
  await send("order a dosa, no peanuts")
  await plus.click()
  await warning.waitFor()
  const second = await host.newPage()
  await second.goto(h.base)
  await second.getByRole("button", { name: /Remove one .*Dosa/ }).click()
  await page.getByText("Your cart is empty").waitFor()
  await warning.waitFor({ state: "detached" })
  await second.close()

  // A separate guest session joins from the actual link, without host cookies.
  await send("order D0023")
  await page.getByRole("button", { name: "Invite friends" }).click()
  const invitation = await page.locator("input[readonly]").inputValue()
  const friend = await browser.newPage()
  await friend.goto(invitation)
  const rice = friend.getByRole("button", { name: /Lemon Rice \(Combo\)/ })
  await rice.click()
  await friend.getByText(/Added Lemon Rice/).waitFor()
  await page.getByRole("button", { name: "Revoke invitation" }).click()
  await page.getByRole("heading", { name: /Your cart 2/ }).waitFor()
  assert.equal(await page.getByRole("button", { name: "Yes, place order" }).count(), 0)
  await rice.click()
  await friend.getByText(/invitation has expired/).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    "Cart UI passed: nested constraints, mobile layout, budget error, direct and cross-tab recovery, stale preview removal, guest invitation and revocation.",
  )
} finally {
  await browser.close()
  await h.close()
}
