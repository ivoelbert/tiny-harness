// Notifications on the iPhone. iOS suspends the app in the background, so the Worker sends them through Apple, in the
// words the Mac app gives its own (notice() in macos/Core/AppModel.swift). Each account's registry decides what is worth
// one and keeps the iPhones signed in to it.
import { numbered, parse } from "../public/markdown.js";
import type { News } from "./threads";

const TEAM = "MHPUSV6BZN";
const APP = "dev.tinyharness.ios";
const APPLE = "https://api.push.apple.com";
// Apple refuses a token older than an hour, and a provider that makes new ones more often than every 20 minutes.
export const TOKEN_MS = 40 * 60_000;

export type Notice = { session: string; title: string; subtitle?: string; body: string };

// The key for Apple's push service, two secrets of the Worker. Without them no iPhone is asked to allow notifications.
export function pushKey(env: Env) {
	const { APNS_KEY_ID: id, APNS_KEY: key } = env as { APNS_KEY_ID?: string; APNS_KEY?: string };
	return id && key ? { id: id.trim(), key } : undefined;
}

const encoded = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export async function signToken({ id, key }: { id: string; key: string }, now: number): Promise<string> {
	// A form can lose the line breaks of the .p8 file, or keep them as \n.
	const der = Uint8Array.from(atob(key.replace(/-----[^-]+-----|\\n|\s/g, "")), char => char.charCodeAt(0));
	const signer = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
	const text = [{ alg: "ES256", kid: id }, { iss: TEAM, iat: Math.floor(now / 1000) }].map(part => encoded(new TextEncoder().encode(JSON.stringify(part)))).join(".");
	return `${text}.${encoded(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, new TextEncoder().encode(text))))}`;
}

// Apple's answer, or why there was none.
async function post(token: string | undefined, device: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; reason: string }> {
	try {
		const response = await fetch(`${APPLE}/3/device/${device}`, {
			method: "POST", signal: AbortSignal.timeout(10_000), body: JSON.stringify(body),
			headers: { ...(token && { authorization: `bearer ${token}` }), "apns-topic": APP, "apns-push-type": "alert", ...headers },
		});
		const text = await response.text();
		return { status: response.status, reason: /"reason":\s*"(\w+)"/.exec(text)?.[1] ?? text.slice(0, 200) };
	} catch (error) {
		return { status: 0, reason: String(error) };
	}
}

// `gone` is an iPhone that no longer has the app, and `retry` a failure that can pass.
export async function push(token: string, device: string, { session, title, subtitle, body }: Notice): Promise<"sent" | "gone" | "retry" | "refused"> {
	const { status, reason } = await post(token, device, {
		"apns-priority": "10",
		// An iPhone that is off for longer shows it in the app's list instead.
		"apns-expiration": String(Math.floor(Date.now() / 1000) + 86_400),
		// The newest about a session takes the place of the one before.
		"apns-collapse-id": session.slice(0, 64),
	}, { aps: { alert: { title, ...(subtitle && { subtitle }), body }, sound: "default", "thread-id": session }, session });
	if (status === 200) return "sent";
	if (status === 410 || reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") return "gone";
	console.error(JSON.stringify({ push: "Apple refused a notification", status, reason }));
	return status === 0 || status === 403 || status === 429 || status >= 500 ? "retry" : "refused";
}

// Whether Apple takes the key, for the operator. No iPhone has this address, so a good key is told just that.
export async function checkPush(token: string | undefined) {
	const { status, reason } = await post(token, "0".repeat(64), {}, { aps: { alert: "" } });
	return { status: !token ? "disabled" : reason === "BadDeviceToken" ? "ready" : status === 0 ? "unreachable" : "refused", apple: { status, reason } };
}

type Inline = { type: string; text?: string; inline?: Inline[] };
type Block = { type: string; inline?: Inline[]; blocks?: Block[]; items?: { depth: number; number?: number; inline: Inline[] }[] };

// How a reply begins, as plain text (Markdown.opening in macos/Core). Headings, code, tables and pictures say little in
// a few lines and are left out.
export function opening(text: string): string {
	const plain = (nodes: Inline[]): string => nodes.map(node => node.text ?? plain(node.inline ?? [])).join("");
	const line = (nodes: Inline[]) => plain(nodes).replaceAll("\n", " ").trim();
	const lines = (blocks: Block[]): string[] => blocks.flatMap(block => {
		if (block.type === "paragraph") return [line(block.inline!)];
		if (block.type === "quote") return lines(block.blocks!);
		if (block.type !== "list") return [];
		const numbers = numbered(block.items) as (number | undefined)[];
		return block.items!.map((item, i) => (numbers[i] === undefined ? "• " : `${numbers[i]}. `) + line(item.inline));
	});
	const words = text.split("\n").filter(line => !line.trim().startsWith("![")).join("\n");
	const all = [...lines(parse(words)).filter(Boolean).join("\n")];
	return all.length > 400 ? all.slice(0, 400).join("") + "…" : all.join("");
}

// What the notification says. `by` wrote to the person, and without it work they asked for ended.
export function notice(session: string, name: string, news: News, by?: string): Notice {
	const title = !name ? "New session" : name.length >= 80 ? name + "…" : name;
	const text = news.kind === "answer" ? opening(news.text ?? "") : news.text ?? "";
	if (by) return text ? { session, title, subtitle: `${by} mentioned you`, body: text } : { session, title, body: `${by} mentioned you.` };
	if (news.kind === "failed") return { session, title, subtitle: "Failed", body: text || "Open the session to see what happened." };
	if (news.kind === "question") return { session, title, subtitle: "Waits for your answer", body: text };
	return { session, title, body: text || "The agent finished." };
}
