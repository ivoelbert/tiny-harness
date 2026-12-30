// What starts a workflow when something happens in any service, without a word about any one of them here. There are
// two ways to hear of it, and the agent that writes the workflow picks one and describes it as data:
//   { event: "mcp", server, name, arguments, … }  an event a connected MCP server offers. The harness subscribes itself
//   { event: "webhook", from, check, id, … }      a request the service sends to an address of the workflow's own
// Both say in `when` what happens, in words for the person, and can have a `where` that must fit and a `title` for the
// run. This file has no storage or network code: it checks a rule, whether a request is genuine, and whether it fits.
// listen.ts does the rest. GitHub's own events are in triggers.ts.

// A request is genuine when its `token` header is the secret, or its `signature` header is a keyed hash of what the
// service signs. Without a check it follows Standard Webhooks, which many services do.
type Signature = { signature: string; prefix?: string; signed?: string; time?: string; hash?: "sha256" | "sha1" | "sha512"; encoding?: "hex" | "base64"; key?: "text" | "base64" };
export type Check = { token: string; prefix?: string } | Signature;
// Whatever the event's own schema asks for.
export type Arguments = object;
type Scalar = string | number | boolean | null;
type Words = { when: string; where?: Record<string, Scalar[]>; title?: string };
export type McpRule = Words & { event: "mcp"; server: string; name: string; arguments?: Arguments };
// `id` is where a request says which one it is, so that one sent twice counts once. `secret` names a project secret, for
// a service that makes its own. Otherwise the workflow has one of its own.
export type WebhookRule = Words & { event: "webhook"; from: string; check?: Check; id?: string; secret?: string };
export type HappeningRule = McpRule | WebhookRule;

const STANDARD: Signature = { signature: "webhook-signature", time: "webhook-timestamp", signed: "{header:webhook-id}.{time}.{body}", encoding: "base64", prefix: "v1,", key: "base64" };
// How far a signed time may be from now, so that an old request can't be sent again.
const MAX_AGE_MS = 300_000;

// ---- Checking a rule ----

export const HAPPENING_HELP = `See "When something happens in a service" in tiny workflows --help.`;
class Refusal extends Error {}
const line = (value: unknown, name: string, max = 200) => {
	const text = typeof value === "string" ? value.trim() : "";
	if (!text || text.length > max || /\p{Cc}/u.test(text)) throw new Refusal(`"${name}" is text of up to ${max} characters.`);
	return text;
};
const header = (value: unknown, name: string) => {
	const text = line(value, name, 100).toLowerCase();
	if (!/^[a-z0-9_-]+$/.test(text)) throw new Refusal(`"${name}" is the name of a header, such as "x-signature".`);
	return text;
};
// Where a value is: a header, or a path into the payload.
const place = (value: unknown, name: string) => {
	const text = line(value, name);
	return /^header:/i.test(text) ? `header:${header(text.slice(7), name)}` : text;
};
const only = (input: object, where: string, ...keys: string[]) => {
	const other = Object.keys(input).filter(key => !keys.includes(key));
	if (other.length) throw new Refusal(`${where} has no ${other.map(key => JSON.stringify(key)).join(", ")}. Its fields are ${keys.join(", ")}.`);
};
const object = (value: unknown, name: string): Record<string, unknown> => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Refusal(`"${name}" is an object.`);
	return value as Record<string, unknown>;
};
const oneOf = <T extends string>(value: unknown, name: string, ...options: T[]): T => {
	if (!options.includes(value as T)) throw new Refusal(`"${name}" is one of ${options.join(", ")}.`);
	return value as T;
};

function parseCheck(input: unknown): Check {
	const given = object(input, "check"), prefix = given.prefix === undefined ? undefined : String(given.prefix).slice(0, 40);
	if (given.token !== undefined) {
		only(given, `"check" with a token`, "token", "prefix");
		return { token: header(given.token, "token"), ...(prefix && { prefix }) };
	}
	only(given, `"check"`, "signature", "prefix", "signed", "time", "hash", "encoding", "key");
	const { signed, time } = given;
	if (signed !== undefined && !/\{body\}/.test(line(signed, "signed"))) throw new Refusal(`"signed" says what the service signs and has {body} in it, such as "{time}.{body}".`);
	if (/\{(?!(body|time|url|method|header:[\w-]+)\})/.test(String(signed ?? ""))) throw new Refusal(`"signed" can use {body}, {time}, {url}, {method} and {header:NAME}.`);
	if (/\{time\}/.test(String(signed ?? "")) && time === undefined) throw new Refusal(`"signed" uses {time}, so "time" says where it is: a header, or "part:t" for t=… in the signature header.`);
	return {
		signature: header(given.signature, "signature"), ...(prefix && { prefix }), ...(signed !== undefined && { signed: signed as string }),
		...(time !== undefined && { time: /^part:/.test(String(time)) ? line(time, "time", 40) : header(time, "time") }),
		...(given.hash !== undefined && { hash: oneOf(given.hash, "hash", "sha256", "sha1", "sha512") }),
		...(given.encoding !== undefined && { encoding: oneOf(given.encoding, "encoding", "hex", "base64") }),
		...(given.key !== undefined && { key: oneOf(given.key, "key", "text", "base64") }),
	};
}

function parseWhere(input: unknown): Record<string, Scalar[]> {
	const entries = Object.entries(object(input, "where"));
	if (entries.length > 10) throw new Refusal(`"where" has up to 10 conditions.`);
	return Object.fromEntries(entries.map(([key, value]) => {
		const values = Array.isArray(value) ? value : [value];
		if (!values.length || values.length > 20 || !values.every(one => one === null || ["string", "number", "boolean"].includes(typeof one))) throw new Refusal(`In "where", ${JSON.stringify(key)} is the value it must have, or a list of up to 20 it can have.`);
		return [place(key, "where"), values as Scalar[]];
	}));
}

export const isHappening = (input: object): boolean => "event" in input && (input.event === "mcp" || input.event === "webhook");

export function parseHappening(input: Record<string, unknown>): HappeningRule | { error: string } {
	try {
		const words = {
			// "When a payment fails" reads "when a payment fails".
			when: line(input.when, "when", 120).replace(/^when\s+/i, "").replace(/\.$/, ""),
			...(input.where !== undefined && { where: parseWhere(input.where) }), ...(input.title !== undefined && { title: place(input.title, "title") }),
		};
		if (input.event === "mcp") {
			only(input, "An mcp event", "event", "server", "name", "arguments", "when", "where", "title");
			const args = input.arguments === undefined ? undefined : object(input.arguments, "arguments");
			if (JSON.stringify(args ?? {}).length > 10_000) throw new Refusal(`"arguments" is too long.`);
			return { event: "mcp", server: line(input.server, "server", 64).toLowerCase(), name: line(input.name, "name"), ...(args && { arguments: args }), ...words };
		}
		only(input, "A webhook", "event", "from", "check", "id", "secret", "when", "where", "title");
		const { secret } = input;
		if (secret !== undefined && (typeof secret !== "string" || !/^[A-Z_][A-Z0-9_]{0,63}$/.test(secret))) throw new Refusal(`"secret" is the name of a project secret, such as "STRIPE_WEBHOOK_SECRET". Never its value.`);
		return {
			event: "webhook", from: line(input.from, "from", 40), ...(input.check !== undefined && { check: parseCheck(input.check) }),
			...(input.id !== undefined && { id: place(input.id, "id") }), ...(secret !== undefined && { secret }), ...words,
		};
	} catch (error) {
		if (error instanceof Refusal) return { error: `${error.message} ${HAPPENING_HELP}` };
		throw error;
	}
}

// What a rule listens to, for whoever approves it.
export function listensTo(rule: HappeningRule): string {
	const lines = rule.event === "mcp" ? [`Event ${rule.name} of ${rule.server}`, ...Object.entries(rule.arguments ?? {}).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)]
		: [`Webhook from ${rule.from}`, rule.check && "token" in rule.check ? `Checked by the secret in ${rule.check.token}` : `Checked by the signature in ${((rule.check ?? STANDARD) as Signature).signature}`, ...(rule.secret ? [`Project secret ${rule.secret}`] : [])];
	return [...lines, ...Object.entries(rule.where ?? {}).map(([key, values]) => `Only when ${key} is ${values.map(value => JSON.stringify(value)).join(" or ")}`)].join("\n");
}

// ---- Is it genuine? ----

const bytes = new TextEncoder();
const HASHES = { sha256: "SHA-256", sha1: "SHA-1", sha512: "SHA-512" };
function same(one: string, other: string) {
	if (one.length !== other.length) return false;
	let different = 0;
	for (let i = 0; i < one.length; i++) different |= one.charCodeAt(i) ^ other.charCodeAt(i);
	return !different;
}

// Why a request can't be trusted, or undefined when it is genuine.
export async function doubt(check: Check = STANDARD, request: { method: string; url: string; headers: Headers; body: Uint8Array }, secret: string, now = Date.now()): Promise<string | undefined> {
	const read = (name: string) => request.headers.get(name) ?? "";
	if ("token" in check) return !read(check.token) ? `It had no ${check.token} header.` : same(read(check.token), (check.prefix ?? "") + secret) ? undefined : `The secret in ${check.token} was wrong.`;
	const given = read(check.signature);
	if (!given) return `It had no ${check.signature} header.`;
	let time = "";
	if (check.time) {
		const parts = Object.fromEntries(given.split(",").map(part => part.trim().split(/=(.*)/s).slice(0, 2)));
		time = check.time.startsWith("part:") ? parts[check.time.slice(5)] ?? "" : read(check.time);
		const at = /^\d+$/.test(time) ? Number(time) * (time.length > 11 ? 1 : 1000) : Date.parse(time);
		if (!(Math.abs(now - at) <= MAX_AGE_MS)) return "Its time was missing, or more than 5 minutes off.";
	}
	// The body is signed as the bytes that came, whatever they are.
	const pieces = (check.signed ?? "{body}").split(/(\{(?:body|time|url|method|header:[\w-]+)\})/).map(piece =>
		piece === "{body}" ? request.body : bytes.encode(piece === "{time}" ? time : piece === "{url}" ? request.url : piece === "{method}" ? request.method : piece.startsWith("{header:") ? read(piece.slice(8, -1)) : piece));
	const signed = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
	pieces.reduce((at, piece) => (signed.set(piece, at), at + piece.length), 0);
	let raw = bytes.encode(secret);
	if (check.key === "base64") {
		try {
			raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), char => char.charCodeAt(0));
		} catch {
			return "The secret isn’t in base64, which this service needs.";
		}
	}
	const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: HASHES[check.hash ?? "sha256"] }, false, ["sign"]);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed)), prefix = check.prefix ?? "";
	const hex = check.encoding !== "base64", want = hex ? Array.from(mac, byte => byte.toString(16).padStart(2, "0")).join("") : btoa(String.fromCharCode(...mac));
	// A header can hold several signatures, as while a service changes its secret.
	const fits = [given, ...given.split(" "), ...given.split(/[ ,]+/)].some(one => one.startsWith(prefix) && same(hex ? one.slice(prefix.length).toLowerCase() : one.slice(prefix.length), want));
	return fits ? undefined : `The signature in ${check.signature} was wrong.`;
}

// ---- What it says ----

export function parseBody(type: string, text: string): unknown {
	if (/x-www-form-urlencoded/i.test(type)) return Object.fromEntries(new URLSearchParams(text));
	try {
		return JSON.parse(text);
	} catch {
		return text.replaceAll("\0", "");
	}
}

function walk(value: unknown, path: string[]): unknown[] {
	if (!path.length) return Array.isArray(value) ? value : [value];
	const [key, ...rest] = path;
	if (Array.isArray(value)) return /^\d+$/.test(key) ? walk(value[Number(key)], rest) : value.flatMap(one => walk(one, path));
	return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? walk((value as Record<string, unknown>)[key], rest) : [];
}
// The values at a place. Through a list, those of everything in it.
export const readAt = (at: string, payload: unknown, headers?: Headers): unknown[] => {
	if (!at.startsWith("header:")) return walk(payload, at.split("."));
	const value = headers?.get(at.slice(7));
	return value === null || value === undefined ? [] : [value];
};

// Why it isn't what a workflow waits for, or undefined when it is.
export function misfit({ where = {} }: HappeningRule, payload: unknown, headers?: Headers): string | undefined {
	for (const [at, values] of Object.entries(where)) {
		const found = readAt(at, payload, headers);
		if (!found.some(value => values.includes(value as Scalar))) return `Didn’t fit: ${at.replace("header:", "")} was ${found.length ? found.map(value => JSON.stringify(value)).join(", ").slice(0, 100) : "missing"}`;
	}
}

// On one line, so that it can't pass for more than a title.
export function titleOf({ title }: HappeningRule, payload: unknown, headers?: Headers): string {
	const [found] = title ? readAt(title, payload, headers) : [];
	return ["string", "number"].includes(typeof found) ? String(found).replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 80) : "";
}

// The payload as steps get it, in JSON that a command can hold in a variable. A long one keeps its shape and loses the
// ends of its longest texts and lists.
const MAX_EVENT = 40_000;
export function eventText(payload: unknown): string {
	for (const [text, items] of [[Infinity, Infinity], [4000, 100], [1000, 30], [300, 10], [100, 3]]) {
		const written = typeof payload === "string" ? cut(payload, text === Infinity ? MAX_EVENT / 4 : text) : JSON.stringify(payload, (_, value) => typeof value === "string" ? cut(value, text) : Array.isArray(value) && value.length > items ? value.slice(0, items) : value, 1);
		if (bytes.encode(written).length <= MAX_EVENT) return written;
	}
	return JSON.stringify({ shortened: JSON.stringify(payload).slice(0, MAX_EVENT / 8) });
}
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}… (shortened)` : text;
