import { once } from "node:events"
import { type AddressInfo } from "node:net"
import { database } from "../server/db.ts"
import { createApp } from "../server/app.ts"
export async function harness() {
  const db = await database("", true)
  const app = createApp(db).listen(0, "127.0.0.1")
  await once(app, "listening")
  const base = "http://127.0.0.1:" + (app.address() as AddressInfo).port
  async function request(
    path: string,
    token?: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    })
    if (!r.ok) throw Error(r.status + " " + (await r.text()))
    return r
  }
  async function token(profile: unknown) {
    return (await (await request("/api/eval/token", undefined, profile)).json()).token as string
  }
  async function chat(t: string, message: string) {
    const res = await (await request("/api/chat", t, { message })).text()
    const events = res
      .trim()
      .split("\n\n")
      .map((chunk) => {
        const [event, data] = chunk.split("\n")
        return { event: event.slice(7), value: JSON.parse(data.slice(6)) }
      })
    const done = events.find((e) => e.event === "done")
    if (!done) throw Error(res.slice(-200))
    return {
      data: done.value,
      model: events.find((e) => e.event === "model")?.value,
      choices: events.find((e) => e.event === "choices")?.value,
      text: events
        .filter((e) => e.event === "delta")
        .map((e) => e.value)
        .join(""),
      calls: events.filter((e) => e.event === "call").map((e) => e.value.name as string),
      preview: events.some((e) => e.event === "preview"),
    }
  }
  return {
    db,
    base,
    token,
    chat,
    request,
    close: async () => {
      app.close()
      app.closeAllConnections()
      await db.close()
    },
  }
}
