import { dishes, restaurants, allergens, type Filters, Rule, spicyLevel } from "./catalog.ts"

const quantities: Record<string, number> = {
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
}
const names = [...new Set(dishes.map((d) => d.name.toLowerCase().split(" (")[0]))].sort(
  (a, b) => b.length - a.length,
)
const cuisines = [...new Set(restaurants.map((r) => r.cuisine.toLowerCase()))]
const words =
  /\b(biryani|dosa|pav|paneer|prawn|mutton|chicken|noodles?|rice|salad|brownie|chocolate|idli|vada|khichdi|egg|fish|paratha|dal|chole|roll|chaat|thali|puri|jamun|manchurian|crab|upma|custard|chikki|sambar|tikka|fried rice)\b/
function normalize(text: string) {
  const s = text
    .toLowerCase()
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/\b(peanut|nut|soy|gluten|egg|dairy|milk|lactose|shellfish)free\b/g, "$1-free")
    .replace(/(\d),(\d{3})/g, "$1$2")
    .replace(/biryanis/g, "biryani")
    .replace(/dosas/g, "dosa")
    .replace(/\bidlis\b/g, "idli")
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ek|do|teen)\s+(?:hundred|sau)\b/g,
      (_, n) => String(100 * quantities[n]),
    )
    .replace(/\b(\d+)\s*(?:rupaye|rupees|rs\.?)?\s*(?:ke neeche|se kam)\b/g, "under $1")
    .replace(/\btwenty[- ]five minutes/g, "25 minutes")
    .replace(/\bthirty minutes/g, "30 minutes")
    .replace(/\b(?:masala dose|masala dosai)\b/g, "masala dosa")
    .replace(
      /\b(?:do|teen) (?=masala|dosa|biryani|paneer|idli|plate)/g,
      (n) => String(quantities[n.trim()]) + " ",
    )
    .replace(/\b(?:a kick|extra hot|mirch wala)\b/g, "spicy")
    .replace(/\b(?:rupees?|inr|rs)\b\.?/g, "₹")
    .replace(/bangalore/g, "bengaluru")
  return s
}

const allergyNames: Record<(typeof allergens)[number], string> = {
  peanut: "peanuts?|groundnuts?|moongfali",
  tree_nut: "tree[-_ ]?nuts?|almonds?|cashews?|walnuts?|pistachios?|hazelnuts?",
  dairy: "dairy|milk|lactose",
  gluten: "gluten|wheat",
  egg: "eggs?",
  soy: "soya?|soybeans?",
  shellfish: "shellfish|prawns?|shrimps?|crabs?",
}
const allergyCue =
  /\b(?:allergic|allergies|allergy|intolerant|intolerance|sensitive|sensitivity)(?:\s+to)?\b|\b(?:can(?:not|'t|t| not)|must(?:n't| not)|should(?:n't| not)|don'?t|do not)\s+(?:have|eat|consume|tolerate|drink|take|digest)\b|\b(?:get|feel) (?:sick|ill|unwell) (?:from|after (?:eating|drinking)|with)\b/
const reaction =
  /\b(?:makes? me (?:feel )?(?:sick|ill|unwell|nauseous)|upsets? my stomach|gives? me (?:hives|a rash|an allergic reaction))\b/
const exclusionCue =
  /\b(?:no(?! more than)|without|bina|avoid|skip|omit|leave out|free from|exclude|don'?t want)\b/

// Validate every member of an explicit allergy list. A supported term anywhere
// in the sentence is not evidence that the entire list can be checked.
function dietaryExclusions(s: string) {
  const avoid = new Set<(typeof allergens)[number]>()
  let masked = s.replaceAll("@", " ")
  for (const a of allergens) {
    const name = new RegExp("\\b(?:" + allergyNames[a] + ")\\b", "g")
    for (const match of s.matchAll(name)) {
      const before = s.slice(0, match.index)
      const after = s.slice(match.index + match[0].length)
      if (
        allergyCue.test(before) ||
        reaction.test(after.split(/[.!?;\n]/, 1)[0]) ||
        /^[^.!?;]*?\b(?:allerg(?:y|ies)|intoleran(?:ce|t)|sensitivity)\b(?!\s+(?:to|are|is)\b)/.test(
          after,
        ) ||
        exclusionCue.test(before) ||
        /^[- ]?(?:free|nahi)\b/.test(after)
      )
        avoid.add(a)
    }
    masked = masked.replace(name, "@")
  }
  if (/\bnuts?\b/.test(s)) {
    avoid.add("tree_nut")
    avoid.add("peanut")
    masked = masked.replace(/\bnuts?\b/g, "@")
  }
  masked = masked.replace(/@\s+(?:products?|ingredients?)\b/g, "@")
  let unknown = /\ballerg/.test(s) && !avoid.size
  for (const clause of masked.split(/[.!?;\n]/)) {
    // Check the subject of a reaction as a whole. Recognizing milk must not
    // make "milk and kiwi make me sick" appear fully verifiable.
    const symptom = clause.match(reaction)
    if (symptom) {
      const subject = clause
        .slice(0, symptom.index)
        .trim()
        .replace(/^(?:please )?(?:order|find|show|get|add)\b[^,]*,\s*/, "")
      const rest = clause.slice(symptom.index! + symptom[0].length)
      if (
        !subject.includes("@") ||
        subject.replace(/@|[\s,+/&]|\b(?:and|or|also|any|all|even|actually)\b/g, "") ||
        /\b(?:so (?:do|does)|as (?:do|does)|also|too|and|or)\b/.test(rest)
      )
        unknown = true
    }
    for (const cue of clause.matchAll(new RegExp(allergyCue, "g"))) {
      const before = clause.slice(0, cue.index).trim()
      const after = clause.slice(cue.index + cue[0].length).trim()
      // Suffix form, e.g. "a kiwi and peanut allergy".
      if (/@$/.test(before) && !/\bto$/.test(cue[0])) {
        if (/[a-z]+\s*(?:,|\band\b|\bor\b|&|\/)\s*@(?:[\s,@/&]|and|or)*$/.test(before))
          unknown = true
        if (!after || /^(?:please|thanks|and allergic|,?\s*(?:order|find|show))\b/.test(after))
          continue
      }
      const list = after
        .replace(
          /^(?:(?:are|is)\b\s*)?(?:[:=-]\s*)?(?:any |the |anything containing |foods? with )?/,
          "",
        )
        .split(
          /(?:,|\band\b)?\s*\b(?:please|thanks|order|find|show|suggest|recommend|under|within|i|i'm|my|budget|allergic)\b/,
        )[0]
      if (!list.includes("@") || list.replace(/@|[\s,+/&]|(?:and|or|also)\b/g, "")) unknown = true
    }
  }
  return { avoid: allergens.filter((a) => avoid.has(a)), unknown }
}

// Normalize only the copy used to extract prices. "Only two dosas" is a
// quantity, while "only spend two hundred" is a ceiling on the whole cart.
function spendingLimits(s: string) {
  return s
    .replace(/\s+/g, " ")
    .replace(
      /\b(?:do not|don'?t|cannot|can'?t|can not|won'?t|never|must not|should not|shouldn'?t) (?:(?:spend|pay|go|cost) (?:any )?(?:more than|over|above|beyond)|exceed|go past)\b/g,
      "budget",
    )
    .replace(/\b(?:nothing|not) (?:over|above|more than)\b/g, "budget")
    .replace(
      /\b(?:budget|limit|cap) (?:is now|is only|is just|has changed to|has dropped to|now is|now|is down to)\b/g,
      "budget",
    )
    .replace(
      /\b(\d+) (?:is|as) (?:my |our |the )?(?:new |spending |absolute )?(?:limit|budget|cap)\b/g,
      "$1 max",
    )
    .replace(
      /\b(?:only have|have only|have just|have) (?=₹?\s*\d+\s+(?:left|remaining|to spend|for (?:food|the order|this meal))\b)/g,
      "budget ",
    )
    .replace(
      /\b(?:max(?:imum)? spend|spending limit|spend|afford|pay)(?: (?:only|just|up to|at most|no more than))?\b/g,
      "budget",
    )
}

// Extract safety constraints even when the rest of the utterance is unsupported.
export function restrictions(text: string) {
  const s = normalize(text)
  const filters: Filters = {}
  const amounts = spendingLimits(s).matchAll(
    /(?:\b(?:under|below|less than|within|up to|no more than|at most|(?:max(?:imum)?\s+)?(?:total\s+)?(?:budget|total|limit|cap)|max(?:imum)?)\b(?:\s+(?:is|of|to|at))?\s*[:=]?\s*₹?\s*|₹\s*)(\d+)\b(?!\s*(?:min|hours?|hrs?))|\b(\d+)\s*(?:₹|ke andar|max(?:imum)?\b)/g,
  )
  for (const match of amounts) {
    const amount = Number(match[1] ?? match[2]) - (/under|below|less than/.test(match[0]) ? 1 : 0)
    filters.max_price = Math.max(0, Math.min(filters.max_price ?? 100000, amount))
  }
  for (const eta of s.matchAll(/(?:(under|below|less than)\s*)?(\d+)\s*min/g)) {
    const minutes = Number(eta[2]) - (eta[1] ? 1 : 0)
    filters.max_eta_minutes = Math.max(
      0,
      Math.min(filters.max_eta_minutes ?? Number.MAX_SAFE_INTEGER, minutes),
    )
  }
  if (/half an hour/.test(s))
    filters.max_eta_minutes = Math.min(30, filters.max_eta_minutes ?? Infinity)
  if (/\bjain\b/.test(s)) filters.diet = "jain"
  else if (/eggetarian/.test(s)) filters.diet = "eggetarian"
  else if (!/non.?veg/.test(s) && /\b(veg|vegetarian|pure veg|shakahari|vegan)\b/.test(s))
    filters.veg = true
  const { avoid, unknown: unknownAllergy } = dietaryExclusions(s)
  if (avoid.length) filters.exclude_allergens = avoid
  const unsupported =
    /\b(vegan|veganism|halal|kosher|sugar.free|diabetic|lactose intolerance|sesame|mustard|celery|lupin|sulphite)\b/.test(
      s,
    )
  const unclearBudget =
    filters.max_price == null &&
    /\b(?:(?:my |our |the )?(?:new |revised )?(?:budget|spending limit) (?:is|has|now|changed|dropped|reduced)|(?:reduce|lower|change|cut|revise) (?:my |our |the )?budget|(?:is|that's) (?:my |our )(?:new )?(?:budget|spending limit))\b/.test(
      s,
    )
  return { s, filters, unsupported, unknownAllergy, unclearBudget }
}
export function parse(text: string) {
  const { s, filters, unsupported, unknownAllergy } = restrictions(text)
  if (unsupported)
    throw new Rule(
      "I can’t verify that dietary requirement from these menus. Which other dish would you like to check?",
    )
  if (/\b(don't|do not|dont|never) (add|order|place|buy)|\bjust (looking|browsing)\b/.test(s))
    throw new Rule("I won’t change your cart. Would you like to browse the menu?")
  const rating =
    s.match(/(\d(?:\.\d)?)\s*(?:\+|stars?|rated)/) ??
    s.match(/rat(?:ed|ing)\s*(?:above|over|at least)?\s*(\d(?:\.\d)?)/)
  if (rating) filters.min_rating = +rating[1]
  const mild =
    /mild|not spicy|less spicy|no spice|kam teekha|non.spicy|not too spicy|not hot|no heat/.test(s)
  if (mild) filters.max_spice = 2
  else if (/spicy|hot and|teekha|teekhi|t[i]+kha|masaledar/.test(s)) filters.min_spice = spicyLevel
  if (unknownAllergy)
    throw new Rule(
      "Which allergen should I exclude? I can check peanut, tree nut, dairy, soy, egg, gluten and shellfish.",
    )
  const restaurant = restaurants.find(
    (r) =>
      new RegExp("\\b" + r.name.toLowerCase() + "\\b").test(s) ||
      new RegExp("\\b" + r.id + "\\b", "i").test(s),
  )
  const specified = s.match(/\bfrom ([a-z ]+ \d+)\b/)
  if (specified && !restaurant)
    throw new Rule("I couldn’t find " + specified[1] + ". Which restaurant should I look for?")
  const food = s
    .replace(restaurant?.name.toLowerCase() ?? "", "")
    .replace(
      /(?:no|without|avoid|bina|skip|omit|exclude|leave out) (?:egg|prawn|crab)s?|egg[- ]?free/g,
      "",
    )
    .replace(/eggetarian/g, "")
  const cuisine =
    cuisines.find((c) => food.includes(c)) ??
    (/dessert|sweet|meetha/.test(food) ? "desserts" : undefined)
  if (cuisine) filters.cuisine = cuisine
  const exact = names.find((n) => food.includes(n))
  const term = food.match(/\bd\d{4}\b/)?.[0] ?? exact ?? food.match(words)?.[0]
  if (term && term !== cuisine) filters.query = term
  if (term === "biryani") delete filters.cuisine
  if (
    /pizza|burger|sushi|sandwich|momos?|pasta|tacos?|vegan|keto|sesame|mustard|celery|lupin|sulphite/.test(
      food,
    )
  )
    throw new Rule("I can’t verify that request with this menu. What else would you like?")
  const count =
    food.match(
      /\b(?:for|make (?:that|it)|quantity|order|add|get me|send|want|give me)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|teen)\b(?!\s*(?:min|₹))/,
    )?.[1] ??
    food.match(
      /^(?:bhai |please )?(one|two|three|four|five|ten|ek|do|teen|\d+)\s+(?!min|₹|ke andar)/,
    )?.[1]
  const quantity = count ? (quantities[count] ?? Number(count)) : undefined
  return {
    s,
    filters,
    restaurant,
    quantity,
    light: /\blight\b|halka|healthy/.test(s),
    specific: !!(
      term ||
      cuisine ||
      restaurant ||
      Object.keys(filters).length ||
      /lunch|dinner|breakfast|snack|recommend|surprise|hungry|bhookh|khana|quick meal|fast meal/.test(
        s,
      )
    ),
  }
}

// Split only when separate clauses actually name foods. "Spicy and under 300"
// is a single request. Always parse the full utterance first for exclusions.
export function dishesRequested(s: string) {
  const tokens = s.split(/\s*(\b(?:and|or|aur|ya|plus)\b|[,+])\s*/)
  if (tokens.length === 1) return
  const parts: { query: string; quantity: number }[] = []
  let choice = false
  for (let i = 0; i < tokens.length; i += 2) {
    const clause = tokens[i].trim()
    if (!clause || /^(?:no|without|avoid|exclude|allergic to)\b/.test(clause)) continue
    const { filters, quantity } = parse(clause)
    const query = filters.query ?? (filters.cuisine === "desserts" ? "desserts" : undefined)
    if (!query) continue
    if (parts.length && /^(?:or|ya)$/.test(tokens[i - 1])) choice = true
    parts.push({ query, quantity: quantity ?? 1 })
  }
  return parts.length > 1 ? { parts, choice } : undefined
}
