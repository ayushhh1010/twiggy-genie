import type { Filters } from "./catalog.ts"
import type { Call } from "./mcp.ts"

export type Selection = { dish_id: string; quantity: number }

// Find a complete basket before changing any line. Each menu has 25 dishes.
// The cheapest eligible match per clause minimizes the total at a venue.
export async function findBasket(
  call: Call,
  parts: { query: string; quantity: number }[],
  filters: Filters,
  available: number,
  venue?: string,
) {
  if (available <= 0) return
  const criteria = { ...filters, cuisine: undefined, query: undefined, max_price: available }
  const { restaurants } = await call("search_restaurants", {
    ...criteria,
    ...(parts[0].query === "desserts" ? { cuisine: "desserts" } : { query: parts[0].query }),
  })
  for (const r of restaurants) {
    if (venue && r.id !== venue) continue
    const { dishes } = await call("get_menu", { ...criteria, restaurant_id: r.id })
    dishes.sort((a, b) => a.price - b.price || b.rating - a.rating)
    const result: Selection[] = []
    let total = 0
    for (const { query, quantity } of parts) {
      const item = dishes.find((d) =>
        query === "desserts"
          ? r.cuisine.toLowerCase() === "desserts"
          : d.id.toLowerCase() === query || d.name.toLowerCase().includes(query),
      )
      if (!item) break
      total += item.price * quantity
      result.push({ dish_id: item.id, quantity })
    }
    if (total <= available && result.length === parts.length) return result
  }
}
