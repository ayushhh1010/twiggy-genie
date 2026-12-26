import { useState, useEffect, useRef, useCallback } from "react"
import { createRoot } from "react-dom/client"
import {
  MapPin,
  ChevronDown,
  ShoppingBag,
  ReceiptText,
  UserRound,
  Mic,
  Square,
  ArrowUp,
  ArrowUpRight,
  ShieldCheck,
  Leaf,
  SlidersHorizontal,
  Wallet,
  ShieldMinus,
  Volume2,
  VolumeX,
  Plus,
  Minus,
  Trash2,
  Users,
  Clock3,
  Check,
  SquarePen,
  ChevronRight,
  Utensils,
  Activity,
  Truck,
  X,
  Copy,
} from "lucide-react"
import "@fontsource-variable/dm-sans"
import "@fontsource-variable/bricolage-grotesque"
import "./style.css"
import { Dialog, ProfileForm, AccountForm } from "./forms"
import { api, chat, labels, mealAt, traceArguments, type Snapshot, type Message } from "./common"
import { useVoice } from "./voice"
import type { Output, Order } from "../server/commerce"

const groupKey = new URLSearchParams(location.hash.slice(1)).get("join")
const titles = {
  profile: "Preferences",
  orders: "My orders",
  login: "Sign in",
  signup: "Create account",
  account: "My account",
  share: "Group order",
  join: "Join a group order",
  clear: "Clear your cart?",
  cart: "Your cart",
  new: "Start a new chat?",
}
type Panel = keyof typeof titles
const status = (o: Order) => o.status.replaceAll("_", " ").toLowerCase()
const art = (kind: string) => <span className={"art " + kind} aria-hidden="true" />
const money = (n: number) => "₹" + n.toLocaleString("en-IN")

function App() {
  const [me, setMe] = useState<Snapshot>()
  const [panel, setPanel] = useState<Panel>()
  const [feedback, setFeedback] = useState<{ text: string; cartVersion?: number }>({ text: "" })
  const notice = useCallback((text: string) => setFeedback({ text }), [])
  // Cart failures describe one specific version. A local edit or an SSE
  // update can supersede it without dismissing unrelated voice/form errors.
  const error =
    feedback.cartVersion === undefined || feedback.cartVersion === me?.cart.version
      ? feedback.text
      : ""
  const [input, setInput] = useState("")
  const [localOnly, setLocalOnly] = useState(() => localStorage.getItem("twiggy-local") === "true")
  const [messages, setMessages] = useState<Message[]>([])
  const [sending, busy] = useState(false)
  const voice = useVoice(setInput, notice)
  const [group, setGroup] = useState<Output<"get_menu">>()
  const [link, setLink] = useState("")
  const [access, setAccess] = useState("")
  const [copied, setCopied] = useState(false)
  const feed = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = el.scrollHeight + "px"
    if (voice.stage) el.scrollTop = el.scrollHeight
  }, [input, voice.transcript, voice.stage])
  const fail = (e: Error) => notice(e.message)
  function show(name?: Panel) {
    voice.reset()
    notice("")
    setAccess("")
    setPanel(name)
  }
  const close = () => {
    if (panel === "join") history.replaceState(null, "", location.pathname)
    show()
  }
  const refresh = async () => setMe(await api<Snapshot>("me"))
  useEffect(() => {
    let events: EventSource
    async function init() {
      const r = await fetch("/api/me")
      if (r.status === 401) await api("guest", {})
      await refresh()
      events = new EventSource("/api/events")
      events.addEventListener("update", (e) => setMe(JSON.parse(e.data)))
      if (groupKey) {
        show("join")
        setGroup(await api("group", { key: groupKey }))
      }
    }
    init().catch(fail)
    return () => events?.close()
  }, [])
  useEffect(() => {
    if (!me?.cart.items.length) {
      setLink("")
      setCopied(false)
    }
  }, [me?.cart.items.length])
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [messages])
  async function send(value: string) {
    const message = value.trim()
    if (!message || sending || voice.stage) return
    show()
    busy(true)
    setInput("")
    const before = [...messages, { user: true, text: message }]
    const update = (m: Message) => setMessages([...before, m])
    update({ text: "" })
    try {
      const answer = await chat(message, update, setMe, localOnly)
      voice.read(answer)
    } catch (e) {
      update({ text: (e as Error).message })
      refresh().catch(fail)
    } finally {
      busy(false)
      field.current?.focus()
    }
  }
  async function adjust(id: string, n: number) {
    const cartVersion = me?.cart.version
    try {
      await api("tools/add_to_cart", {
        dish_id: id,
        quantity: n,
        mode: "set",
        version: cartVersion,
      })
    } catch (e) {
      setFeedback({ text: (e as Error).message, cartVersion })
      return
    }
    await refresh().catch(fail)
  }
  async function share() {
    try {
      if (!link)
        setLink(location.origin + "/#join=" + (await api<{ key: string }>("share", {})).key)
      show("share")
    } catch (e) {
      fail(e as Error)
    }
  }
  if (!me)
    return (
      <div className="loading">
        {art("genie")}
        {error || "Getting your table ready…"}
        {error && <button onClick={() => location.reload()}>Retry</button>}
      </div>
    )
  const { cart, profile: p, orders } = me
  const count = cart.items.reduce((sum, d) => sum + d.quantity, 0)
  const active = orders.filter((o) => !["DELIVERED", "CANCELLED"].includes(o.status))
  const newest = orders[0]
  const meal = mealAt(new Date())
  const cards = [
    ["spicy", "Something spicy", "Under ₹300", "Order something spicy under ₹300"],
    ["light", "Light & fresh", "A lighter bite", "Find me a light " + meal + " under ₹300"],
    [
      "rice",
      orders.length ? "My usual" : "Quick meal",
      orders.length ? "Order again" : "Within 30 min",
      orders.length ? "My usual" : "Find me a quick " + meal + " in 30 minutes",
    ],
    ["sweet", "Sweet treat", "Under ₹150", "Find me a dessert under ₹150"],
  ]
  const basket = (
    <div className="basket">
      <div className="row between">
        <h2 className="row">
          <ShoppingBag size={21} />
          Your cart <span className="count">{count}</span>
        </h2>
        {!!count && (
          <button title="Clear cart" onClick={() => show("clear")}>
            <Trash2 size={17} />
          </button>
        )}
      </div>
      {!cart.items.length ? (
        <div className="empty">
          {art("bag")}
          <strong>Your cart is empty</strong>
          {cart.blocked_reason ? (
            <p role="alert" className="error">
              {cart.blocked_reason}
            </p>
          ) : (
            <p>
              Tell Genie what you’re craving
              <br />
              to get started.
            </p>
          )}
        </div>
      ) : (
        <div className="cartItems">
          <h3>{cart.restaurant_name}</h3>
          {cart.blocked_reason && (
            <p role="alert" className="error">
              {cart.blocked_reason}
            </p>
          )}
          {cart.items.map((d) => (
            <div className="item" key={d.id}>
              <b>{d.name}</b>
              <small>
                {d.veg_type} · Spice {d.spice_level}/5
                {d.allergens.length ? " · " + d.allergens.join(", ").replaceAll("_", " ") : ""}
              </small>
              <div className="row between">
                <span className="step row">
                  <button
                    disabled={sending}
                    aria-label={"Remove one " + d.name}
                    onClick={() => adjust(d.id, d.quantity - 1)}
                  >
                    <Minus size={15} />
                  </button>
                  {d.quantity}
                  <button
                    disabled={sending || !!cart.blocked_reason}
                    aria-label={"Add one " + d.name}
                    onClick={() => adjust(d.id, d.quantity + 1)}
                  >
                    <Plus size={15} />
                  </button>
                </span>
                <b>{money(d.price * d.quantity)}</b>
              </div>
            </div>
          ))}
          <div className="row between total">
            <b>Total</b>
            <b>{money(cart.total)}</b>
          </div>
          {cart.limits?.max_price != null && (
            <small>
              Cart limit {money(Math.min(cart.budget, cart.limits.max_price))} · Clear cart to reset
            </small>
          )}
          <small className="row">
            <Clock3 size={15} />
            {cart.eta_minutes} min · {p.address || p.city}
          </small>
          <button
            className="primary"
            disabled={sending || !!cart.blocked_reason}
            onClick={() => send("Review cart")}
          >
            Review order <ChevronRight size={18} />
          </button>
          <button className="row invite" disabled={!!cart.blocked_reason} onClick={share}>
            <Users size={16} />
            Invite friends
          </button>
        </div>
      )}
    </div>
  )
  const prefs = (
    <div className="prefs">
      <div className="row between">
        <h2 className="row">
          <SlidersHorizontal size={19} />
          Preferences
        </h2>
        <button className="accent" onClick={() => show("profile")}>
          Edit
        </button>
      </div>
      <div className="pref row">
        <Leaf size={17} />
        Diet
        <span className={p.diet === "veg" || p.diet === "jain" ? "green" : ""}>
          {labels[p.diet]}
        </span>
      </div>
      <div className="pref row">
        <ShieldMinus size={17} />
        Allergens<span>{p.allergens.join(", ").replaceAll("_", " ") || "None set"}</span>
      </div>
      <div className="pref row">
        <Wallet size={17} />
        Budget<span>{money(p.budget)}</span>
      </div>
    </div>
  )
  return (
    <>
      <header>
        <div className="nav row">
          <button
            className="brand row"
            onClick={() => (messages.length ? show("new") : field.current?.focus())}
          >
            <img src="/mark.svg" alt="" />
            <span>
              Twiggy <em>Genie</em>
            </span>
          </button>
          <button className="location row" onClick={() => show("profile")}>
            <MapPin size={18} />
            <span>{p.city}</span>
            <ChevronDown size={15} />
          </button>
          <div className="spacer" />
          <button className="row orders" onClick={() => show("orders")} title="My orders">
            <ReceiptText size={18} />
            <span>My orders</span>
            {!!active.length && <i />}
          </button>
          <button className="mobile row" onClick={() => show("cart")} aria-label="Show cart">
            <ShoppingBag size={20} />
            {count || ""}
          </button>
          <button
            className="row avatar"
            aria-label={me.email ? "My account" : "Sign in"}
            onClick={() => show(me.email ? "account" : "login")}
          >
            <span>{me.email ? me.email[0].toUpperCase() : <UserRound size={20} />}</span>
            <ChevronDown size={15} />
          </button>
        </div>
      </header>
      <main>
        <div className="chat">
          <div className="chatbar row between">
            <button
              className="row fresh"
              onClick={() => {
                if (messages.length) show("new")
                else field.current?.focus()
              }}
            >
              <SquarePen size={16} />
              New chat
            </button>
            <button
              className={"audio row " + (voice.enabled ? "accent" : "")}
              title="Read replies aloud"
              aria-pressed={voice.enabled}
              onClick={voice.toggle}
            >
              {voice.enabled ? <Volume2 size={17} /> : <VolumeX size={17} />}Read aloud{" "}
              {voice.enabled ? "on" : "off"}
            </button>
          </div>
          {!messages.length ? (
            <div className="welcome">
              <div className="hero">{art("genie")}</div>
              <h1>
                What are you <em>craving?</em>
              </h1>
              <p>Tell me your mood, budget or favourite dish. I’ll find a match.</p>
              <div className="cards">
                {cards.map(([kind, title, sub, prompt]) => (
                  <button
                    disabled={!!voice.stage}
                    key={kind}
                    className={"card " + kind}
                    onClick={() => send(prompt)}
                  >
                    <ArrowUpRight size={17} />
                    {art(kind)}
                    <b>{title}</b>
                    <small>{sub}</small>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="feed" ref={feed} role="log">
              {messages.map((m, i) =>
                m.user ? (
                  <div className="mine" key={i}>
                    {m.text}
                  </div>
                ) : (
                  <div className="reply" key={i}>
                    {art("genie")}
                    <div>
                      <b>Genie</b>
                      {!!m.trace?.length && (
                        <details className="trace">
                          <summary>
                            <Activity size={14} />
                            {m.trace.length} tool {m.trace.length === 1 ? "call" : "calls"}
                            <ChevronDown size={14} />
                          </summary>
                          {m.model && (
                            <p>
                              {m.model.mode === "groq"
                                ? "Groq · GPT-OSS 120B · " + m.model.ms + " ms"
                                : "Local language fallback"}
                            </p>
                          )}
                          {m.trace.map((t, k) => (
                            <div key={k}>
                              <strong>{t.name}</strong> · {t.summary ?? "Running…"}{" "}
                              {t.ms != null ? t.ms + " ms" : ""}
                              <small>{traceArguments(t.args)}</small>
                            </div>
                          ))}
                        </details>
                      )}
                      <p>{m.text || "Thinking…"}</p>
                      {m.choices?.map((d, j) => (
                        <button
                          className="choice"
                          key={d.id}
                          disabled={sending || !!voice.stage || i !== messages.length - 1}
                          onClick={() => send(["First", "Second", "Third"][j] + " one")}
                        >
                          <span>
                            <b>
                              {d.quantity > 1 ? d.quantity + " × " : ""}
                              {d.name}
                            </b>
                            <small>
                              {d.venue} · {d.eta_minutes} min · ★ {d.rating}
                              {d.allergens.length > 0 &&
                                " · Contains " +
                                  d.allergens.map((a) => a.replaceAll("_", " ")).join(", ")}
                            </small>
                          </span>
                          <b>{money(d.line_total)}</b>
                        </button>
                      ))}
                      {!sending &&
                        !voice.stage &&
                        (!cart.blocked_reason || m.text.startsWith("Cancel ")) &&
                        i === messages.length - 1 &&
                        ((m.preview && m.preview.version === cart.version) ||
                          m.text.includes("yes again") ||
                          m.text.startsWith("Cancel ")) && (
                          <div className="row confirm">
                            <button className="primary" onClick={() => send("Yes")}>
                              <Check size={17} />
                              Yes, {m.text.startsWith("Cancel ") ? "cancel" : "place order"}
                            </button>
                            <button onClick={() => send("No")}>No thanks</button>
                          </div>
                        )}
                    </div>
                  </div>
                ),
              )}
            </div>
          )}
          {newest &&
            (active.length > 0 || messages.some((m) => m.text.startsWith("Order placed"))) && (
              <button className="live row" onClick={() => show("orders")}>
                <Truck size={18} />
                {newest.cart.restaurant_name} · {status(newest)}
                <ChevronRight size={15} />
              </button>
            )}
          <div className="bottom">
            {error && !panel && (
              <div className="error row between" role="alert">
                {error}
                <button aria-label="Dismiss message" onClick={() => notice("")}>
                  <X size={16} />
                </button>
              </div>
            )}
            <div
              role="group"
              aria-label="Compose a message"
              className={"composer row" + (voice.stage ? " recording" : "")}
            >
              <div className="draft">
                {voice.stage && (
                  <div className="mic-state row" role="status">
                    {voice.stage === "Listening…" && <i aria-hidden="true" />}
                    {voice.stage}
                  </div>
                )}
                <textarea
                  ref={field}
                  rows={1}
                  readOnly={!!voice.stage}
                  value={voice.stage ? voice.transcript : input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      send(input)
                    }
                  }}
                  aria-label="Message Genie"
                  maxLength={1000}
                  placeholder={
                    voice.stage
                      ? voice.stage === "Listening…"
                        ? "Speak your order"
                        : ""
                      : "Ask Genie…"
                  }
                />
              </div>
              {voice.stage ? (
                <>
                  <button
                    type="button"
                    aria-label="Cancel voice input"
                    title="Cancel"
                    className="mic"
                    onClick={voice.reset}
                  >
                    <X size={21} />
                  </button>
                  <button
                    key="stop"
                    type="button"
                    className="stop-mic"
                    aria-label="Stop listening"
                    title="Stop and review"
                    disabled={voice.stage === "Finishing…"}
                    onClick={voice.stop}
                  >
                    <Square size={15} fill="currentColor" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="mic"
                    title="Speak your order"
                    aria-label="Use microphone"
                    disabled={sending}
                    onClick={() => {
                      field.current?.blur()
                      voice.start(input)
                    }}
                  >
                    <Mic size={21} />
                  </button>
                  <button
                    key="send"
                    type="button"
                    className="send"
                    onClick={() => send(input)}
                    disabled={sending || !input.trim()}
                    aria-label="Send message"
                  >
                    <ArrowUp size={24} strokeWidth={2.5} />
                  </button>
                </>
              )}
            </div>
            <div className="foot row">
              <ShieldCheck size={14} />
              <label title="Allow Groq to interpret your food request and cart item names and quantities. Keep personal information out of chat.">
                <input
                  type="checkbox"
                  checked={!localOnly}
                  onChange={(e) => {
                    setLocalOnly(!e.target.checked)
                    localStorage.setItem("twiggy-local", String(!e.target.checked))
                  }}
                />{" "}
                Share requests &amp; cart items with Groq AI
              </label>
            </div>
          </div>
        </div>
        <aside>
          {basket}
          {prefs}
        </aside>
      </main>
      {panel && (
        <Dialog title={titles[panel]} close={close}>
          {panel === "profile" && (
            <ProfileForm
              me={me}
              finish={(s) => {
                setMe(s)
                close()
              }}
              fail={fail}
            />
          )}
          {(panel === "login" || panel === "signup") && (
            <AccountForm
              me={me}
              signup={panel === "signup"}
              toggle={() => show(panel === "signup" ? "login" : "signup")}
              fail={fail}
            />
          )}
          {panel === "account" && (
            <>
              <p>{me.email}</p>
              <button className="primary" onClick={() => show("profile")}>
                Edit preferences
              </button>
              <details className="access">
                <summary>Connect an MCP client</summary>
                <p>
                  Paste this URL into your assistant, choose OAuth and sign in to Twiggy. Allow only
                  trusted assistants to manage your cart and simulated orders.
                </p>
                <input
                  aria-label="MCP endpoint"
                  value={location.origin + "/mcp"}
                  readOnly
                  onFocus={(e) => e.target.select()}
                />
                <button
                  className="invite"
                  onClick={() =>
                    api("connections", undefined, "DELETE")
                      .then(() => notice("OAuth access revoked"))
                      .catch(fail)
                  }
                >
                  Disconnect all OAuth assistants
                </button>
                <p>For clients that need a bearer header, generate a token valid for seven days.</p>
                {access ? (
                  <>
                    <p>Copy your private token now. It won’t be displayed again.</p>
                    <input
                      type="password"
                      aria-label="MCP token"
                      value={access}
                      readOnly
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      className="primary"
                      onClick={() =>
                        navigator.clipboard
                          .writeText(access)
                          .then(() => notice("Copied"))
                          .catch(fail)
                      }
                    >
                      Copy token
                    </button>
                  </>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault()
                      const password = new FormData(e.currentTarget).get("password")
                      try {
                        setAccess((await api<{ token: string }>("access", { password })).token)
                        notice("")
                      } catch (err) {
                        fail(err as Error)
                      }
                    }}
                  >
                    <label>
                      Confirm password
                      <input
                        type="password"
                        name="password"
                        required
                        autoComplete="current-password"
                      />
                    </label>
                    <button className="primary">Generate or replace token</button>
                  </form>
                )}
                <button
                  className="invite"
                  onClick={() =>
                    api("access", undefined, "DELETE")
                      .then(() => {
                        setAccess("")
                        notice("Token revoked")
                      })
                      .catch(fail)
                  }
                >
                  Revoke MCP token
                </button>
              </details>
              <button
                className="invite"
                onClick={() =>
                  api("logout", {})
                    .then(() => location.reload())
                    .catch(fail)
                }
              >
                Sign out
              </button>
            </>
          )}
          {panel === "cart" && (
            <>
              {basket}
              {prefs}
            </>
          )}
          {panel === "orders" &&
            (!orders.length ? (
              <div className="empty">
                <Utensils />
                <p>No orders yet.</p>
              </div>
            ) : (
              orders.map((o) => (
                <div className="item" key={o.order_id}>
                  <b>
                    {o.cart.restaurant_name} · {money(o.cart.total)}
                  </b>
                  <small>
                    #{o.reference} · {new Date(o.created_at).toLocaleString()}
                  </small>
                  <p>{o.cart.items.map((d) => d.quantity + " × " + d.name).join(", ")}</p>
                  <b className="accent">{status(o)}</b>
                  {o === newest && ["PLACED", "ACCEPTED"].includes(o.status) && (
                    <button className="invite" onClick={() => send("Cancel order #" + o.order_id)}>
                      Cancel order
                    </button>
                  )}
                </div>
              ))
            ))}
          {(panel === "clear" || panel === "new") && (
            <>
              <p>
                {panel === "clear"
                  ? "All items and group invitations will be removed."
                  : "This clears the conversation and keeps your cart."}
              </p>
              <button
                className="primary"
                onClick={async () => {
                  try {
                    if (panel === "clear") {
                      await api("cart", undefined, "DELETE")
                      setLink("")
                      await refresh()
                    } else {
                      await api("conversation", undefined, "DELETE")
                      setMessages([])
                    }
                    close()
                  } catch (e) {
                    fail(e as Error)
                  }
                }}
              >
                {panel === "clear" ? "Clear cart" : "New chat"}
              </button>
            </>
          )}
          {panel === "share" && (
            <>
              <p>
                Friends with this link can add dishes for one hour. Only you can place the order.
              </p>
              <input readOnly value={link} onFocus={(e) => e.target.select()} />
              <button
                className="primary"
                onClick={() =>
                  navigator.clipboard
                    .writeText(link)
                    .then(() => setCopied(true))
                    .catch(fail)
                }
              >
                <Copy size={17} />
                {copied ? "Copied" : "Copy link"}
              </button>
              <button
                className="invite"
                onClick={() =>
                  api("share", undefined, "DELETE")
                    .then(() => {
                      setLink("")
                      setCopied(false)
                      close()
                    })
                    .catch(fail)
                }
              >
                Revoke invitation
              </button>
            </>
          )}
          {panel === "join" && group && (
            <>
              <p>
                {group.restaurant.name} · {group.restaurant.city}
              </p>
              <button className="accent" onClick={() => show("profile")}>
                Check my preferences
              </button>
              {group.dishes.map((d) => (
                <button
                  className="choice"
                  key={d.id}
                  onClick={() =>
                    api("group", { key: groupKey, dish_id: d.id })
                      .then(() => notice("Added " + d.name))
                      .catch(fail)
                  }
                >
                  {d.name} · {money(d.price)}
                  <Plus size={16} />
                </button>
              ))}
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </>
  )
}
createRoot(document.getElementById("root")!).render(<App />)
