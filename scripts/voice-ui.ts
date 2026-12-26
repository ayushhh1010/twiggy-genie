// A real mobile-sized Chromium page and local HTTP stack. Only browser speech is simulated.
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { mkdirSync } from "node:fs"
import { harness } from "./harness.ts"

process.env.GENIE_LLM = "local"
const h = await harness()
process.env.PUBLIC_ORIGIN = h.base
const browser = await chromium.launch().catch(async (e) => {
  await h.close()
  throw e
})
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 640 },
    isMobile: true,
    hasTouch: true,
  })
  const errors: string[] = []
  page.setDefaultTimeout(6000)
  page.on("pageerror", (e) => {
    console.error(e.message)
    errors.push(e.message)
  })
  let sent = 0
  page.on("request", (req) => {
    if (req.url().endsWith("/api/chat")) sent++
  })
  await page.addInitScript({
    content: `{
    class Recognition {
      start() {
        if (sessionStorage.blocked) throw new DOMException("Blocked", "NotAllowedError")
        window.addEventListener("test-mic", (e) => {
          const [command, text] = e.detail
          if (command === "listen") this.onstart()
          else if (command === "result" || command === "partial")
            this.onresult({ results: [{ isFinal: command === "result", 0: { transcript: text } }] })
          else if (command === "end") this.onend()
          else this.onerror({ error: command })
        })
      }
      stop() {
        this.onend()
      }
      abort() {}
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Recognition, configurable: true })
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        cancel() {
          sessionStorage.cancelled = "true"
        },
        speak(line) {
          sessionStorage.read = line.text
        },
      },
    })
  }`,
  })
  await page.goto(h.base)
  const mic = page.getByRole("button", { name: "Use microphone" })
  const draft = page.getByRole("textbox", { name: "Message Genie" })
  const signal = (command: string, text = "") =>
    page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent("test-mic", { detail }))
      },
      [command, text],
    )
  const stop = page.getByRole("button", { name: "Stop listening" })
  const cancel = page.getByRole("button", { name: "Cancel voice input" })
  const send = page.getByRole("button", { name: "Send message" })
  // Speech callbacks arrive outside React's event handlers. Dispatch returning
  // does not mean the controlled textarea has committed its next value yet.
  // Require both the exact text and the right stage so an interim "yes"
  // cannot be mistaken for an editable draft.
  const expectDraft = async (value: string, recording = false) => {
    await page.waitForFunction(
      ({ value, recording }) => {
        const field = document.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Message Genie"]',
        )
        return field?.readOnly === recording && field.value === value
      },
      { value, recording },
    )
    assert.equal(await draft.inputValue(), value)
  }
  const checkDraft = async () => {
    assert.ok(
      await draft.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight >= 22),
    )
  }
  const checkLayout = async () => {
    await checkDraft()
    const box = await stop.boundingBox()
    assert.ok(
      box &&
        box.width >= 44 &&
        box.height >= 44 &&
        box.y + box.height <= page.viewportSize()!.height,
    )
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  }
  await draft.waitFor()
  await checkDraft()
  await draft.fill("order")
  await page.evaluate(() => (sessionStorage.blocked = "1"))
  await mic.tap()
  await page.getByText(/Microphone blocked/).waitFor()
  assert.ok(await mic.isEnabled())
  await page.evaluate(() => sessionStorage.removeItem("blocked"))
  await mic.tap()
  await page.getByText("Starting microphone…").waitFor()
  await signal("listen")
  await page.getByText("Listening…").waitFor()
  await signal("partial", "a spicy vegetarian meal under three hundred rupees")
  await expectDraft("a spicy vegetarian meal under three hundred rupees", true)
  assert.equal(await send.count(), 0)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  mkdirSync("tmp", { recursive: true })
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [390, 844],
    [430, 932],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height })
    await checkLayout()
    if (width === 360 || width === 390) await page.screenshot({ path: "tmp/mic-" + width + ".png" })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await cancel.tap()
  await signal("result", "yes")
  await signal("end")
  await expectDraft("order")
  for (const error of ["not-allowed", "network", "no-speech", "audio-capture"]) {
    await mic.tap()
    await signal(error)
    await page.getByRole("alert").waitFor()
    assert.ok(await mic.isEnabled())
    await expectDraft("order")
  }
  await page.getByRole("button", { name: "Read aloud off" }).tap()
  await mic.tap()
  await signal("listen")
  await signal("partial", "a dosa")
  await signal("result", "a dosa under 300")
  await stop.tap()
  await expectDraft("order a dosa under 300")
  await checkDraft()
  assert.equal(sent, 0)
  await send.tap()
  await page.getByText(/Shall I place it/).waitFor()
  await page.waitForFunction(() => sessionStorage.read?.includes("Shall I place it"))
  assert.equal(sent, 1)
  await mic.tap()
  assert.equal(await page.evaluate(() => sessionStorage.cancelled), "true")
  await signal("listen")
  await page.getByText("Listening…").waitFor()
  await signal("partial", "yes")
  await expectDraft("yes", true)
  assert.equal(await send.count(), 0)
  assert.equal(sent, 1)
  await signal("result", "yes")
  await signal("end")
  await expectDraft("yes")
  assert.ok(await send.isEnabled())
  assert.equal(sent, 1)
  await send.tap()
  await page.getByText(/Order placed!/).waitFor()
  assert.equal(sent, 2)
  assert.deepEqual(errors, [])
  console.log(
    "Voice UI passed: five viewports, blocked start, listening, interim transcript, stop, cancel, late events, errors, draft, read aloud, preview and manual confirmation.",
  )
} finally {
  await browser.close()
  await h.close()
}
