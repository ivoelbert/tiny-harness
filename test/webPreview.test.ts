import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import "../scripts/worker.ts";
import { TINY } from "../src/tiny.ts";

const { BRIDGE, CHECK_PORT, fromApp, keepCookie, KEPT, newWebName, parseWeb, PIPE_PORT, portOf, preparePage, sessionOfName, stranger, toApp, webName } = await import("../src/webPreview.ts");
const own = "https://a.previews.example", home = "https://h.example";

test("a web preview is ports and a path on this machine", () => {
	assert.deepEqual(parseWeb('{"ports":[5173,8000],"name":" App ","phone":true}'), { ports: [5173, 8000], path: "/", name: "App", phone: true });
	for (const bad of ["", "null", '{"ports":5173,"name":"a"}', '{"ports":[],"name":"a"}', '{"ports":[0],"name":"a"}', '{"ports":[70000],"name":"a"}', '{"ports":["80"],"name":"a"}', '{"ports":[80,80],"name":"a"}', '{"ports":[80],"name":""}',
		'{"ports":[80],"name":"a","path":"//evil.example"}', '{"ports":[80],"name":"a","path":"/\\\\evil.example"}', '{"ports":[80],"name":"a","path":"https://evil.example"}', `{"ports":[80,${PIPE_PORT}],"name":"a"}`]) assert.equal(parseWeb(bad), undefined, bad);
});

test("every name on the preview domain is an app's, and no other name is", () => {
	const env = (domain: string) => ({ PREVIEW_DOMAIN: domain }) as any, id = "0f".repeat(32), name = newWebName(id);
	assert.match(name, /^[a-z2-7]{63}$/);
	assert.notEqual(name, newWebName(id));
	assert.equal(sessionOfName(name), id);
	for (const bad of ["", "www", "a".repeat(62), "z".repeat(63), `${name}.x`]) assert.equal(sessionOfName(bad), undefined, bad);
	const of = (address: string, domain = "previews.example") => webName(env(domain), new URL(address));
	assert.equal(of(`https://${name}.previews.example/api/me`), name);
	for (const address of ["https://previews.example/", "https://previews.example./api/me"]) assert.equal(of(address), "", address);
	assert.equal(of("https://a.b.previews.example./"), "a.b");
	for (const address of ["https://h.example/", "https://notpreviews.example/", "https://previews.example.evil.test/"]) assert.equal(of(address), undefined, address);
	assert.equal(of("https://h.example/", ""), undefined);
});

test("only the app itself and links from other sites reach it with the person's cookie", () => {
	const ask = (headers: Record<string, string>, method = "GET") => stranger(new Request(`${own}/x`, { method, headers }), own);
	const other = "https://b.previews.example";
	assert.equal(ask({ "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }), false);
	assert.equal(ask({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }), false);
	// Every other name on the domain is another session's app, which may not even lead here.
	for (const dest of ["iframe", "document"]) assert.equal(ask({ "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": dest }), true);
	assert.equal(ask({ origin: own }, "POST"), false);
	assert.equal(ask({ origin: "null", "sec-fetch-site": "same-origin" }, "POST"), false);
	assert.equal(ask({ upgrade: "websocket", origin: own }), false);
	for (const headers of [{ origin: other }, { origin: "null" }, { "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" }, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" },
		{ upgrade: "websocket", origin: other }, { upgrade: "websocket" }]) assert.equal(ask(headers as Record<string, string>), true, JSON.stringify(headers));
	assert.equal(ask({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }, "POST"), true);
});

test("the app sees a browser on localhost, and never the key", () => {
	const sent = toApp(new Headers({ cookie: `${KEPT}:a=1; __Host-tiny-web=s.key; ${KEPT}:b=2`, origin: own, referer: `${own}/page?q`, "x-tiny-key": "key", "cf-connecting-ip": "1.2.3.4", "x-forwarded-proto": "https", accept: "text/html" }), own, 5173, "/page");
	assert.deepEqual(Object.fromEntries(sent), { cookie: "a=1; b=2", origin: "http://localhost:5173", referer: "http://localhost:5173/page?q", accept: "text/html" });
	assert.equal(toApp(new Headers({ referer: `${home}/s/private` }), own, 5173, "/").get("referer"), null);
});

test("the app has its own cookies back, for their paths, and none that another session's app planted", () => {
	// What the browser keeps, and what it then sends: names and values, all for the path /.
	const jar = new Map<string, string>();
	const set = (cookie: string, at = "/") => {
		const [pair, ...rules] = keepCookie(cookie, at).split("; "), cut = pair.indexOf("=");
		assert.ok(pair.startsWith("__Host-") && rules.includes("Path=/") && rules.includes("Secure") && !rules.some(rule => /^domain/i.test(rule)), cookie);
		if (/max-age=0/i.test(cookie)) jar.delete(pair.slice(0, cut));
		else jar.set(pair.slice(0, cut), pair.slice(cut + 1));
	};
	const sent = (path: string, planted = "") => toApp(new Headers({ cookie: [planted, ...Array.from(jar, pair => pair.join("="))].join("; ") }), own, 5173, path).get("cookie");
	set("sid=a=b; HttpOnly; Path=/");
	set("sid=admin; path=/admin; Domain=localhost; SameSite=Lax");
	set("__Host-csrf=1; Secure; Path=/");
	set("near=2", "/api/login");
	assert.equal(sent("/"), "sid=a=b; __Host-csrf=1");
	assert.equal(sent("/admin/users"), "sid=admin; sid=a=b; __Host-csrf=1");
	assert.equal(sent("/administrator"), "sid=a=b; __Host-csrf=1");
	assert.equal(sent("/api/me"), "near=2; sid=a=b; __Host-csrf=1");
	set("sid=; Max-Age=0; Path=/admin");
	assert.equal(sent("/admin/users", "sid=evil; __Host-csrf=evil; __Host-tiny-web=key"), "sid=a=b; __Host-csrf=1");
	assert.match(keepCookie("sid=1; HttpOnly; Expires=Wed, 01 Jan 2031 00:00:00 GMT", "/"), /; HttpOnly; Expires=Wed, 01 Jan 2031 00:00:00 GMT;/);
});

test("the app's answer works at its origin, and can't be framed elsewhere", () => {
	const headers = new Headers({ location: "http://localhost:5173/in?x", "x-frame-options": "DENY", "clear-site-data": '"cookies"', "content-security-policy": "default-src 'self'; frame-ancestors 'none'; img-src *" });
	for (const cookie of ["sid=1; Domain=previews.example; Path=/in; HttpOnly; Secure; SameSite=Strict", "secure=2"]) headers.append("set-cookie", cookie);
	const seen = { port: 5173, ports: [5173], origin: own, home, path: "/" }, out = fromApp(headers, seen);
	assert.equal(out.get("location"), `${own}/in?x`);
	assert.deepEqual(out.getSetCookie(), [`${KEPT}%2Fin:sid=1; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`, `${KEPT}:secure=2; Path=/; Secure; SameSite=None; Partitioned`]);
	assert.equal(out.has("x-frame-options") || out.has("clear-site-data"), false);
	assert.equal(out.get("content-security-policy"), `default-src 'self'; img-src *, frame-ancestors ${home} ${own}`);
	const two = { ...seen, port: 8000, ports: [5173, 8000], named: true }, place = (to: string) => fromApp(new Headers({ location: to }), two).get("location");
	assert.deepEqual(["/me", "http://localhost:5173/back", "https://other.example/"].map(place), ["/.tiny/port/8000/me", `${own}/.tiny/port/5173/back`, "https://other.example/"]);
});

test("a request reaches the port it names, and otherwise the one whose page is shown", () => {
	const at = (path: string, headers = {}) => { const { port, path: rest } = portOf(path, new Headers(headers), [3000, 8000]); return [port, rest]; };
	assert.deepEqual(at("/x"), [3000, "/x"]);
	assert.deepEqual(at("/.tiny/port/8000/api/me"), [8000, "/api/me"]);
	assert.deepEqual(at("/.tiny/port/22/"), [22, "/"]); // The session refuses it.
	assert.deepEqual(at("/x", { cookie: "__Host-tiny-port=8000" }), [8000, "/x"]);
	assert.deepEqual(at("/x", { cookie: "__Host-tiny-port=22" }), [3000, "/x"]);
	assert.deepEqual(at("/font.woff2", { referer: `${own}/.tiny/port/8000/app.css` }), [8000, "/font.woff2"]);
});

test("a page's own addresses on this machine are led to its origin, however it arrives", async () => {
	const html = '<!doctype html><html><img src="http://localhost:8000/é.png"><a href=http://127.0.0.1:3000/a>localhost:3000</a><script>const API = "http://localhost:8000"</script>';
	const seen = { port: 3000, ports: [3000, 8000], origin: own, home, path: "/" }, raw = new TextEncoder().encode(html);
	for (const size of [1, 7, raw.length]) {
		const pieces = Array.from({ length: Math.ceil(raw.length / size) }, (_, index) => raw.slice(index * size, (index + 1) * size));
		const response = preparePage(new Response(new ReadableStream({ start(c) { pieces.forEach(piece => c.enqueue(piece)); c.close(); } }), { headers: { "content-type": "text/html" } }), new Headers({ "sec-fetch-dest": "iframe" }), seen);
		const page = await response.text();
		assert.match(page, /^<!doctype html><script src="\/\.tiny\/page\.js" data-port="3000" data-several><\/script>/);
		assert.ok(page.endsWith(`<html><img src="${own}/.tiny/port/8000/é.png"><a href=${own}/a>localhost:3000</a><script>const API = "http://localhost:8000"</script>`), page);
	}
});

test("the bridge reaches a server that listens on loopback only, and says when there is none", async t => {
	const root = mkdtempSync(join(tmpdir(), "web-"));
	const server = createServer((request, response) => response.end(`${request.headers.host} ${request.url}`)).listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as { port: number };
	// Its own ports, so that the test and the demo can run at once.
	const [pipe, checked] = [port + 1, port + 2].map(next => next > 65535 ? next - 9000 : next);
	writeFileSync(join(root, "bridge.mjs"), BRIDGE.replaceAll(String(PIPE_PORT), String(pipe)).replaceAll(String(CHECK_PORT), String(checked)));
	const bridge = spawn(process.execPath, [join(root, "bridge.mjs"), String(port)], { stdio: "inherit" });
	t.after(() => { bridge.kill(); server.close(); rmSync(root, { recursive: true, force: true }); });
	const ask = (to: number) => new Promise<[number, string, string]>((resolve, reject) => get({ host: "127.0.0.1", port: to, path: "/a?b", headers: { host: "localhost:5173" }, agent: false },
		async response => resolve([response.statusCode!, String(response.headers["x-tiny-web"] ?? ""), await text(response)])).on("error", reject));
	const check = async (): Promise<[number, string, string]> => ask(checked).catch(async () => { await new Promise(resolve => setTimeout(resolve, 20)); return check(); });
	assert.deepEqual(await check(), [200, String(port), ""]);
	assert.deepEqual(await ask(pipe), [200, "", "localhost:5173 /a?b"]);
	server.close();
	server.closeAllConnections();
	assert.deepEqual(await ask(checked), [200, String(port), String(port)]);
	assert.deepEqual(await ask(pipe), [502, "down", ""]);
});

test("tiny web preview checks the server first, and names the app by its title", async t => {
	const root = mkdtempSync(join(tmpdir(), "web-"));
	const calls: string[] = [];
	const app = createServer((request, response) => { response.writeHead(request.url === "/admin?a=1" ? 200 : 500, { "content-type": "text/html" }).end("<title>Tom &amp; Co\n app</title>"); }).listen(0, "127.0.0.1");
	const harness = createServer(async (request, response) => {
		calls.push(`${request.method} ${request.url} ${await text(request)}`);
		response.end(JSON.stringify({ state: "live", name: "Tom & Co app" }));
	}).listen(0, "127.0.0.1");
	await Promise.all([once(app, "listening"), once(harness, "listening")]);
	t.after(() => { app.close(); harness.close(); rmSync(root, { recursive: true, force: true }); });
	const port = (server: typeof app) => (server.address() as { port: number }).port;
	writeFileSync(join(root, "tiny"), TINY.replace("service + '.internal'", `'127.0.0.1:${port(harness)}'`).replace("web_server(port, 30)", "web_server(port, 0)"), { mode: 0o755 });
	const tiny = (...args: string[]) => new Promise<[number, string]>(resolve => execFile(join(root, "tiny"), ["web", ...args], (error, stdout, stderr) => resolve([Number(error?.code ?? 0), stdout + stderr])));
	const [code, said] = await tiny("preview", `localhost:${port(app)}/admin?a=1`, "--phone");
	assert.equal(code, 0);
	assert.match(said, /^Tom & Co app/);
	assert.doesNotMatch(said, /Check it/);
	assert.deepEqual(JSON.parse(calls[0].split(" ").slice(2).join(" ")), { name: "Tom & Co app", phone: true, ports: [port(app)], path: "/admin?a=1" });
	assert.match((await tiny("preview", String(port(app))))[1], /answers 500/);
	for (const bad of ["https://localhost:5173", "http://example.com", "file:///etc"]) assert.equal((await tiny("preview", bad))[0], 1, bad);
	calls.length = 0;
	assert.match((await tiny("preview", "1"))[1], /Nothing answers on port 1/);
	assert.deepEqual(calls, []);
	assert.equal((await tiny("stop"))[0], 0);
	assert.equal((await tiny("preview"))[0], 2);
});
