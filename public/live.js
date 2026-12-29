// The live preview: an app on the session's cloud Mac, or a web app in its workspace, beside the conversation.
// preview.html draws and drives the first and web.html holds the second, here and in both apps. This is the room it
// stands in, its button in the bar, and its card in the conversation.
import { $, el, icon } from "./ui.js";
import { state, hostOf } from "./state.js";

const pane = $("preview-pane"), chip = $("open-preview");
// Narrower than this there is no room beside the conversation, so the preview covers it, and only when asked.
const roomy = matchMedia("(min-width: 1101px)");
const KINDS = { phone: ["phone", "iPhone preview"], mac: ["window", "Mac app preview"], web: ["globe", "Web app preview"] };
let shown;

// What the session shows now, or nothing. A preview opens by itself where there is room, until the person closes one.
export function setPreview(info) {
	const session = state.current;
	if (hostOf(session)) info = undefined;
	const fresh = info && info.preview !== session.live?.preview;
	session.live = info && { preview: info.preview, kind: info.kind, name: info.name };
	if (fresh && shown) close();
	// Nobody asked to see that a workspace is asleep.
	if (fresh && roomy.matches && !session.liveClosed && !info.asleep) open();
	paint();
}

// Leaving the session closes the view of it. It opens again on the way back.
export function leavePreview() {
	close();
	chip.hidden = true;
}

function open() {
	const { id, live } = state.current;
	if (!live || shown) return;
	shown = live.preview;
	const frame = el("iframe");
	frame.title = "Live preview";
	frame.src = live.kind === "web" ? `/web-preview#${id}` : `/preview.html#${id}`;
	$("preview-name").textContent = live.name;
	pane.dataset.kind = live.kind;
	pane.append(frame);
	pane.hidden = false;
	$("app").classList.add("previewing");
}
function close() {
	shown = undefined;
	pane.querySelector("iframe")?.remove();
	pane.hidden = true;
	$("app").classList.remove("previewing");
}
function toggle() {
	state.current.liveClosed = !!shown;
	if (shown) close();
	else open();
	paint();
}
chip.onclick = toggle;
$("preview-close").onclick = () => {
	toggle();
	if (!chip.hidden) chip.focus();
};

function paint() {
	const { live, liveCards } = state.current;
	chip.hidden = !live;
	chip.setAttribute("aria-pressed", String(!!shown));
	chip.dataset.kind = live?.kind ?? "";
	if (live) chip.querySelector("use").setAttribute("href", `#i-${KINDS[live.kind][0]}`);
	liveCards?.forEach(paintCard);
}

// ---- The card ----

export function liveCard(session, { preview, kind, name }) {
	if (!KINDS[kind] || typeof name !== "string") return;
	const card = el("div", "live-card");
	const text = el("div", "live-text");
	const status = el("small");
	const button = el("button", "btn btn-secondary");
	button.type = "button";
	button.onclick = toggle;
	text.append(el("span", "cut", name), status);
	card.append(icon(KINDS[kind][0]), text, button);
	const entry = { session, preview, kind, card, status, button };
	(session.liveCards ??= new Map()).set(preview, entry);
	paintCard(entry);
	return card;
}
function paintCard({ session, preview, kind, card, status, button }) {
	const live = session.live?.preview === preview, host = hostOf(session);
	card.classList.toggle("ended", !live);
	status.textContent = live ? KINDS[kind][1] : `${KINDS[kind][1]} · ${host ? `Only ${host.name} can open it` : "Ended"}`;
	button.hidden = !live;
	button.textContent = shown === preview ? "Close" : "Open";
}
