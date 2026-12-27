// A chart is a PNG with its data inside it, in a text chunk. Every client can show it, keep it and copy it like any
// other picture, and the page here draws the same data again to be explored. public/chart.js draws both.
export type Chart = {
	title: string; subtitle?: string; source?: string; type: Kind;
	x: (string | number)[]; series: { name: string; values: (number | null)[]; type?: Kind }[];
	stacked?: boolean; horizontal?: boolean; xLabel?: string; yLabel?: string; prefix?: string; suffix?: string;
	marks?: { at: string | number; label: string }[];
};
const KINDS = ["line", "area", "bar", "dot"] as const;
type Kind = typeof KINDS[number];

// The data has to fit in the first part of the saved file, which is where the session looks for it.
export const CHART_BYTES = 300_000;
const KEYWORD = "tiny-chart";
const TEXTS = { title: 120, subtitle: 200, source: 200, xLabel: 60, yLabel: 60, prefix: 8, suffix: 12 } as const;

// Says what to change, because the agent reads it and tries again.
export function parseChart(input: unknown): { chart: Chart } | { error: string } {
	const fail = (error: string) => ({ error });
	if (typeof input !== "object" || input === null || Array.isArray(input)) return fail("Send a JSON object. See tiny chart --help.");
	const given = input as Record<string, unknown>;
	const known = [...Object.keys(TEXTS), "type", "x", "series", "stacked", "horizontal", "marks"];
	const extra = Object.keys(given).find(key => !known.includes(key));
	if (extra) return fail(`Unknown field ${JSON.stringify(extra.slice(0, 40))}. Use ${known.join(", ")}.`);
	const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= limit && !/\p{Cc}/u.test(value);
	const kind = (value: unknown): value is Kind => KINDS.includes(value as Kind);
	const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e15;
	for (const [key, limit] of Object.entries(TEXTS)) {
		if (given[key] === undefined ? key === "title" : !text(given[key], limit)) return fail(`${key} must be one line of 1 to ${limit} characters.`);
	}
	const { type, x, series, stacked, horizontal, marks } = given;
	if (!kind(type)) return fail(`type must be ${KINDS.join(", ")}.`);
	for (const [key, value] of Object.entries({ stacked, horizontal })) if (value !== undefined && typeof value !== "boolean") return fail(`${key} must be true or false.`);
	if (!Array.isArray(x) || !x.length || x.length > 5000) return fail("x must list 1 to 5000 names, numbers or dates.");
	const numeric = typeof x[0] === "number";
	if (!x.every(value => numeric ? number(value) : text(value, 80))) return fail("x must be all numbers, or all text of up to 80 characters.");
	if (new Set(x).size !== x.length) return fail("Every x must be different.");
	const dated = !numeric && x.every(value => /^\d{4}-\d\d/.test(value));
	if (dated && !x.every(value => /^\d{4}-\d\d(-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?)?$/.test(value) && !Number.isNaN(Date.parse(value)))) return fail("Write dates as 2026-01, 2026-01-31 or 2026-01-31T09:30Z.");
	if (numeric || dated) {
		const order = x.map(value => numeric ? value : Date.parse(value));
		if (order.some((value, i) => i > 0 && value <= order[i - 1])) return fail("Sort x from low to high, and the values with it.");
	}
	if (!Array.isArray(series) || !series.length || series.length > 8) return fail("series must list 1 to 8 series. Combine the small ones.");
	for (const [i, one] of series.entries()) {
		const where = `series ${i + 1}`;
		if (typeof one !== "object" || one === null || !text(one.name, 60)) return fail(`${where} needs a name of up to 60 characters.`);
		if (Object.keys(one).some(key => !["name", "values", "type"].includes(key))) return fail(`${where} can only have name, values and type.`);
		if (one.type !== undefined && !kind(one.type)) return fail(`The type of ${where} must be ${KINDS.join(", ")}.`);
		if (!Array.isArray(one.values) || one.values.length !== x.length) return fail(`${where} needs one value for each of the ${x.length} x. Use null where there is none.`);
		if (!one.values.every((value: unknown) => value === null || number(value))) return fail(`The values of ${where} must be numbers or null.`);
		if (one.values.every((value: unknown) => value === null)) return fail(`${where} has no values.`);
	}
	if (new Set(series.map(one => one.name)).size !== series.length) return fail("Give every series its own name.");
	if (horizontal && (type !== "bar" || series.some(one => one.type && one.type !== "bar") || x.length > 24 || marks !== undefined)) return fail("horizontal is for bars, with up to 24 x and no marks.");
	if (marks !== undefined && (!Array.isArray(marks) || marks.length > 8 || !marks.every(mark => mark && x.includes(mark.at) && text(mark.label, 40) && Object.keys(mark).length === 2))) {
		return fail('marks must list up to 8 of {"at": one of x, "label": up to 40 characters}.');
	}
	if (JSON.stringify(given).length > CHART_BYTES / 6) {
		// Escaping can turn one character into six bytes, so only a large chart is measured exactly.
		if (pack(given as Chart).length > CHART_BYTES) return fail("The chart is too large. Combine points.");
	}
	return { chart: given as Chart };
}

// Text chunks hold Latin-1, so everything else is escaped.
export const pack = (chart: Chart) => JSON.stringify(chart).replace(/[^\x20-\x7e]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));

// `tiny chart` puts the chunk right after the header. A picture made elsewhere has none, and one that claims to be
// a chart is checked like any other input.
export function chartIn(png: Uint8Array): Chart | undefined {
	const start = 33;
	const latin = (from: number, to: number) => new TextDecoder("latin1").decode(png.subarray(from, to));
	if (latin(1, 4) !== "PNG" || latin(start + 4, start + 9 + KEYWORD.length) !== `tEXt${KEYWORD}\0`) return;
	const size = new DataView(png.buffer, png.byteOffset + start, 4).getUint32(0), data = start + 9 + KEYWORD.length, end = start + 8 + size;
	if (size > CHART_BYTES + 20 || end > png.length) return;
	try {
		const parsed = parseChart(JSON.parse(latin(data, end)));
		return "chart" in parsed ? parsed.chart : undefined;
	} catch {}
}

const escape = (text: string) => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

// One self-contained page. It gets no origin, network or storage, so it can stand in Slack's browser, in a frame of
// ours, and in the workspace that takes its picture. `picture` is its public address, for a preview of the link.
export async function chartPage(env: Env, chart: Chart, { picture, frame = "'self'" }: { picture?: string; frame?: string } = {}) {
	const asset = async (path: string) => {
		const response = await env.ASSETS.fetch(new Request(`https://assets.local/${path}`));
		if (!response.ok) throw new Error(`Missing ${path}`);
		return response;
	};
	const [script, style, font] = await Promise.all([asset("chart.js").then(r => r.text()), asset("chart.css").then(r => r.text()), asset("fonts/geist.woff2").then(r => r.arrayBuffer())]);
	const nonce = crypto.randomUUID();
	const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'`;
	let bytes = "";
	const view = new Uint8Array(font);
	for (let i = 0; i < view.length; i += 8192) bytes += String.fromCharCode(...view.subarray(i, i + 8192));
	const title = escape(chart.title), about = escape(chart.subtitle ?? "");
	const preview = picture ? `<meta property="og:title" content="${title}"><meta property="og:description" content="${about}"><meta property="og:image" content="${escape(picture)}"><meta name="twitter:card" content="summary_large_image">` : "";
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>${preview}
<style>@font-face { font-family: "Geist"; src: url("data:font/woff2;base64,${btoa(bytes)}") format("woff2"); font-weight: 100 900; }
${style}</style></head><body>
<header><h1>${title}</h1>${about && `<p>${about}</p>`}<button type="button" id="reset" hidden>Reset</button></header>
<div id="legend" hidden></div>
<div id="frame"><div id="plot" tabindex="0" role="group" aria-label="Chart. Use the arrow keys to read the values."></div><div id="tip" role="status" hidden></div></div>
${chart.source ? `<footer>Source: ${escape(chart.source)}</footer>` : ""}
<script type="application/json" id="data">${pack(chart).replaceAll("<", "\\u003c")}</script><script nonce="${nonce}">${script}</script></body></html>`;
	return new Response(html, { headers: {
		"content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-robots-tag": "noindex",
		"content-security-policy": `${policy}; frame-ancestors ${frame}; sandbox allow-scripts`,
	} });
}

// A link that anyone holding it can open names two things and carries a signature over both, for one purpose. It cannot
// be listed or guessed, and nothing is looked up for a made-up one.
const encoder = new TextEncoder();
async function sign(key: string, purpose: string, bytes: Uint8Array) {
	const secret = await crypto.subtle.importKey("raw", encoder.encode(`tiny-harness/${purpose}:${key}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return new Uint8Array(await crypto.subtle.sign("HMAC", secret, bytes)).subarray(0, 16);
}
const uuid = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");

export async function signedLink(key: string, purpose: string, first: string, second: string) {
	const ids = Uint8Array.from((first + second).replaceAll("-", "").match(/../g)!, pair => parseInt(pair, 16));
	if (ids.length !== 32) throw new Error("Expected two UUIDs.");
	return btoa(String.fromCharCode(...ids, ...await sign(key, purpose, ids))).replaceAll("+", "-").replaceAll("/", "_");
}

export async function openSignedLink(key: string, purpose: string, link: string): Promise<[string, string] | undefined> {
	if (!/^[\w-]{64}$/.test(link)) return;
	const bytes = Uint8Array.from(atob(link.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
	const expected = await sign(key, purpose, bytes.subarray(0, 32));
	let different = 0;
	expected.forEach((byte, i) => { different |= byte ^ bytes[32 + i]; });
	return different ? undefined : [uuid(bytes.subarray(0, 16)), uuid(bytes.subarray(16, 32))];
}

// A chart posted to Slack ends with the session that made it.
export const chartLink = (key: string, session: string, file: string) => signedLink(key, "chart-link/v1", session, file);

export async function openChartLink(key: string, link: string) {
	const [session, file] = await openSignedLink(key, "chart-link/v1", link) ?? [];
	return session && file ? { session, file } : undefined;
}
