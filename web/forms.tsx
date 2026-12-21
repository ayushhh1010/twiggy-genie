import { useEffect, useRef, type ReactNode, type FormEvent } from "react"
import { X } from "lucide-react"
import { api, labels, allCities, allergies, type Snapshot } from "./common"

export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section>
        <div className="row between">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
export function ProfileForm({
  me,
  finish,
  fail,
}: {
  me: Snapshot
  finish: (s: Snapshot) => void
  fail: (e: Error) => void
}) {
  const p = me.profile
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const value = (name: string) => data.get(name) || undefined
    try {
      finish(
        await api<Snapshot>(
          "profile",
          {
            city: value("city"),
            address: value("address"),
            allergens: data.getAll("allergens"),
            budget: Number(value("budget")),
            diet: value("diet"),
            lat: value("lat") ? Number(value("lat")) : undefined,
            lng: value("lng") ? Number(value("lng")) : undefined,
            clear_cart: !!value("clear"),
          },
          "PUT",
        ),
      )
    } catch (err) {
      fail(err as Error)
    }
  }
  return (
    <form onSubmit={submit}>
      <label>
        Delivery city
        <select name="city" defaultValue={p.city}>
          {allCities.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Address
        <input
          name="address"
          maxLength={200}
          defaultValue={p.address}
          placeholder="House, street and neighbourhood"
        />
      </label>
      <details>
        <summary>Delivery coordinates for ETA</summary>
        <p>Without a pin, travel time uses the city’s restaurant centre.</p>
        <div className="pair">
          <label>
            Latitude
            <input name="lat" type="number" step="any" defaultValue={p.lat} />
          </label>
          <label>
            Longitude
            <input name="lng" type="number" step="any" defaultValue={p.lng} />
          </label>
        </div>
      </details>
      <div className="pair">
        <label>
          Diet
          <select name="diet" defaultValue={p.diet}>
            {Object.entries(labels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Budget (₹)
          <input
            type="number"
            required
            min={1}
            max={100000}
            name="budget"
            defaultValue={p.budget}
          />
        </label>
      </div>
      <div>Allergens to avoid</div>
      <div className="checks">
        {allergies.map((a) => (
          <label key={a}>
            <input
              type="checkbox"
              value={a}
              name="allergens"
              defaultChecked={p.allergens.some((x) => x === a)}
            />
            {a.replace("_", " ")}
          </label>
        ))}
      </div>
      {me.cart.total > 0 && (
        <label className="row">
          <input type="checkbox" name="clear" /> Clear my cart when saving
        </label>
      )}
      <button className="primary">Save preferences</button>
    </form>
  )
}
export function AccountForm({
  me,
  signup,
  toggle,
  fail,
}: {
  me: Snapshot
  signup: boolean
  toggle: () => void
  fail: (e: Error) => void
}) {
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    try {
      await api(signup ? "signup" : "login", { ...data, profile: me.profile })
      location.reload()
    } catch (e) {
      fail(e as Error)
    }
  }
  return (
    <form onSubmit={submit}>
      <p>
        {signup
          ? "Start a new cart with your current preferences."
          : "Sign in to access your saved preferences and order history."}
      </p>
      <label>
        Email
        <input name="email" type="email" autoComplete="email" required />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete={signup ? "new-password" : "current-password"}
          minLength={10}
          placeholder="At least 10 characters"
          required
        />
      </label>
      <button className="primary">{signup ? "Create account" : "Sign in"}</button>
      <button type="button" className="accent" onClick={toggle}>
        {signup ? "Already registered? Sign in" : "New to Twiggy? Create account"}
      </button>
    </form>
  )
}
