import { dishes, restaurants } from "./catalog.ts"

// Local TF-IDF nearest-neighbour retrieval. A match can suggest a search,
// never authorize a cart edit, change a constraint or confirm an order.
type Hint = { query?: string; cuisine?: string; min_spice?: number; max_spice?: number }
const examples: [Hint, string][] = [
  [
    { cuisine: "Desserts" },
    "sweet tooth sugary sugar fix mithai meetha kuch mitha dessert treats pudding",
  ],
  [
    { cuisine: "Street Food" },
    "street food roadside snack chaat chatpata crunchy crispy tangy chaat chatpati snacks",
  ],
  [
    { cuisine: "Healthy" },
    "wholesome nutritious low calorie calories fitness protein light healthy nutritious greens",
  ],
  [{ cuisine: "Chinese" }, "asian indo chinese chinese wok tossed noodles chinese takeaway"],
  [{ cuisine: "North Indian" }, "punjabi dhaba north indian creamy gravy rich curry"],
  [{ cuisine: "South Indian" }, "south indian tiffin breakfast sambhar chutney south indian"],
  [{ query: "khichdi" }, "comfort food homestyle ghar ka khana ghar jaisa comforting khichdi"],
  [{ query: "salad" }, "fresh greens salads salad bowl leafy vegetables"],
  [{ query: "biryani" }, "fragrant rice biriyani biryani biryanee dum biryani biriyani"],
  [{ min_spice: 4 }, "fiery extra hot burning heat tikha mirchi tez mirch hot masala"],
  [{ max_spice: 1 }, "gentle bland no heat not hot plain mild stomach soothing"],
]
const indexed: [Hint, string][] = [
  ...examples,
  ...[...new Set(dishes.map((d) => d.name.split(" (")[0]))].map((name): [Hint, string] => [
    { query: name },
    name,
  ]),
  ...[...new Set(restaurants.map((r) => r.cuisine))].map((cuisine): [Hint, string] => [
    { cuisine },
    cuisine,
  ]),
]
function terms(s: string) {
  const a: string[] = []
  for (const w of s.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
    if (
      /^(the|for|please|can|some|want|like|really|mood|would|need|food|order|suggest|craving|looking|something|bring|with|from|this|that|kuch|mujhe)$/.test(
        w,
      )
    )
      continue
    a.push(w, w)
    const padded = " " + w + " "
    for (let i = 0; i + 3 <= padded.length; i++) a.push("#" + padded.slice(i, i + 3))
  }
  return a
}
const frequency = new Map<string, number>()
for (const [, text] of indexed)
  for (const term of new Set(terms(text))) frequency.set(term, (frequency.get(term) ?? 0) + 1)
function vector(s: string) {
  const values = new Map<string, number>()
  for (const t of terms(s)) values.set(t, (values.get(t) ?? 0) + 1)
  let norm = 0
  for (const [t, count] of values) {
    const w = (1 + Math.log(count)) * Math.log((indexed.length + 1) / (1 + (frequency.get(t) ?? 0)))
    values.set(t, w)
    norm += w * w
  }
  if (norm) for (const [t, w] of values) values.set(t, w / Math.sqrt(norm))
  return values
}
const rows = indexed.map(([hint, s]) => ({ hint, vec: vector(s) }))
export function retrieve(s: string) {
  const query = vector(s)
  let best: Hint | undefined,
    threshold = 0.24
  for (const { vec, hint } of rows) {
    let similarity = 0
    for (const [t, v] of query) similarity += v * (vec.get(t) ?? 0)
    if (similarity > threshold) {
      threshold = similarity
      best = hint
    }
  }
  return best
}
