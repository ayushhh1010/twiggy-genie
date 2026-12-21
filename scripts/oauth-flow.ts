import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { randomBytes, createHash } from "node:crypto"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

export async function exerciseOAuth(base: string, privateClient = false) {
  const endpoint = base + "/mcp"
  const get = (path: string) => fetch(base + path, { redirect: "manual" })
  const json = (path: string, body: unknown, cookie = "") =>
    fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(body),
    })
  const form = (path: string, data: Record<string, string>, cookie = "", origin = base) =>
    fetch(base + path, {
      method: "POST",
      redirect: "manual",
      headers: { origin, cookie },
      body: new URLSearchParams(data),
    })
  const cookie = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]
  const challenge = await get("/mcp")
  assert.equal(challenge.status, 401)
  assert.match(challenge.headers.get("www-authenticate")!, /resource_metadata/)
  const meta = await (await get("/.well-known/oauth-protected-resource/mcp")).json()
  const origin = new URL(meta.authorization_servers[0]).origin
  const resource = origin + "/mcp"
  assert.equal(meta.resource, resource)
  const config = await (await get("/.well-known/oauth-authorization-server")).json()
  assert.deepEqual(config.code_challenge_methods_supported, ["S256"])
  const account = {
    email: randomUUID() + "@example.invalid",
    password: randomUUID(),
    profile: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500 },
  }
  const registered = await json("/api/signup", account)
  assert.equal(registered.status, 200)
  const session = cookie(registered)
  const redirect_uri = "https://client.example.invalid/mcp/callback"
  const registration = {
    redirect_uris: [redirect_uri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_name: "Twiggy verification",
    token_endpoint_auth_method: privateClient ? "client_secret_post" : "none",
  }
  const client = await json("/register", registration)
  assert.equal(client.status, 201)
  const { client_id, client_secret } = await client.json()
  const creds: Record<string, string> = { client_id }
  if (privateClient) {
    assert.ok(client_secret)
    creds.client_secret = client_secret
  }
  const codeVerifier = randomBytes(40).toString("base64url"),
    codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url")
  const state = randomUUID()
  const query = {
    client_id,
    redirect_uri,
    state,
    resource,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: codeChallenge,
    scope: "twiggy",
  }
  const authorize = (override: Record<string, string> = {}) =>
    get("/authorize?" + new URLSearchParams({ ...query, ...override }))
  const bad = await authorize({ redirect_uri: "https://unregistered.example.invalid" })
  assert.equal(bad.status, 400)
  const invalid = await authorize({ resource: "https://example.invalid/" })
  assert.equal(
    new URL(invalid.headers.get("location")!).searchParams.get("error"),
    "invalid_target",
  )
  const grant = async (decision = "allow") => {
    const page = await authorize()
    assert.equal(page.status, 200)
    assert.equal(page.headers.get("referrer-policy"), "strict-origin")
    const request = (await page.text()).match(/name="request" value="([\w-]+)"/)?.[1]
    assert.ok(request)
    const args = { request, decision, email: account.email, password: account.password }
    if (decision === "deny" && !privateClient) {
      for (const invalidOrigin of ["null", "https://other.example.invalid"]) {
        assert.equal((await form("/oauth/consent", args, cookie(page), invalidOrigin)).status, 403)
      }
      assert.equal((await form("/oauth/consent", args, "", origin)).status, 403)
      const retry = await form(
        "/oauth/consent",
        { ...args, decision: "allow", password: "incorrect" },
        cookie(page),
        origin,
      )
      assert.equal(retry.status, 401)
      assert.equal(retry.headers.get("referrer-policy"), "strict-origin")
      const html = await retry.text()
      assert.ok(html.includes('role="alert"') && !html.includes(account.email))
    }
    const result = await form("/oauth/consent", args, cookie(page), origin)
    assert.equal(result.status, 303)
    const callback = new URL(result.headers.get("location")!)
    assert.equal(callback.origin + callback.pathname, redirect_uri)
    assert.equal(callback.searchParams.get("state"), state)
    if (decision === "deny") {
      assert.equal(callback.searchParams.get("error"), "access_denied")
      return ""
    }
    return callback.searchParams.get("code")!
  }
  await grant("deny")
  const code = await grant()
  const exchange = {
    ...creds,
    code,
    grant_type: "authorization_code",
    code_verifier: codeVerifier,
    redirect_uri,
    resource,
  }
  const token = (args: Record<string, string>) => form("/token", args)
  assert.equal((await token({ ...exchange, code_verifier: "z".repeat(55) })).status, 400)
  assert.equal(
    (await token({ ...exchange, redirect_uri: "https://wrong.example.invalid" })).status,
    400,
  )
  const response = await token(exchange)
  assert.equal(response.status, 200)
  const first = await response.json()
  assert.equal((await token(exchange)).status, 400)
  const refresh = {
    ...creds,
    grant_type: "refresh_token",
    refresh_token: first.refresh_token,
    resource,
  }
  const second = await (await token(refresh)).json()
  assert.ok(second.access_token && second.refresh_token !== first.refresh_token)
  const check = async (t: string) => fetch(endpoint, { headers: { authorization: "Bearer " + t } })
  assert.equal((await check(first.access_token)).status, 401)
  const sdk = new Client({ name: "oauth-functional-check", version: "1.0.0" })
  try {
    await sdk.connect(
      new StreamableHTTPClientTransport(new URL(endpoint), {
        requestInit: { headers: { Authorization: "Bearer " + second.access_token } },
      }),
    )
    assert.equal((await sdk.listTools()).tools.length, 8)
    const result = await sdk.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } })
    assert.ok(!result.isError)
    const me = await (await fetch(base + "/api/me", { headers: { cookie: session } })).json()
    assert.equal(me.cart.total, 343)
  } finally {
    await sdk.close()
  }
  assert.equal((await token(refresh)).status, 400)
  assert.equal((await check(second.access_token)).status, 401)
  const again = await (await token({ ...exchange, code: await grant() })).json()
  assert.ok(again.access_token)
  assert.equal((await form("/revoke", { ...creds, token: again.refresh_token })).status, 200)
  assert.equal((await check(again.access_token)).status, 401)
  await json("/api/logout", {}, session)
}
