// Signing in to tiny-harness with Google or GitHub. The Worker runs the OAuth flow itself: the browser leaves for
// the provider and comes back to /auth/<provider>/callback, where the Worker exchanges the code, reads who the
// person is, and gives the browser a session cookie. Nothing here runs in the page.
//
// Whoever deploys the harness registers one OAuth app with each provider they offer, once, and stores it with
// `npm run sign-in <provider>`. A provider without an app is not offered.
// With their extensions, so that Node can load this file in the tests.
import { seal, unseal } from "./vault.ts";

export type Provider = "google" | "github";

export type ProviderInfo = {
	title: string;
	authorize: string;
	token: string;
	scope: string;
	// Where the deployer registers the app, for the setup script.
	registerAt: string;
};

export const PROVIDERS: Record<Provider, ProviderInfo> = {
	google: {
		title: "Google",
		authorize: "https://accounts.google.com/o/oauth2/v2/auth",
		token: "https://oauth2.googleapis.com/token",
		scope: "openid email profile",
		registerAt: "https://console.cloud.google.com/auth/clients",
	},
	github: {
		title: "GitHub",
		authorize: "https://github.com/login/oauth/authorize",
		token: "https://github.com/login/oauth/access_token",
		scope: "read:user user:email",
		registerAt: "https://github.com/settings/applications/new",
	},
};

export const isProvider = (name: string | undefined): name is Provider => name === "google" || name === "github";

export const SESSION_COOKIE = "__Host-th-session";
const FLOW_COOKIE = "__Host-th-signin";
const SESSION_DAYS = 90;
export const SESSION_MS = SESSION_DAYS * 86_400_000;
const FLOW_MS = 10 * 60_000;

export const secretNames = (provider: Provider) => ({ clientId: `SIGNIN_${provider.toUpperCase()}_CLIENT_ID`, clientSecret: `SIGNIN_${provider.toUpperCase()}_CLIENT_SECRET` });

export type App = { clientId: string; clientSecret: string };

// The providers this deployment has an app for, read from the Worker's secrets on every request.
export function appsFor(env: object): Partial<Record<Provider, App>> {
	const secrets = env as Record<string, unknown>;
	const apps: Partial<Record<Provider, App>> = {};
	for (const provider of Object.keys(PROVIDERS) as Provider[]) {
		const names = secretNames(provider);
		const clientId = secrets[names.clientId];
		const clientSecret = secrets[names.clientSecret];
		if (typeof clientId === "string" && clientId && typeof clientSecret === "string" && clientSecret) apps[provider] = { clientId, clientSecret };
	}
	return apps;
}

// Background work has an owner but no cookie. Fail closed at the gateway even if
// the registry cannot answer. Only the registry can invalidate the account's grants.
export const canWork = async (env: Env, user: string): Promise<boolean> => await accessOf(env, user) === true;

// Nothing when the registry cannot answer. That blocks new work, but it is no reason to end what is running.
export async function accessOf(env: Env, user: string): Promise<boolean | undefined> {
	try {
		return await env.REGISTRY.getByName(user).invited();
	} catch {
		return undefined;
	}
}

export function addressOf(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	const address = value.trim().toLowerCase();
	if (/^[^@,;\s<>*]+@[^@,;\s<>*]+\.[^@,;\s<>*.]+$/u.test(address) && !address.includes("..")) return address;
}

// One-time upgrade of older installations. Only exact addresses are grants.
export function invitations(value: unknown) {
	if (value !== undefined && typeof value !== "string") throw new Error("Unreadable invitation list.");
	const emails = new Set<string>(), domains = new Set<string>();
	for (const entry of (value ?? "").toLowerCase().split(/[\s,]+/)) {
		if (!entry) continue;
		if (entry.startsWith("@") && addressOf("user" + entry)) domains.add(entry);
		else if (addressOf(entry)) emails.add(entry);
		else throw new Error("Invalid invitation list.");
	}
	return { emails, domains };
}

// ---- Cookies ----

export function cookiesOf(request: Request): Map<string, string> {
	const cookies = new Map<string, string>();
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const index = part.indexOf("=");
		if (index > 0) cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
	}
	return cookies;
}

const cookie = (name: string, value: string, maxAgeSeconds: number) => `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

// The session cookie holds the account and a random secret. Only the secret's hash is stored, in the account's registry.
export const sessionCookie = (user: string, secret: string) => cookie(SESSION_COOKIE, `${user}.${secret}`, SESSION_DAYS * 86_400);
export const clearSessionCookie = () => cookie(SESSION_COOKIE, "", 0);

// The Mac app sends the same value as `Authorization: Bearer`, since it has no cookie jar of the page's.
export function sessionOf(request: Request): { user: string; secret: string } | undefined {
	const bearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	const value = bearer ?? cookiesOf(request).get(SESSION_COOKIE) ?? "";
	return parseSessionToken(value);
}

export function parseSessionToken(value: string) {
	const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(value);
	return match ? { user: match[1], secret: match[2] } : undefined;
}

// ---- Signing in the Mac app ----

// The app signs in through the system's browser sheet, with `next` set to /auth/native?challenge=<its PKCE
// challenge>. The provider's callback then answers the app's address, tinyharness://signed-in, with a grant instead
// of setting a cookie: the new sign-in and the challenge, sealed, for two minutes. The app trades the grant and its
// verifier for the sign-in at /auth/native/token. Only the app holds the verifier, so a grant another app intercepts
// is worth nothing.
export const NATIVE_CALLBACK = "tinyharness://signed-in";
const GRANT_MS = 2 * 60_000;

// The challenge of a sign-in the Mac app started, read from where the sign-in goes next.
export const nativeChallenge = (next: string) => /^\/auth\/native\?challenge=([A-Za-z0-9_-]{43})$/.exec(next)?.[1];

export const nativeGrant = (key: string, token: string, challenge: string, now = Date.now()) => seal(key, "native-sign-in", JSON.stringify({ token, challenge, at: now }));

// The sign-in a grant holds, `<account>.<secret>` as the cookie holds it, when the grant is fresh and the verifier
// matches its challenge.
export async function redeemGrant(key: string, grant: string, verifier: string, now = Date.now()): Promise<string | undefined> {
	try {
		const { token, challenge, at } = JSON.parse(await unseal(key, "native-sign-in", grant)) as { token: string; challenge: string; at: number };
		return now - at < GRANT_MS && sameText(await sha256(verifier), challenge) ? token : undefined;
	} catch {
		return undefined;
	}
}

export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export async function sha256(text: string): Promise<string> {
	return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---- One sign-in ----

// What the browser carries between leaving for the provider and coming back, sealed so it cannot be read or changed.
type Flow = { provider: Provider; state: string; verifier: string; next: string; at: number };

// Where to go after signing in: a path on this site, such as a session's address. Anything else goes home.
export function safeNext(next: string | null | undefined): string {
	if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\u0000-\u001f]/.test(next)) return "/";
	return next.slice(0, 512);
}

export const callbackUrl = (origin: string, provider: Provider) => `${origin}/auth/${provider}/callback`;

// The provider's sign-in page, and the cookie that lets the callback check that this browser started it.
export async function beginSignIn(provider: Provider, app: App, origin: string, next: string, key: string): Promise<{ url: string; cookie: string }> {
	const flow: Flow = { provider, state: randomToken(), verifier: randomToken(), next: safeNext(next), at: Date.now() };
	const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(flow.verifier))));
	const url = new URL(PROVIDERS[provider].authorize);
	url.search = new URLSearchParams({
		client_id: app.clientId,
		redirect_uri: callbackUrl(origin, provider),
		response_type: "code",
		scope: PROVIDERS[provider].scope,
		state: flow.state,
		code_challenge: challenge,
		code_challenge_method: "S256",
		// Google signs in the account the browser last used without asking. Choosing lets a person switch accounts.
		...(provider === "google" ? { prompt: "select_account" } : {}),
	}).toString();
	const sealed = await seal(key, "sign-in", JSON.stringify(flow));
	return { url: url.toString(), cookie: cookie(FLOW_COOKIE, encodeURIComponent(sealed), FLOW_MS / 1000) };
}

export const clearFlowCookie = () => cookie(FLOW_COOKIE, "", 0);

// Why a sign-in did not finish. The page words each one; the provider's own text is never shown.
export type Refusal = "cancelled" | "expired" | "no-email" | "not-invited" | "failed";

export type Identity = { provider: Provider; subject: string; email: string; name: string; avatar: string | null };

// Checks that the callback belongs to the sign-in this browser started, then asks the provider who signed in.
export async function finishSignIn(provider: Provider, app: App, request: Request, key: string): Promise<{ identity: Identity; next: string } | { refused: Refusal; next: string }> {
	const url = new URL(request.url);
	let flow: Flow | undefined;
	try {
		const sealed = decodeURIComponent(cookiesOf(request).get(FLOW_COOKIE) ?? "");
		flow = sealed ? (JSON.parse(await unseal(key, "sign-in", sealed)) as Flow) : undefined;
	} catch {
		flow = undefined;
	}
	const next = flow?.next ?? "/";
	if (!flow || flow.provider !== provider || Date.now() - flow.at > FLOW_MS || !sameText(flow.state, url.searchParams.get("state") ?? "")) return { refused: "expired", next };
	if (url.searchParams.has("error")) return { refused: url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed", next };
	const code = url.searchParams.get("code");
	if (!code) return { refused: "failed", next };
	try {
		const token = await exchange(provider, app, code, flow.verifier, callbackUrl(url.origin, provider));
		const identity = await identify(provider, token);
		return identity ? { identity, next } : { refused: "no-email", next };
	} catch (error) {
		console.error(JSON.stringify({ signIn: provider, failed: String(error) }));
		return { refused: "failed", next };
	}
}

export function sameText(a: string, b: string): boolean {
	if (a.length !== b.length || a.length === 0) return false;
	let difference = 0;
	for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return difference === 0;
}

const REQUEST_MS = 15_000;

async function exchange(provider: Provider, app: App, code: string, verifier: string, redirectUri: string): Promise<string> {
	const response = await fetch(PROVIDERS[provider].token, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
		body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: "authorization_code" }),
		redirect: "manual",
		signal: AbortSignal.timeout(REQUEST_MS),
	});
	const body = (await response.json().catch(() => ({}))) as { access_token?: unknown; error?: unknown };
	if (!response.ok || typeof body.access_token !== "string") throw new Error(`the token exchange failed: ${response.status} ${String(body.error ?? "")}`);
	return body.access_token;
}

async function getJson(url: string, token: string): Promise<unknown> {
	const response = await fetch(url, {
		headers: { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": "tiny-harness" },
		redirect: "manual",
		signal: AbortSignal.timeout(REQUEST_MS),
	});
	if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
	return response.json();
}

// Who signed in, or undefined when the provider has no verified email for them. An account is found by its
// verified email, so signing in with Google and with GitHub reaches the same account.
async function identify(provider: Provider, token: string): Promise<Identity | undefined> {
	if (provider === "google") return googleIdentity(await getJson("https://openidconnect.googleapis.com/v1/userinfo", token));
	const [user, emails] = await Promise.all([getJson("https://api.github.com/user", token), getJson("https://api.github.com/user/emails", token)]);
	return githubIdentity(user, emails);
}

export function googleIdentity(info: unknown): Identity | undefined {
	const user = (info ?? {}) as { sub?: unknown; email?: unknown; email_verified?: unknown; name?: unknown; picture?: unknown };
	if (typeof user.sub !== "string" || typeof user.email !== "string" || user.email_verified !== true) return undefined;
	return { provider: "google", subject: user.sub, email: user.email.toLowerCase(), name: textOr(user.name, user.email), avatar: typeof user.picture === "string" ? user.picture : null };
}

export function githubIdentity(info: unknown, emails: unknown): Identity | undefined {
	const user = (info ?? {}) as { id?: unknown; login?: unknown; name?: unknown; avatar_url?: unknown };
	const list = Array.isArray(emails) ? (emails as { email?: unknown; primary?: unknown; verified?: unknown }[]) : [];
	const email = list.find((entry) => entry.primary === true && entry.verified === true)?.email;
	if (typeof user.id !== "number" || typeof email !== "string") return undefined;
	return { provider: "github", subject: String(user.id), email: email.toLowerCase(), name: textOr(user.name, textOr(user.login, email)), avatar: typeof user.avatar_url === "string" ? user.avatar_url : null };
}

const textOr = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : fallback);

// The hosts a stored picture may come from. The Worker fetches it for the page, which loads nothing from other sites.
export function avatarAllowed(address: string): boolean {
	try {
		const url = new URL(address);
		return url.protocol === "https:" && (url.hostname.endsWith(".googleusercontent.com") || url.hostname === "avatars.githubusercontent.com");
	} catch {
		return false;
	}
}
