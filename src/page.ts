// An artifact is an HTML page an agent wrote, so it runs like a stranger's: without our origin, a network or storage.
// It can carry its own scripts, styles, pictures and data, and open ordinary links in a new tab.
export const PAGE_POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src data: blob:; worker-src blob:; base-uri 'none'; form-action 'none'";
export const PAGE_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

// A frame can't leave for another site, so its links open beside it. Links within the page keep working as they are.
const LINKS = `<script>addEventListener("click",e=>{const a=e.target.closest?.("a[href]");if(a&&!a.target&&/^(https?:)?\\/\\//i.test(a.getAttribute("href"))){a.target="_blank";a.rel="noopener noreferrer"}},true)</script>`;

const escape = (text: string) => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

// The policy is in the page too, because the apps open it from memory, without its headers. It has to come after the
// doctype, or the page is laid out by the rules of old browsers, and before anything it governs. Every repetition
// here starts with a different character, so a page can't make the search slow.
export function guardPage(page: Uint8Array, link?: { title: string; picture: string }): Uint8Array<ArrayBuffer> {
	const start = new TextDecoder("latin1").decode(page.subarray(0, 4096));
	const at = /^(?:\xef\xbb\xbf)?(?:\s|<!--(?:(?!-->)[^])*-->)*<!doctype[^>]*>/i.exec(start)?.[0].length ?? 0;
	const about = link ? `<meta name="robots" content="noindex"><meta property="og:title" content="${escape(link.title)}"><meta property="og:image" content="${escape(link.picture)}"><meta name="twitter:card" content="summary_large_image">` : "";
	const head = new TextEncoder().encode(`<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">${about}${LINKS}`);
	const out = new Uint8Array(page.length + head.length);
	out.set(page.subarray(0, at));
	out.set(head, at);
	out.set(page.subarray(at), at + head.length);
	return out;
}

export const pageHeaders = (frame: "'self'" | "'none'") => ({
	"content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff", "x-robots-tag": "noindex", "cross-origin-resource-policy": "same-origin",
	"content-security-policy": `${PAGE_POLICY}; frame-ancestors ${frame}; ${PAGE_SANDBOX}`,
});
