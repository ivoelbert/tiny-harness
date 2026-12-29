// A live web preview: a web app that runs in the session's own workspace, opened in the person's browser. It is the real
// page and not a picture of one, so its code runs on their device. It must never run on the harness's own address, where
// it could act as them, and one session's app must not reach another's. So every session's app has a hostname of its own
// on a domain that is used for nothing else. It answers only to a browser its owner opened it in, and only while they
// have it open. A name on that domain never reaches the harness's pages or API, and no other name reaches an app.
//
// An app is often more than one server. The agent names the others its page calls, and they answer at the same origin,
// below /.tiny/port/, because the page's calls to localhost are led there (webPage.ts). As on localhost they share
// cookies. A page of another server, such as a sign-in or an admin, takes the root of the origin until the person leaves it.
//
//   browser ── <session>.<preview domain> ── the harness's Worker ── Session ── bridge in the workspace ── dev servers
import { PAGE_PATH, PAGE_SCRIPT, portPath } from "./webPage.ts";
import { sameText, sha256 } from "./signin.ts";

// `ports` starts with the page's own. `returns` says that tiny started the server, and can do so again after a sleep.
export type WebChoice = { ports: number[]; path: string; name: string; phone?: boolean; returns?: boolean };
// `key` is what the person's browser holds. `home` is the harness's address they use, and `origin` the app's. The app
// answers until `until`, which moves on while they have it open. `asked` is when the harness last heard from them, signed
// in. `used` is when they last did something in it, and
// `missed` is a port that the page asked for and the agent didn't name. After a sleep the server `waits` to be started
// again, and `gone` are the secrets it then had to do without.
export type Web = WebChoice & { preview: string; key: string; home?: string; origin?: string; until: number; asked: number; used: number; missed?: number; waits?: boolean; gone?: string[] };
// What the agent started, to start again after a sleep: the command, where, and the names of the secrets it had.
export type WebStart = { command: string; folder: string; secrets: string[] };

export const OPEN_MS = 5 * 60_000;
// An app in a tab of its own, without the harness beside it, stays open this long at most before it asks there again.
export const ALONE_MS = 12 * 3_600_000;
// Someone who used the app this recently keeps the workspace awake.
export const USED_MS = 15 * 60_000;

// ---- Names ----

// The one setting: a domain for previews and nothing else, such as example-previews.com, whose every name leads to this
// Worker. While it is empty there are no web previews.
export const webDomain = (env: Env) => (env as { PREVIEW_DOMAIN?: string }).PREVIEW_DOMAIN?.toLowerCase();
// Which app a request is for. It is "" for a name on the domain that can't be one, and undefined for the harness's own.
export function webName(env: Env, { host }: URL): string | undefined {
	const domain = webDomain(env), name = host.toLowerCase().replace(/\.(?=:|$)/, "");
	if (!domain || (name !== domain && !name.endsWith(`.${domain}`))) return;
	return name.slice(0, -domain.length - 1);
}

// A name is one DNS label, because the domain's certificate covers no deeper ones: the session's object in 52 letters,
// so that nothing has to be looked up, and 11 random ones, so that nobody can guess it who knows the session.
const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";
export function newWebName(session: string): string {
	const bits = BigInt(`0x${session}`), random = crypto.getRandomValues(new Uint8Array(11));
	return Array.from({ length: 52 }, (_, index) => LETTERS[Number(bits >> BigInt(5 * (51 - index)) & 31n)]).join("") + Array.from(random, byte => LETTERS[byte & 31]).join("");
}
export function sessionOfName(name: string): string | undefined {
	if (!/^[a-z2-7]{63}$/.test(name)) return;
	const bits = [...name.slice(0, 52)].reduce((sum, letter) => sum << 5n | BigInt(LETTERS.indexOf(letter)), 0n);
	return bits >> 256n ? undefined : bits.toString(16).padStart(64, "0");
}

const printable = (value: unknown, limit: number): value is string => typeof value === "string" && !!value.trim() && value.length <= limit && !/[\0-\x1f\x7f]/.test(value);
export function parseWeb(text: string): WebChoice | undefined {
	let value: Record<string, unknown> | null;
	try { value = JSON.parse(text); } catch { return; }
	const { ports, path = "/", name, phone, returns } = value ?? {};
	if (!Array.isArray(ports) || !ports.length || ports.length > MAX_PORTS || new Set(ports).size < ports.length) return;
	if (!ports.every(port => Number.isInteger(port) && port > 0 && port < 65536 && (port < CHECK_PORT || port > CHECK_PORT + MAX_PORTS))) return;
	if (!printable(path, 2000) || !/^\/(?![/\\])/.test(path) || !printable(name, 200)) return;
	return { ports, path, name: name.trim(), ...(phone === true && { phone }), ...(returns === true && { returns }) };
}

export function parseStart(text: string): Omit<WebStart, "secrets"> | undefined {
	let value: Record<string, unknown> | null;
	try { value = JSON.parse(text); } catch { return; }
	const { command, folder } = value ?? {};
	if (typeof command === "string" && command.trim() && command.length <= 20_000 && !command.includes("\0") && printable(folder, 4096) && folder.startsWith("/")) return { command, folder };
}

// ---- In the workspace ----

// Most dev servers listen on the machine's own loopback, on IPv4 or IPv6, where the harness can't reach them. The bridge
// passes connections on, untouched: the first port of the app at PIPE_PORT, and each other one at the next. At
// CHECK_PORT it says which of the servers are down, without a request that would show in their logs.
export const MAX_PORTS = 8;
export const CHECK_PORT = 46870, PIPE_PORT = CHECK_PORT + 1;
export const BRIDGE = String.raw`
import { connect, createServer } from "node:net";
import http from "node:http";
const ports = process.argv[2].split(",").map(Number);
function reach(port, then, hosts = ["127.0.0.1", "::1"]) {
	const socket = connect({ port, host: hosts[0] });
	socket.once("connect", () => { socket.removeAllListeners("error"); then(socket); });
	socket.once("error", () => { socket.destroy(); hosts.length > 1 ? reach(port, then, hosts.slice(1)) : then(); });
}
ports.forEach((port, index) => createServer({ allowHalfOpen: true }, (from) => {
	from.on("error", () => from.destroy());
	from.pause();
	reach(port, (to) => {
		if (!to) {
			from.resume();
			return from.end("HTTP/1.1 502 Bad Gateway\r\nx-tiny-web: down\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
		}
		for (const [one, other] of [[from, to], [to, from]]) {
			one.setNoDelay(true);
			one.on("error", () => other.destroy());
			one.on("close", () => other.destroy());
			one.pipe(other);
		}
	});
}).listen(${PIPE_PORT} + index, "0.0.0.0"));
http.createServer(async (request, response) => {
	const up = await Promise.all(ports.map((port) => new Promise((resolve) => reach(port, (to) => { to?.destroy(); resolve(!!to); }))));
	response.writeHead(200, { "x-tiny-web": ports.join() }).end(ports.filter((port, index) => !up[index]).join());
}).listen(${CHECK_PORT}, "0.0.0.0");
`.trimStart();

// $1 is the program and $2 the ports, with commas between them. It replaces the bridge that was there and returns once the new one
// answers. It has to outlive the command that starts it. A disk restored after a sleep still has the last one's PID,
// which may be anything by now.
export const START_BRIDGE = `mkdir -p /tmp/tiny-web && cd /tmp/tiny-web || exit 1
last=$(cat pid 2>/dev/null)
[ -n "$last" ] && ps -p "$last" -o args= | grep -q /tmp/tiny-web/bridge.mjs && kill "$last"
printf %s "$1" > bridge.mjs
for try in 1 2 3; do
	nohup node /tmp/tiny-web/bridge.mjs "$2" >log 2>&1 </dev/null &
	echo $! > pid
	for wait in $(seq 40); do
		sleep 0.1
		[ "$(curl -s -o /dev/null -D - --max-time 1 http://127.0.0.1:${CHECK_PORT}/ | tr -d '\\r' | sed -n 's/^x-tiny-web: //p')" = "$2" ] && exit 0
		kill -0 $! 2>/dev/null || break
	done
done
cat log; exit 1`;

// ---- Between the browser and the app ----

// Neither the app nor its page sees these. The second is the port whose pages the origin shows.
const COOKIE = "__Host-tiny-web", ROOT_COOKIE = "__Host-tiny-port";
export const OPEN_PATH = "/.tiny/open", READY_PATH = "/.tiny/ready";

const cookies = (headers: Headers) => (headers.get("cookie") ?? "").split(/;\s*/).filter(Boolean);
export const webKey = (headers: Headers) => cookies(headers).find(cookie => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";

// The app is seen in a frame of the harness, which is another site. Browsers keep a cookie there only if it asks to be
// kept for that site alone (Partitioned), and send it only with SameSite=None. `stranger` does what SameSite did.
const FRAMED = "; Secure; SameSite=None; Partitioned";
const ours = (name: string, value: string | number, more = "") => `${name}=${value}; Path=/; HttpOnly${more}${FRAMED}`;

// Opens the app in a browser: the harness gives its owner this address, which sets the cookie and goes on to the page. It
// is good for two minutes and for this app only, since addresses end up in histories and logs. The key never does.
const PASS_MS = 2 * 60_000;
export async function webLink({ key, origin, ports: [port], path }: Web, to = portPath(port) + path) {
	const until = Date.now() + PASS_MS;
	return `${origin}${OPEN_PATH}?pass=${until}.${await sha256(`${key}.${until}`)}&to=${encodeURIComponent(to)}`;
}
export async function webEnter({ key, origin }: Web, { searchParams }: URL): Promise<Response | undefined> {
	const [, until, proof] = /^(\d{13})\.([\w-]{43})$/.exec(searchParams.get("pass") ?? "") ?? [];
	if (!until || Date.now() > Number(until) || !sameText(proof, await sha256(`${key}.${until}`))) return;
	// Only the next request shows whether the browser kept the cookie.
	return moved(`${origin}${READY_PATH}?to=${encodeURIComponent(webPath(searchParams))}`, ours(COOKIE, key, "; Max-Age=31536000"));
}
export const webPath = (search: URLSearchParams) => /^\/[^\0-\x1f]*$/.exec(search.get("to") ?? "")?.[0] ?? "/";
export const moved = (to: string, cookie?: string) => new Response(null, { status: 302, headers: { location: to, "cache-control": "no-store", "referrer-policy": "no-referrer", ...(cookie && { "set-cookie": cookie }) } });

// The browser keeps the app's cookies under a name that starts with __Host-, which it accepts from this hostname alone.
// Any other cookie comes from another session's app, which can set one for the whole domain, and is dropped. Such a
// name allows no path but /, so the app's own path stands in it: __Host-app:%2Fadmin:csrf. In the page, webPage.ts does
// the same.
export const KEPT = "__Host-app:";
export function keepCookie(text: string, asked: string): string {
	const [pair, ...rules] = text.split(";"), cut = pair.indexOf("=");
	let path = "";
	const rest = rules.map(rule => rule.trim()).filter(rule => {
		const [, name, value = ""] = /^([^=]*?)\s*(?:=\s*([^]*))?$/.exec(rule)!;
		if (/^path$/i.test(name)) path = value;
		return rule && !/^(path|domain|samesite|secure|partitioned)$/i.test(name);
	});
	if (!path.startsWith("/")) path = asked.slice(0, Math.max(1, asked.lastIndexOf("/")));
	return [`${KEPT}${path === "/" ? "" : encodeURIComponent(path)}:${pair.slice(0, Math.max(cut, 0)).trim()}=${pair.slice(cut + 1).trim()}`, "Path=/", ...rest].join("; ") + FRAMED;
}
function appCookies(headers: Headers, path: string): string[] {
	const at = encodeURIComponent(path);
	return cookies(headers).flatMap(cookie => {
		const [, place, name, value] = /^__Host-app:([^:=]*):([^=]*)=([^]*)$/.exec(cookie) ?? [];
		if (value === undefined || (place && at !== place && !at.startsWith(place.endsWith("%2F") ? place : `${place}%2F`))) return [];
		return [{ place, text: name ? `${name}=${value}` : value }];
	}).sort((a, b) => b.place.length - a.place.length).map(({ text }) => text);
}

// Every other page on the internet is a stranger to the app: the browser could send the cookie along with their requests
// too. They may only lead here by a link, as a sign-in at another site does. Every other name on the preview domain is
// another session's app, and may not even do that.
export function stranger(request: Request, origin: string): boolean {
	const { headers } = request;
	const from = headers.get("origin"), site = headers.get("sec-fetch-site");
	if (headers.get("upgrade")?.toLowerCase() === "websocket") return from !== origin;
	if (from !== null && from !== origin && !(from === "null" && site === "same-origin")) return true;
	const follows = request.method === "GET" && headers.get("sec-fetch-mode") === "navigate";
	return site === "same-site" || (!follows && site === "cross-site");
}

// Which of the app's ports a request is for. A page that asks another one by name says so in the path. What the files
// of that server ask for, such as the fonts of its stylesheet, only shows in where they were asked from.
export function portOf(path: string, headers: Headers, ports: number[]): { port: number; root: number; path: string; named: boolean } {
	const shown = Number(cookies(headers).find(cookie => cookie.startsWith(`${ROOT_COOKIE}=`))?.slice(ROOT_COOKIE.length + 1));
	const root = ports.includes(shown) ? shown : ports[0];
	const [, port, rest] = PORT_PATH.exec(path) ?? [];
	if (port) return { port: Number(port), root, path: rest ?? "", named: true };
	const [, asker] = headers.get("sec-fetch-mode") === "navigate" ? [] : PORT_PATH.exec(pathOf(headers.get("referer"))) ?? [];
	return { port: ports.includes(Number(asker)) ? Number(asker) : root, root, path, named: false };
}
const PORT_PATH = /^\/\.tiny\/port\/(\d{1,5})(\/.*)?$/;
const pathOf = (address: string | null) => { try { return new URL(address!).pathname; } catch { return ""; } };

// Whether the answer is a page to look at. Only those get the script that leads their calls (webPage.ts).
const isPage = (headers: Headers) => /^(document|iframe|frame)$/.test(headers.get("sec-fetch-dest") ?? "");

// The app sees what it would on the machine it runs on: a request from a browser to localhost. Dev servers refuse other
// names, and the key is not for the app to know. `root` is the port of the page that asks, and `path` what it asks for.
export function toApp(headers: Headers, origin: string, root: number, path: string): Headers {
	const local = `http://localhost:${root}`, out = new Headers();
	for (const [name, value] of headers) if (!/^(cookie|host|cf-|cdn-loop$|x-tiny-|x-forwarded-|x-real-ip$|true-client-ip$)/.test(name)) out.set(name, value);
	const own = appCookies(headers, path);
	if (own.length) out.set("cookie", own.join("; "));
	if (headers.has("origin")) out.set("origin", local);
	// The harness around it is not the app's to see: it is opened as if from the address bar.
	if (headers.get("sec-fetch-site") === "cross-site" && headers.get("sec-fetch-mode") === "navigate") {
		out.set("sec-fetch-site", "none");
		if (out.get("sec-fetch-dest") === "iframe") out.set("sec-fetch-dest", "document");
	}
	const referer = headers.get("referer");
	if (referer?.startsWith(`${origin}/`)) {
		const path = referer.slice(origin.length), [, port] = PORT_PATH.exec(pathOf(referer)) ?? [];
		out.set("referer", port ? `http://localhost:${port}${path.slice(portPath(port).length)}` : local + path);
	} else out.delete("referer");
	if (isPage(headers)) out.set("accept-encoding", "identity");
	return out;
}

type Seen = { port: number; ports: number[]; origin: string; home: string; path: string; named?: boolean };
const LOCAL = String.raw`(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])`;
const LOCATION = new RegExp(`^(https?:)?//${LOCAL}(?::(\\d+))?(?=[/?#]|$)`, "i");

// What the app answers, for the origin it is seen at. Only the harness may show it in a frame.
export function fromApp(headers: Headers, { port, ports, origin, home, path, named }: Seen): Headers {
	const out = new Headers(headers);
	// Clearing cookies reaches the whole domain: the key of this app, and the apps of other sessions.
	for (const name of ["x-frame-options", "clear-site-data", "set-cookie", "x-tiny-web"]) out.delete(name);
	for (const cookie of headers.getSetCookie()) out.append("set-cookie", keepCookie(cookie, path));
	const place = headers.get("location"), base = named ? portPath(port) : "";
	if (place) {
		const to = LOCATION.exec(place), target = to && Number(to[2] ?? 80);
		if (to) out.set("location", `${origin}${target === port ? base : portPath(target!)}${place.slice(to[0].length)}`);
		else if (named && /^\/(?!\/)/.test(place)) out.set("location", base + place);
	}
	const policy = headers.get("content-security-policy");
	if (policy) out.set("content-security-policy", policy.replace(/(^|[;,])\s*frame-ancestors[^;,]*;?/gi, "$1")
		.replace(new RegExp(`(?:(http|ws)s?://)?${LOCAL}:(?:\\d+|\\*)`, "gi"), (_, scheme) => scheme?.toLowerCase() === "ws" ? origin.replace(/^http/, "ws") : origin));
	out.append("content-security-policy", `frame-ancestors ${home} ${origin}`);
	// The same path is another file on another port, and a browser that has kept one must not show it for the other.
	if (ports.length > 1) out.append("vary", "cookie");
	return out;
}

// Adds the script to a page, and leads what its own markup names on this machine, which loads before a script could.
export function preparePage(response: Response, asked: Headers, { port, ports, origin }: Seen): Response {
	const { headers } = response, type = headers.get("content-type") ?? "";
	if (!response.body || !isPage(asked) || !/^text\/html\b/i.test(type) || /utf-16/i.test(type) || !/^(identity)?$/i.test(headers.get("content-encoding") ?? "")) return response;
	for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
	// Another port's page can have the same address, and what is added here changes.
	headers.set("cache-control", "no-cache");
	const { nonce, inline } = allowScript(headers, origin), signed = nonce ? ` nonce="${nonce}"` : "";
	let added = `<script src="${PAGE_PATH}" data-port="${port}"${ports.length > 1 ? " data-several" : ""}${signed}></script>`;
	// Modules of another server name each other by path, such as /src/main.js, which here would be a file of this one.
	if (ports.length > 1 && inline) {
		const others = ports.filter(other => other !== port).map(other => `${origin}${portPath(other)}/`);
		const imports = Object.fromEntries(others.flatMap(to => ["localhost", "127.0.0.1", "[::1]"].map(host => [`http://${host}:${/(\d+)\/$/.exec(to)![1]}/`, to])));
		const scopes = Object.fromEntries(others.map(to => [to, { [`${origin}/`]: to, [to]: to }]));
		added += `<script type="importmap"${signed}>${JSON.stringify({ imports, scopes })}</script>`;
	}
	// Bytes stay as they are, one character for each, whatever the page's encoding is.
	let rest = "", begun = false;
	const lead = (text: string) => text.replace(MARKUP, (_, before, port_) => `${before}${origin}${Number(port_) === port ? "" : portPath(port_)}`);
	const pages = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			for (let i = 0; i < chunk.length; i += 8192) rest += String.fromCharCode(...chunk.subarray(i, i + 8192));
			if (!begun) {
				// The script goes behind the doctype. Before it, the browser would draw the page by its oldest rules.
				const [start] = /^(?:\xef\xbb\xbf)?(?:\s|<!--[^]*?-->)*(?:<!doctype[^>]*>)?/i.exec(rest)!;
				if (!/^<(?!!)[^]|^[^<]/.test(rest.slice(start.length)) && rest.length < 65536) return;
				rest = start + added + rest.slice(start.length);
				begun = true;
			}
			rest = lead(rest);
			// An address may go on in the next piece. Anything else must not wait for it.
			const cut = /\b[a-z]{1,10}\s*(?:=\s*["']?(?:h[\w:/.[\]]{0,40})?)?$/i.exec(rest)?.index ?? rest.length;
			controller.enqueue(bytes(rest.slice(0, cut)));
			rest = rest.slice(cut);
		},
		flush(controller) { controller.enqueue(bytes(begun ? rest : added + rest)); },
	});
	return new Response(response.body.pipeThrough(pages), { status: response.status, statusText: response.statusText, headers });
}
const MARKUP = new RegExp(String.raw`(\b(?:src|srcset|href|action|formaction|poster|data)\s*=\s*["']?)http://${LOCAL}:(\d+)(?=[/?#"'\s>])`, "gi");
const bytes = (text: string) => Uint8Array.from(text, character => character.charCodeAt(0));

// A page can limit which scripts run in it. The one added here has to be among them. Returns the nonce it needs, if any,
// and whether a script may stand in the page itself.
function allowScript(headers: Headers, origin: string): { nonce?: string; inline: boolean } {
	let nonce: string | undefined, inline = true;
	const policies = headers.get("content-security-policy")?.split(",").map(policy => {
		const rules = policy.split(";"), rule = ["script-src-elem", "script-src", "default-src"].map(name => rules.findIndex(rule => rule.trim().split(/\s/, 1)[0].toLowerCase() === name)).find(index => index >= 0);
		if (rule === undefined) return policy;
		const given = /'nonce-([\w+/=-]+)'/.exec(rules[rule])?.[1];
		if (given) nonce ??= given;
		else inline &&= /'unsafe-inline'/i.test(rules[rule]);
		if (given) return policy;
		if (/'none'/i.test(rules[rule])) return policy;
		else if (/^\s*default-src/i.test(rules[rule])) rules.push(` ${rules[rule].trim().replace(/^\S+/, "script-src")} ${origin}${PAGE_PATH}`);
		else rules[rule] += ` ${origin}${PAGE_PATH}`;
		return rules.join(";");
	});
	if (policies) headers.set("content-security-policy", policies.join(","));
	return { nonce, inline };
}

const note = (text: string, status: number) => new Response(`${text}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
export const webClosed = () => note("Open this app from its session in tiny-harness.", 403);
const page = (body: string, status: number) => new Response(`<!doctype html><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Preview</title>${body}`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
// The browser kept no cookie. The page around the app is told, and offers a tab of its own instead (public/web.js).
export const webBlocked = () => page(`<body style="font: 15px system-ui; margin: 24px"><script>if (parent === window) document.body.textContent = "This browser keeps no cookies for the app, so it can’t open."; else parent.postMessage("tiny-web-blocked", "*")</script>`, 403);
// The door to the app in a frame. Another session's app could lead a hidden frame here by way of some other site, and
// nothing in that request tells it from a sign-in that comes back. But the browser runs this page only where the
// harness or the app itself is around it, and only this page goes on to the app.
export const webDoor = ({ origin, home }: Web, to: string) => {
	const door = page(`<script>onload = () => location.replace(${JSON.stringify(origin + to).replace(/</g, "\\u003c")} + location.hash)</script>`, 200);
	door.headers.set("content-security-policy", `frame-ancestors ${home} ${origin}`);
	return door;
};
export const framed = (headers: Headers) => headers.get("sec-fetch-site") === "cross-site" && headers.get("sec-fetch-dest") !== "document";
// A page that was asked for meanwhile comes by itself once the server is back.
export function webDown(port: number, { headers }: Request) {
	if (!isPage(headers)) return note(`Nothing answers on port ${port}.`, 502);
	return page(`<meta http-equiv="refresh" content="2">`, 502);
}
export const webMissed = (port: number) => note(`This preview doesn’t include port ${port}. Ask Tiny to add it.`, 403);
// Shows another port's pages from here on, and goes to one of them. The method and what a form sends stay.
export const webTurn = (port: number, to?: string) => new Response(null, { status: to ? 307 : 204, headers: {
	"cache-control": "no-store", "set-cookie": ours(ROOT_COOKIE, port), ...(to && { location: to }),
} });

// ---- In the harness ----

// Every request to a name on the preview domain, and the only thing that answers there. The Worker asks this first.
export async function webRequest(request: Request, env: Env, url: URL, name: string): Promise<Response> {
	if (url.pathname === PAGE_PATH) return new Response(PAGE_SCRIPT, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "max-age=300", "x-content-type-options": "nosniff" } });
	const id = sessionOfName(name);
	let session;
	try { session = id && env.SESSION.get(env.SESSION.idFromString(id)); } catch {}
	if (!session) return note("Not found.", 404);
	const headers = new Headers(request.headers);
	headers.set("x-tiny-origin", `${url.protocol}//${url.host.toLowerCase()}`);
	return session.fetch(new Request(new Request(`http://${WEB_HOST}${url.pathname}${url.search}`, request), { headers, redirect: "manual" }));
}

export const WEB_HOST = "web.internal";
// The page around the app, and below it the way back into an app that was opened without one, such as in a new tab.
export const WEB_VIEW = "/web-preview";
export async function webView(env: Env, url: URL): Promise<Response> {
	const page = await env.ASSETS.fetch(new Request(new URL("/web", url)));
	const domain = webDomain(env);
	return new Response(page.body, { status: page.status, headers: {
		"content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
		"content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src ${domain ? `https: ${url.protocol}` : "'none'"}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
	} });
}
