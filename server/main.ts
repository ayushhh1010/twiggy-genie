import { createApp } from "./app.ts"
import { database } from "./db.ts"
const db = await database()
const port = Number(process.env.PORT ?? 3000)
const http = createApp(db).listen(port, process.env.HOST ?? "127.0.0.1", () =>
  console.log("Twiggy Genie listening on port", port),
)
const cleanup = setInterval(
  () =>
    void db
      .run(async (q) => {
        await q("DELETE FROM sessions WHERE expires<now()")
        await q(
          "DELETE FROM accounts WHERE email IS NULL AND created_at<now()-interval '8 days' AND NOT EXISTS (SELECT 1 FROM sessions WHERE owner=accounts.id)",
        )
      })
      .catch(() => console.error("Cleanup failed")),
  3600000,
)
function stop() {
  clearInterval(cleanup)
  http.close(() => void db.close())
  setTimeout(() => http.closeAllConnections(), 3000).unref()
}
process.once("SIGTERM", stop)
process.once("SIGINT", stop)
