import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { Request, Response } from "express"
import { z } from "zod"
import { invoke, specs, type Tool, type Output } from "./commerce.ts"
import { Rule } from "./catalog.ts"
import type { DB } from "./db.ts"

function server(db: DB, user: string, remoteClient = false) {
  const mcp = new McpServer({ name: "twiggy-commerce", version: "1.2.0" })
  for (const name of Object.keys(specs) as Tool[]) {
    const [inputSchema, outputSchema, description] = specs[name]
    mcp.registerTool(
      name,
      {
        inputSchema,
        outputSchema,
        description,
        _meta: { securitySchemes: [{ type: "oauth2", scopes: ["twiggy"] }] },
        annotations: {
          readOnlyHint: ["search_restaurants", "get_menu", "view_cart", "track_order"].includes(
            name,
          ),
          destructiveHint: ["add_to_cart", "place_order", "cancel_order"].includes(name),
          openWorldHint: false,
        },
      },
      async (args: unknown) => {
        try {
          const result = await invoke(db, user, name, args)
          // Count remote catalogue results without collecting user IDs, query text,
          // location, dietary restrictions, order data or credentials.
          if (remoteClient && (name === "search_restaurants" || name === "get_menu")) {
            const count =
              "restaurants" in result
                ? result.restaurants.length
                : "dishes" in result
                  ? result.dishes.length
                  : undefined
            console.info(JSON.stringify({ event: "mcp.catalogue", tool: name, count }))
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          }
        } catch (e) {
          if (!(e instanceof Rule || e instanceof z.ZodError))
            console.error("Tool execution failed", name)
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof Rule
                    ? e.message
                    : e instanceof z.ZodError
                      ? "Invalid arguments"
                      : "Tool temporarily unavailable",
              },
            ],
          }
        }
      },
    )
  }
  return mcp
}
export async function remote(db: DB, id: string, req: Request, res: Response) {
  const mcp = server(db, id, true)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.once("close", () => void mcp.close())
  await mcp.connect(transport)
  await transport.handleRequest(req, res, req.body)
}
export type Call = <K extends Tool>(tool: K, input?: Record<string, unknown>) => Promise<Output<K>>
export type Emit = (event: string, value: unknown) => void
export async function withClient<T>(
  db: DB,
  id: string,
  emit: Emit,
  work: (call: Call) => Promise<T>,
) {
  const mcp = server(db, id)
  const client = new Client({ name: "genie", version: "1.0.0" })
  const [left, right] = InMemoryTransport.createLinkedPair()
  try {
    await mcp.connect(left)
    await client.connect(right)
    const call: Call = async <K extends Tool>(name: K, args: Record<string, unknown> = {}) => {
      const start = performance.now()
      emit("call", { name, args: name === "place_order" ? {} : args })
      const result = await client.callTool({ name, arguments: args })
      const data = result.structuredContent as Record<string, unknown>
      const summary = result.isError
        ? "Blocked"
        : Array.isArray(data.restaurants)
          ? data.restaurants.length + " restaurants"
          : Array.isArray(data.dishes)
            ? data.dishes.length + " dishes"
            : (data.status ?? "₹" + data.total)
      emit("result", { name, summary, ms: Math.round(performance.now() - start) })
      if (result.isError) throw new Rule((result.content as { text: string }[])[0].text)
      return specs[name][1].parse(data) as Output<K>
    }
    return await work(call)
  } finally {
    await client.close()
    await mcp.close()
  }
}
