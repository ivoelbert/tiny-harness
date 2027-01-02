// OAuth sign-in for MCP servers. The Registry runs each flow with the MCP SDK's client code, which does the
// discovery, PKCE, issuer checks, token exchange, and refresh. This file supplies what the SDK needs from its
// host: storage for one server's sign-in, the harness's description of itself as an OAuth client, and the rule
// for which addresses a flow may contact.
import {
	IssuerMismatchError,
	extractWWWAuthenticateParams,
	type FetchLike,
	type OAuthClientInformationContext,
	type OAuthClientMetadata,
	type OAuthClientProvider,
	type OAuthDiscoveryState,
	type StoredOAuthClientInformation,
	type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
// With their extensions, so that Node can load this file in the tests.
import type { OAuthApp } from "./catalog.ts";
import { publicHttpsProblem, validName } from "./mcp.ts";

// Where the provider sends the owner's browser back to. It is a static page that hands the result to the API.
export const CALLBACK_PATH = "/oauth/callback";
// Where the harness publishes its client description, for providers that accept a URL as the client ID.
export const CLIENT_DOCUMENT_PATH = "/oauth/client.json";

const SIGN_IN_MS = 10 * 60_000;
const REQUEST_MS = 20_000;

// Everything stored for one server's sign-in. It is sealed as a whole before it is written.
export type OAuthRecord = {
	// The harness's public address when the sign-in started. The provider redirects back to it.
	origin?: string;
	// Clients the harness registered itself, by the issuer of the authorization server that knows them.
	clients: Record<string, StoredOAuthClientInformation>;
	tokens?: StoredOAuthTokens;
	obtainedAt?: number;
	// What the server said about its authorization server when the sign-in started. The code is exchanged
	// only there, and so is a refresh token.
	discovery?: OAuthDiscoveryState;
	// The server answered without a credential, so there is nothing to sign in to.
	open?: true;
	// A sign-in the owner started and has not finished.
	pending?: { state: string; verifier?: string; createdAt: number };
};

// Thrown when a flow would need the owner's browser and none is there, as when a refresh token is refused.
export class NeedsSignIn extends Error {
	constructor() {
		super("the owner has to sign in again");
	}
}

const clientMetadata = (origin: string): OAuthClientMetadata => ({
	client_name: "tiny-harness",
	client_uri: origin,
	redirect_uris: [origin + CALLBACK_PATH],
	grant_types: ["authorization_code", "refresh_token"],
	response_types: ["code"],
	// A public client: it proves itself with PKCE, not with a secret.
	token_endpoint_auth_method: "none",
});

// The document served at CLIENT_DOCUMENT_PATH. Its address is the client ID.
export const clientDocument = (origin: string) => ({ client_id: origin + CLIENT_DOCUMENT_PATH, ...clientMetadata(origin) });

// The state value names the server, so the callback finds the sign-in it belongs to. A sign-in the Mac app
// started also says so, as `<server>.app.<random>`: the browser sheet that shows the provider's page is not
// signed in to the harness, so the callback page hands the provider's answer to the app at APP_CALLBACK, and
// the app finishes it at /api/oauth/finish with its own sign-in. Finishing stays a signed-in request either way,
// and only the account that started a sign-in holds its pending state.
export function newState(name: string, fromApp = false): string {
	const random = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
	return `${name}.${fromApp ? "app." : ""}${random.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export const APP_CALLBACK = "tinyharness://oauth";
// public/oauth-callback.js repeats this test, since the page cannot import this file.
export const APP_STATE = /^[a-z][a-z0-9-]{0,31}\.app\.[A-Za-z0-9_-]{43}$/;

export function serverOfState(state: string): string | undefined {
	const dot = state.indexOf(".");
	const name = state.slice(0, dot);
	return dot > 0 && validName(name) ? name : undefined;
}

// True when `state` is the one the pending sign-in was started with and that sign-in is still fresh.
export function pendingMatches(record: OAuthRecord, state: string, now: number): boolean {
	const pending = record.pending;
	if (!pending || now - pending.createdAt > SIGN_IN_MS || pending.state.length !== state.length) return false;
	let difference = 0;
	for (let i = 0; i < state.length; i++) difference |= state.charCodeAt(i) ^ pending.state.charCodeAt(i);
	return difference === 0;
}

// The SDK's view of one server's record. It only changes `record` in memory; the Registry stores it afterwards.
export class StoredProvider implements OAuthClientProvider {
	// Set when the flow reaches the point where the owner's browser must visit the provider.
	authorizationUrl: URL | undefined;

	private readonly name: string;
	private readonly record: OAuthRecord;
	// `app` is the deployment's OAuth app, for a built-in server whose provider requires one.
	// `interactive` is true only while the owner is signing in from the page, and `native` when the Mac app
	// started that sign-in.
	// `authorize` is what a built-in server's sign-in page needs to be asked besides the standard parameters.
	private readonly options: { app: OAuthApp | undefined; interactive: boolean; native?: boolean; authorize?: Record<string, string> };

	constructor(name: string, record: OAuthRecord, options: { app: OAuthApp | undefined; interactive: boolean; native?: boolean; authorize?: Record<string, string> }) {
		this.name = name;
		this.record = record;
		this.options = options;
	}

	get redirectUrl(): string {
		return this.record.origin + CALLBACK_PATH;
	}

	get clientMetadataUrl(): string | undefined {
		return this.options.app ? undefined : this.record.origin + CLIENT_DOCUMENT_PATH;
	}

	get clientMetadata(): OAuthClientMetadata {
		return clientMetadata(this.record.origin ?? "");
	}

	state(): string {
		if (!this.options.interactive) throw new NeedsSignIn();
		const state = newState(this.name, this.options.native);
		this.record.pending = { state, createdAt: Date.now() };
		return state;
	}

	clientInformation(ctx?: OAuthClientInformationContext): StoredOAuthClientInformation | undefined {
		const { app } = this.options;
		// The secret goes in the request body, the form every provider documents. Providers that list the
		// methods they accept, and do not list this one, get the SDK's choice instead.
		if (app) return { client_id: app.clientId, client_secret: app.clientSecret, token_endpoint_auth_method: "client_secret_post" } as StoredOAuthClientInformation;
		const issuer = ctx?.issuer ?? this.record.tokens?.issuer;
		return issuer ? this.record.clients[issuer] : undefined;
	}

	saveClientInformation(information: StoredOAuthClientInformation, ctx?: OAuthClientInformationContext): void {
		const issuer = ctx?.issuer ?? information.issuer;
		if (!this.options.app && issuer) this.record.clients[issuer] = information;
	}

	tokens(): StoredOAuthTokens | undefined {
		return this.record.tokens;
	}

	saveTokens(tokens: StoredOAuthTokens): void {
		this.record.tokens = tokens;
		this.record.obtainedAt = Date.now();
	}

	redirectToAuthorization(url: URL): void {
		if (!this.options.interactive) throw new NeedsSignIn();
		for (const [key, value] of Object.entries(this.options.authorize ?? {})) url.searchParams.set(key, value);
		this.authorizationUrl = url;
	}

	saveCodeVerifier(verifier: string): void {
		if (this.record.pending) this.record.pending.verifier = verifier;
	}

	codeVerifier(): string {
		const verifier = this.record.pending?.verifier;
		if (!verifier) throw new Error("no sign-in is in progress");
		return verifier;
	}

	invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
		if (scope === "all" || scope === "tokens") delete this.record.tokens;
		if (scope === "all" || scope === "client") this.record.clients = {};
		if (scope === "all" || scope === "verifier") delete this.record.pending;
		if (scope === "all" || scope === "discovery") delete this.record.discovery;
	}

	saveDiscoveryState(state: OAuthDiscoveryState): void {
		this.record.discovery = state;
	}

	discoveryState(): OAuthDiscoveryState | undefined {
		return this.record.discovery;
	}
}

// The fetch every OAuth request goes through. An MCP server chooses the addresses of its metadata and of its
// authorization server, so each one is checked, and a redirect is returned as it is instead of being followed.
export const guardedFetch: FetchLike = async (input, init) => {
	const url = new URL(String(input));
	const problem = publicHttpsProblem(url);
	if (problem) throw new Error(`refused to contact ${url.origin}, because an address in a sign-in ${problem}`);
	return fetch(url, { ...init, redirect: "manual", signal: init?.signal ?? AbortSignal.timeout(REQUEST_MS) });
};

// Asks the server, without any credential, how it wants to be signed in to. A server that requires OAuth
// answers 401 and names its metadata document and the scope it needs.
export async function challengeOf(serverUrl: string): Promise<{ resourceMetadataUrl?: URL; scope?: string; open?: true }> {
	try {
		const response = await guardedFetch(serverUrl, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		if (response.ok) return { open: true };
		if (response.status !== 401) return {};
		const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
		return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
	} catch {
		// The SDK then looks for the metadata at its standard addresses.
		return {};
	}
}

export function describeFailure(error: unknown): string {
	if (error instanceof IssuerMismatchError) return "the answer came from a different authorization server than the one the sign-in started with";
	const message = error instanceof Error ? error.message : String(error);
	// The SDK's words for a provider that neither registers clients on request nor takes a client document.
	if (/dynamic client registration/i.test(message)) {
		return "this service only accepts apps registered with it in advance, and tiny-harness isn’t one of them";
	}
	return message;
}
