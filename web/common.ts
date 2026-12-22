import type { Cart, Order, Output } from "../server/commerce"
import type { Profile } from "../server/catalog"
export type Snapshot = { profile: Profile; cart: Cart; orders: Order[]; email: string | null }
export type Choice = Output<"get_menu">["dishes"][number] & {
  venue: string
  quantity: number
  line_total: number
}
export type Message = {
  model?: { mode: string; ms?: number }
  text: string
  user?: boolean
  trace?: { name: string; args: object; summary?: string; ms?: number }[]
  choices?: Choice[]
  preview?: Cart
}
export const labels = {
  veg: "Vegetarian",
  nonveg: "Non-veg",
  jain: "Jain",
  eggetarian: "Eggetarian",
}
export const allCities = ["Bengaluru", "Delhi", "Mumbai", "Pune", "Chennai", "Hyderabad"]
export const allergies = ["peanut", "tree_nut", "dairy", "soy", "gluten", "shellfish", "egg"]
export const hour = Number(
  new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata",
  }).format(new Date()),
)
export const meal =
  hour < 5
    ? "late-night snack"
    : hour < 11
      ? "breakfast"
      : hour < 16
        ? "lunch"
        : hour < 19
          ? "evening snack"
          : "dinner"
export async function api<T = unknown>(
  path: string,
  data?: unknown,
  method = data ? "POST" : "GET",
): Promise<T> {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })
  if (!r.ok)
    throw Error((await r.json().catch(() => null))?.error ?? "Please try again in a moment.")
  return r.json()
}
export async function chat(
  message: string,
  update: (msg: Message) => void,
  done: (s: Snapshot) => void,
  localOnly: boolean,
) {
  const result = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, localOnly }),
  })
  if (!result.ok || !result.body) throw Error("Couldn’t send. Please try again.")
  const reader = result.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = "",
    complete = false
  const msg: Message = { text: "", trace: [] }
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += chunk.value
    const parts = buffer.split("\n\n")
    buffer = parts.pop()!
    for (const part of parts) {
      const [name, data] = part.split("\n")
      const value = JSON.parse(data.slice(6))
      switch (name.slice(7)) {
        case "model":
          msg.model = value
          break
        case "call":
          msg.trace!.push(value)
          break
        case "result":
          Object.assign(msg.trace!.at(-1)!, value)
          break
        case "delta":
          msg.text += value
          break
        case "preview":
          msg.preview = value
          break
        case "choices":
          msg.choices = value
          break
        case "done":
          done(value)
          complete = true
          break
        case "failure":
          throw Error(value)
      }
      update({ ...msg })
    }
  }
  if (!complete) throw Error("Connection interrupted. Check your cart and orders before retrying.")
  return msg.text
}
type Recognition = {
  lang: string
  start: () => void
  onend: () => void
  onresult: (e: { results: { transcript: string }[][] }) => void
  onerror: () => void
}
export function listen(
  onText: (s: string) => void,
  active: (b: boolean) => void,
  error: (s: string) => void,
) {
  const platform = window as unknown as {
    SpeechRecognition?: new () => Recognition
    webkitSpeechRecognition?: new () => Recognition
  }
  const Speech = platform.SpeechRecognition ?? platform.webkitSpeechRecognition
  if (!Speech) return error("Voice input isn’t supported in this browser. Try Chrome.")
  const input = new Speech()
  input.lang = "en-IN"
  input.onresult = (e) => onText(e.results[0][0].transcript)
  input.onend = () => active(false)
  input.onerror = () => error("Couldn’t hear you. Check your microphone permissions.")
  active(true)
  input.start()
}
