import express, { type Express } from "express"
import { rateLimit } from "express-rate-limit"
import { z } from "zod"
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js"
import type {
  OAuthServerProvider,
  AuthorizationParams,
} from "@modelcontextprotocol/sdk/server/auth/provider.js"
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js"
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js"
import { hash, secret, passwordHash, type DB, type Query } from "./db.ts"
import { Rule } from "./catalog.ts"

export const oauthSchema = `
CREATE TABLE IF NOT EXISTS oauth_clients(id text PRIMARY KEY,metadata jsonb NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS oauth_requests(digest text PRIMARY KEY,client text NOT NULL REFERENCES oauth_clients,params jsonb NOT NULL,expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_codes(digest text PRIMARY KEY,client text NOT NULL REFERENCES oauth_clients,owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,redirect text NOT NULL,challenge text NOT NULL,expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_grants(id text PRIMARY KEY,owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,client text NOT NULL REFERENCES oauth_clients,expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_refresh(digest text PRIMARY KEY,grant_id text NOT NULL REFERENCES oauth_grants ON DELETE CASCADE,spent boolean NOT NULL DEFAULT false);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS grant_id text REFERENCES oauth_grants ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS grant_sessions ON sessions(grant_id);
CREATE INDEX IF NOT EXISTS grant_refresh ON oauth_refresh(grant_id);
`

const scope = "twiggy"
const safe = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
function redirectAllowed(s: string) {
  try {
    const url = new URL(s)
    return (
      s.length < 2048 &&
      !url.username &&
      !url.password &&
      !s.includes("#") &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
  } catch {
    return false
  }
}
function consent(name: string, redirect: string, nonce: string, retry = false) {
  return (
    '<!doctype html><html lang="en"><head><title>Connect to Twiggy Genie</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/consent.css"></head><body><main>' +
    '<img width="44" height="44" alt="" src="/mark.svg"><h1>Connect to Twiggy Genie</h1><p><b>' +
    safe(name) +
    "</b> wants to connect. Verify this app’s return address before continuing.</p><code>" +
    safe(redirect) +
    "</code>" +
    "<p>It can search menus, view your delivery address during checkout, change your cart, and place, track or cancel simulated orders. Only approve an assistant you trust.</p>" +
    (retry
      ? '<p role="alert">Check your Twiggy email and password. If you only used guest mode, sign up in Genie first.</p>'
      : "") +
    '<form method="post" action="/oauth/consent"><input type="hidden" name="request" value="' +
    nonce +
    '"><label>Email<input type="email" name="email" required autocomplete="username"></label><label>Password<input type="password" name="password" required autocomplete="current-password" maxlength="200"></label>' +
    '<button name="decision" value="allow">Sign in and allow access</button><button formnovalidate name="decision" value="deny">Deny access</button></form><small>No account yet? <a href="/" target="_blank" rel="noopener">Sign up in Genie</a> and return here. Revoke access anytime in My account.</small></main></body></html>'
  )
}
function showConsent(
  res: express.Response,
  name: string,
  redirect: string,
  nonce: string,
  retry = false,
) {
  // With no-referrer a browser serializes Origin as null on form POSTs.
  // Send only the origin, never the URL containing the OAuth state and challenge.
  res.set("Referrer-Policy", "strict-origin")
  res.set("Cache-Control", "no-store")
  res.set(
    "Content-Security-Policy",
    "default-src 'none'; form-action 'self' " +
      new URL(redirect).origin +
      "; img-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  )
  res
    .status(retry ? 401 : 200)
    .type("html")
    .send(consent(name, redirect, nonce, retry))
}
function restart(res: express.Response, status: number) {
  res
    .status(status)
    .type("html")
    .send(
      '<!doctype html><html lang="en"><head><title>Reconnect Twiggy Genie</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/consent.css"></head><body><main><h1>Reconnect Twiggy Genie</h1><p>Your sign-in request expired or could not be verified. Return to your assistant and connect again in the same browser. Allow cookies for Twiggy and finish within ten minutes.</p></main></body></html>',
    )
}
type Ticket = { client: string; params: AuthorizationParams }
type Owner = { owner: string }
async function issue(q: Query, grant: string, owner: string) {
  const access_token = secret(),
    refresh_token = secret()
  await q(
    "INSERT INTO sessions(digest,owner,expires,external,grant_id) VALUES ($1,$2,now()+interval '1 hour',true,$3)",
    [hash(access_token), owner, grant],
  )
  await q("INSERT INTO oauth_refresh(digest,grant_id) VALUES($1,$2)", [hash(refresh_token), grant])
  return { access_token, refresh_token, token_type: "Bearer", expires_in: 3600, scope }
}
export function installOAuth(app: Express, db: DB, origin: string) {
  const resource = origin + "/mcp"
  const check = (url?: URL, scopes?: string[]) => {
    if (url && url.href !== resource) throw new InvalidTargetError("Use the Twiggy MCP endpoint")
    if (scopes?.some((s) => s && s !== scope)) throw new InvalidScopeError("Unsupported permission")
  }
  const provider: OAuthServerProvider = {
    clientsStore: {
      async registerClient(metadata) {
        const client = metadata as OAuthClientInformationFull
        const method = client.token_endpoint_auth_method ?? "client_secret_post"
        if (
          !["none", "client_secret_post"].includes(method) ||
          !client.redirect_uris.length ||
          client.redirect_uris.length > 10 ||
          !client.redirect_uris.every(redirectAllowed) ||
          (client.client_name?.length ?? 0) > 120 ||
          client.grant_types?.some((t) => !["authorization_code", "refresh_token"].includes(t)) ||
          client.response_types?.some((t) => t !== "code")
        )
          throw new InvalidClientMetadataError(
            "Register HTTPS or loopback redirect URIs and authorization_code with PKCE",
          )
        const result = { ...client, token_endpoint_auth_method: method }
        const stored = {
          ...result,
          client_secret: client.client_secret ? hash(client.client_secret) : undefined,
        }
        await db.run((q) =>
          q("INSERT INTO oauth_clients(id,metadata) VALUES($1,$2)", [
            client.client_id,
            JSON.stringify(stored),
          ]),
        )
        return result
      },
      async getClient(id) {
        return (
          await db.run((q) =>
            q<{ metadata: OAuthClientInformationFull }>(
              "SELECT metadata FROM oauth_clients WHERE id=$1",
              [id],
            ),
          )
        )[0]?.metadata
      },
    },
    async authorize(client, params, res) {
      check(params.resource, params.scopes)
      if (
        !/^[\w-]{43}$/.test(params.codeChallenge) ||
        !redirectAllowed(params.redirectUri) ||
        (params.state?.length ?? 0) > 2048
      )
        throw new InvalidGrantError("Invalid authorization request")
      const nonce = secret()
      await db.run((q) =>
        q("INSERT INTO oauth_requests VALUES($1,$2,$3,now()+interval '10 minutes')", [
          hash(nonce),
          client.client_id,
          JSON.stringify(params),
        ]),
      )
      res.cookie("twiggy_consent", nonce, {
        httpOnly: true,
        secure: origin.startsWith("https:"),
        sameSite: "lax",
        path: "/oauth/consent",
        maxAge: 600000,
      })
      showConsent(res, client.client_name || "An external client", params.redirectUri, nonce)
    },
    async challengeForAuthorizationCode(client, code) {
      const [row] = await db.run((q) =>
        q<{ challenge: string }>(
          "SELECT challenge FROM oauth_codes WHERE digest=$1 AND client=$2 AND expires>now()",
          [hash(code), client.client_id],
        ),
      )
      if (!row) throw new InvalidGrantError("Invalid or expired code")
      return row.challenge
    },
    async exchangeAuthorizationCode(client, code, _verifier, redirect, url) {
      check(url)
      return db.run(async (q) => {
        const [row] = await q<Owner>(
          "DELETE FROM oauth_codes WHERE digest=$1 AND client=$2 AND redirect=$3 AND expires>now() RETURNING owner",
          [hash(code), client.client_id, redirect ?? ""],
        )
        if (!row) throw new InvalidGrantError("Invalid code or redirect")
        const grant = secret()
        await q("INSERT INTO oauth_grants VALUES ($1,$2,$3,now()+interval '30 days')", [
          grant,
          row.owner,
          client.client_id,
        ])
        return issue(q, grant, row.owner)
      })
    },
    async exchangeRefreshToken(client, refresh, scopes, url) {
      check(url, scopes)
      const outcome = await db.run(async (q) => {
        const [row] = await q<Owner & { grant_id: string; spent: boolean }>(
          "SELECT r.grant_id,r.spent,g.owner FROM oauth_refresh r JOIN oauth_grants g ON r.grant_id=g.id WHERE r.digest=$1 AND g.client=$2 AND g.expires>now() FOR UPDATE",
          [hash(refresh), client.client_id],
        )
        if (!row) return
        if (row.spent) {
          await q("DELETE FROM oauth_grants WHERE id=$1", [row.grant_id])
          return
        }
        await q("UPDATE oauth_refresh SET spent=true WHERE digest=$1", [hash(refresh)])
        await q("DELETE FROM sessions WHERE grant_id=$1", [row.grant_id])
        return issue(q, row.grant_id, row.owner)
      })
      if (!outcome) throw new InvalidGrantError("Invalid or reused refresh token")
      return outcome
    },
    async revokeToken(client, { token }) {
      await db.run((q) =>
        q(
          "DELETE FROM oauth_grants WHERE client=$1 AND id IN (SELECT grant_id FROM sessions WHERE digest=$2 UNION SELECT grant_id FROM oauth_refresh WHERE digest=$2)",
          [client.client_id, hash(token)],
        ),
      )
    },
    async verifyAccessToken(token) {
      const [r] = await db.run((q) =>
        q<{ client: string; expires: Date }>(
          "SELECT g.client,s.expires FROM sessions s JOIN oauth_grants g ON g.id=s.grant_id WHERE s.digest=$1 AND s.expires>now() AND g.expires>now()",
          [hash(token)],
        ),
      )
      if (!r) throw new InvalidTokenError("Expired token")
      return {
        token,
        clientId: r.client,
        scopes: [scope],
        resource: new URL(resource),
        expiresAt: +r.expires / 1000,
      }
    },
  }
  app.get("/.well-known/oauth-protected-resource", (_, res) => {
    res.set("Access-Control-Allow-Origin", "*").json({
      resource,
      authorization_servers: [origin + "/"],
      scopes_supported: [scope],
      bearer_methods_supported: ["header"],
    })
  })
  // The SDK compares client credentials exactly. Match against the stored digest only.
  app.use(
    ["/token", "/revoke"],
    express.urlencoded({ extended: false, limit: "16kb" }),
    (req, res, next) => {
      res.set("Cache-Control", "no-store")
      if (typeof req.body?.client_secret === "string")
        req.body.client_secret = hash(req.body.client_secret)
      if (
        req.body?.grant_type === "authorization_code" &&
        !/^[A-Za-z0-9._~-]{43,128}$/.test(req.body.code_verifier ?? "")
      ) {
        res.status(400).json({ error: "invalid_grant" })
        return
      }
      next()
    },
  )
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(origin),
      resourceServerUrl: new URL(resource),
      scopesSupported: [scope],
      resourceName: "Twiggy Genie",
    }),
  )
  app.post(
    "/oauth/consent",
    rateLimit({ limit: 12, windowMs: 60000 }),
    express.urlencoded({ extended: false, limit: "4kb" }),
    async (req, res) => {
      res.set("Cache-Control", "no-store")
      const nonce = req.headers.cookie?.match(/(?:^|; *)twiggy_consent=([\w-]{43})(?:;|$)/)?.[1]
      if (!nonce || req.body?.request !== nonce || req.get("origin") !== origin)
        return restart(res, 403)
      const allow = req.body.decision === "allow"
      let owner: string | undefined
      if (allow) {
        const email = z.email().max(254).toLowerCase().safeParse(req.body.email)
        const password = z.string().min(1).max(200).safeParse(req.body.password)
        const [user] = await db.run((q) =>
          q<{ id: string; password: string }>("SELECT id,password FROM accounts WHERE email=$1", [
            email.data ?? null,
          ]),
        )
        try {
          await passwordHash(password.data ?? "", user?.password)
          if (!user || !password.success) throw new Rule("Invalid email or password", 401)
        } catch (err) {
          if (!(err instanceof Rule) || err.status !== 401) throw err
          const [ticket] = await db.run((q) =>
            q<Ticket & { name: string }>(
              "SELECT r.params,c.metadata->>'client_name' AS name FROM oauth_requests r JOIN oauth_clients c ON r.client=c.id WHERE r.digest=$1 AND r.expires>now()",
              [hash(nonce)],
            ),
          )
          if (!ticket) return restart(res, 400)
          return showConsent(
            res,
            ticket.name || "An external client",
            ticket.params.redirectUri,
            nonce,
            true,
          )
        }
        owner = user.id
      }
      const url = await db.run(async (q) => {
        const [ticket] = await q<Ticket>(
          "DELETE FROM oauth_requests WHERE digest=$1 AND expires>now() RETURNING client,params",
          [hash(nonce)],
        )
        if (!ticket) return
        const { redirectUri, state, codeChallenge } = ticket.params
        const redirect = new URL(redirectUri)
        if (owner) {
          const code = secret()
          await q("INSERT INTO oauth_codes VALUES($1,$2,$3,$4,$5,now()+interval '90 seconds')", [
            hash(code),
            ticket.client,
            owner,
            redirectUri,
            codeChallenge,
          ])
          redirect.searchParams.set("code", code)
        } else redirect.searchParams.set("error", "access_denied")
        if (state) redirect.searchParams.set("state", state)
        return redirect.href
      })
      if (!url) return restart(res, 400)
      res.clearCookie("twiggy_consent", { path: "/oauth/consent" })
      res.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
      res.redirect(303, url)
    },
  )
}
