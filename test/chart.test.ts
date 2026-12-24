import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { promisify } from "node:util";
import { chartIn, chartLink, chartPage, openChartLink, pack, parseChart } from "../src/chart.ts";
import { TINY } from "../src/tiny.ts";

const env = { ASSETS: { fetch: async (request) => new Response(readFileSync(new URL("../public" + new URL(request.url).pathname, import.meta.url))) } } as unknown as Env;
const chart = { title: "Café </script> “signups” 📈", type: "line", x: ["2026-01", "2026-02"], series: [{ name: "Web", values: [1, null] }] } as const;
const error = (change: object) => { const parsed = parseChart({ ...chart, ...change }); return "error" in parsed ? parsed.error : "accepted"; };

test("a chart with a mistake says what to change", () => {
	assert.deepEqual(parseChart(chart), { chart });
	assert.match(error({ title: undefined }), /title/);
	assert.match(error({ color: "red" }), /Unknown field "color"/);
	assert.match(error({ type: "pie" }), /line, area, bar, dot/);
	assert.match(error({ x: ["2026-02", "2026-01"] }), /Sort x/);
	assert.match(error({ x: ["2026-02", "2026-13"] }), /Write dates/);
	assert.match(error({ x: ["a", "a"] }), /different/);
	assert.match(error({ series: [{ name: "Web", values: [1] }] }), /one value for each of the 2/);
	assert.match(error({ series: [{ name: "Web", values: [1, "2"] }] }), /numbers or null/);
	assert.match(error({ series: [{ name: "Web", values: [null, null] }] }), /no values/);
	assert.match(error({ horizontal: true }), /bars/);
	assert.match(error({ marks: [{ at: "2026-03", label: "Launch" }] }), /marks/);
	for (const input of [null, [], "chart", 1]) assert.ok("error" in parseChart(input));
});

test("the page keeps text out of its markup and works without an origin", async () => {
	const response = await chartPage(env, chart as never, { picture: "https://h.example/c/x.png" });
	const policy = response.headers.get("content-security-policy")!;
	assert.match(policy, /default-src 'none'.*sandbox allow-scripts$/);
	const page = await response.text();
	assert.equal(page.match(/<\/script>/g)!.length, 2);
	assert.match(page, /og:image" content="https:\/\/h.example\/c\/x.png"/);
	assert.deepEqual(JSON.parse(/id="data">(.*?)<\/script>/s.exec(page)![1]), chart);
});

test("only the harness can make a chart link", async () => {
	const [session, file, key] = [crypto.randomUUID(), crypto.randomUUID(), "ab".repeat(32)];
	const link = await chartLink(key, session, file);
	assert.match(link, /^[\w-]{64}$/);
	assert.deepEqual(await openChartLink(key, link), { session, file });
	assert.equal(await openChartLink("cd".repeat(32), link), undefined);
	for (const i of [0, 30, 50, 63]) assert.equal(await openChartLink(key, link.slice(0, i) + (link[i] === "A" ? "B" : "A") + link.slice(i + 1)), undefined);
	assert.equal(await openChartLink(key, "../secrets"), undefined);
});

test("a picture without the data, or with bad data, is only a picture", () => {
	const picture = (text: string, keyword = "tiny-chart") => {
		const chunk = Buffer.from(`tEXt${keyword}\0${text}`, "latin1"), size = Buffer.alloc(4), sum = Buffer.alloc(4);
		size.writeUInt32BE(chunk.length - 4);
		sum.writeUInt32BE(crc32(chunk));
		return new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(25), size, chunk, sum]));
	};
	assert.deepEqual(chartIn(picture(pack(chart as never))), chart);
	assert.equal(chartIn(picture(pack(chart as never)).subarray(0, 90)), undefined);
	assert.equal(chartIn(picture("{}")), undefined);
	assert.equal(chartIn(picture("not json")), undefined);
	assert.equal(chartIn(picture(pack(chart as never), "tiny-other")), undefined);
	assert.equal(chartIn(new Uint8Array(8)), undefined);
});

// The real command, page and browser. CI's checks have no Chromium, so there this is covered by the tests above.
test("tiny chart takes a picture that carries its data", { skip: !existsSync("/node_modules/playwright") }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "tiny-chart-"));
	const server = createServer(async (request, response) => {
		const parsed = parseChart(JSON.parse(Buffer.concat(await request.toArray()).toString()));
		if ("error" in parsed) return void response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify(parsed));
		response.end(await (await chartPage(env, parsed.chart)).text());
	}).listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
	const script = join(dir, "tiny");
	writeFileSync(script, TINY.replace("service + '.internal'", `'127.0.0.1:${(server.address() as { port: number }).port}'`));
	writeFileSync(join(dir, "chart.json"), JSON.stringify(chart));
	writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...chart, type: "pie" }));
	const run = promisify(execFile);
	const { stdout } = await run("python3", ["-I", script, "chart", join(dir, "chart.json"), join(dir, "chart.png")]);
	assert.match(stdout, /Move it into \/workspace/);
	const png = readFileSync(join(dir, "chart.png"));
	assert.deepEqual(chartIn(png), chart);
	assert.equal(png.readUInt32BE(16), 1520);
	await run("ffmpeg", ["-v", "error", "-xerror", "-i", join(dir, "chart.png"), "-f", "null", "-"]);
	await assert.rejects(run("python3", ["-I", script, "chart", join(dir, "bad.json"), join(dir, "bad.png")]), /type must be line, area, bar, dot/);
	assert.ok(!existsSync(join(dir, "bad.png")));
});
