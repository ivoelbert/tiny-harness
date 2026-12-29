// A web app that runs in the session's workspace: the page itself, at an origin of its own, and what is around it. The
// page and both apps show this same view. src/webPreview.ts says how the app is reached.
const address = `/api/sessions/${encodeURIComponent(location.hash.slice(1))}/web`;
const $ = (id) => document.getElementById(id);
const stage = $("stage"), note = $("note"), screen = $("screen"), message = $("message"), choices = [...$("width").children];
const [words, retry, apart] = message.children;
let app, state, timer, entered = false, blocked = false, tries = 0, used = false;

// A brief message only shows once the wait is long enough to notice.
function say(text = "", { again = false, brief = false } = {}) {
	if (words.textContent !== text) words.textContent = text;
	message.hidden = !text;
	message.classList.toggle("brief", brief);
	retry.hidden = !again;
	apart.hidden = !blocked || !text || again;
	screen.classList.toggle("old", !!text && !brief);
}

// ---- The app ----

// The app may do in its frame what a page does in a tab, except take the harness's place. It gets no camera, microphone
// or location: the person allowed those to the harness, and the browser would not ask again.
function load() {
	const frame = document.createElement("iframe");
	frame.title = app.name;
	frame.sandbox = "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-orientation-lock";
	frame.allow = "clipboard-write; fullscreen";
	// The link opens the app for this browser first, and always at its own page, wherever the person went from there.
	frame.src = app.link;
	screen.classList.add("loading");
	// Some pages never finish loading. What there is by then is worth seeing.
	const show = () => {
		clearTimeout(late);
		if (frame !== screen.firstChild) return;
		screen.classList.remove("loading");
		paint();
	};
	const late = setTimeout(show, 4000);
	// The first page to load is the door to the app (webDoor in src/webPreview.ts).
	let through = false;
	frame.onload = () => { if (through) show(); through = true; };
	screen.replaceChildren(frame);
	screen.hidden = false;
	fit();
	paint();
}

// Some browsers keep no cookies for another site in a frame, and the app can't be opened without one. As a page of its
// own it can. In the Mac and iPhone apps this view is a page of its own already, so the app takes its place.
addEventListener("message", ({ data, source }) => {
	if (data !== "tiny-web-blocked" || source !== screen.firstChild?.contentWindow) return;
	if (window === top) return location.replace(app.link);
	blocked = true;
	paint();
});

function paint() {
	const server = `The server on port ${app.port}`;
	const { down, missed, gone, waits, returns } = app;
	note.textContent = gone ? `The app started again without ${gone.join(", ")}, which this session no longer has. Ask Tiny if something fails.` : missed ? `The app also needs port ${missed}. Ask Tiny to add it.` : down && state === "live" ? `Nothing answers on port ${down}, which the app also needs.` : "";
	note.hidden = !note.textContent;
	if (state === "asleep") say(returns ? "The workspace is asleep. The app starts again with your next message." : "The workspace is asleep. Ask Tiny to start the app again.");
	else if (state === "down" && waits) say("The app stopped while the workspace slept. It starts again with your next message.");
	else if (state === "down") say(entered ? `${server} stopped. If the app doesn’t come back, ask Tiny to start it again.` : `Nothing answers on port ${app.port} yet. The app shows here once its server runs.`);
	else if (blocked) say("This browser doesn’t let the app keep cookies here.");
	else if (screen.classList.contains("loading")) say("Loading…", { brief: true });
	else say();
}

// ---- The connection ----

async function ask() {
	const response = await fetch(address, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opening: !entered, used }) });
	if (response.status === 401) return { over: "Your sign-in has ended. Sign in again to go on." };
	if (response.status === 409) return { over: "This preview has ended. Ask for it again to go on." };
	if (!response.ok) throw new Error(String(response.status));
	used = false;
	return response.json();
}

async function look() {
	clearTimeout(timer);
	const turn = timer = setTimeout(() => {}, 0);
	try {
		const next = await ask();
		if (turn !== timer) return;
		if (next.over) return say(next.over);
		// The agent shows something else now, or the same app after a restart of the preview.
		if (app && next.preview !== app.preview) return location.reload();
		const before = state;
		app = next;
		state = next.state;
		apart.href = app.link;
		if (!choice) choose(saved() ?? (app.phone ? "phone" : "fit"));
		// The machine is a new one after a sleep, so whatever the page still shows is from the one before.
		if (state === "live" && !entered) {
			entered = true;
			load();
		}
		else if (state === "live" && before === "asleep") load();
		else paint();
		tries = 0;
	} catch {
		if (turn !== timer) return;
		if (++tries > 8) return say("Couldn’t reach the app.", { again: true });
		if (tries > 1 || entered) say("Connection lost. Reconnecting…");
		timer = setTimeout(look, Math.min(500 * 2 ** tries, 8000));
		return;
	}
	if (turn === timer) timer = setTimeout(look, document.hidden ? 60_000 : state === "live" ? 5000 : state === "asleep" ? 10_000 : 1500);
}
retry.onclick = () => { tries = 0; say("Connecting…"); look(); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && app) look(); });
addEventListener("online", () => { tries = 0; look(); });
// A click or a key in the app counts as one here too, though nothing else about it can be known from outside.
setInterval(() => { used ||= !!navigator.userActivation?.isActive; }, 1000);

$("reload").onclick = () => { if (entered && state === "live") load(); };

// ---- How wide it is ----

const PHONE = [390, 844], DESKTOP = 1280;
const narrow = matchMedia("(max-width: 519px)");
let choice;
const saved = () => { try { return sessionStorage.getItem(address) ?? undefined; } catch { return; } };
function choose(value) {
	choice = value;
	fit();
}
function fit() {
	// On a phone, a phone's width is the whole width.
	const chosen = narrow.matches && choice === "phone" ? "fit" : choice ?? "fit";
	choices[0].hidden = narrow.matches;
	for (const button of choices) {
		const on = button.value === (narrow.matches && chosen === "fit" ? "phone" : chosen);
		button.setAttribute("aria-checked", String(on));
		button.tabIndex = on ? 0 : -1;
	}
	const { clientWidth, clientHeight } = stage, page = screen.firstChild;
	screen.classList.toggle("phone", chosen === "phone");
	if (!page) return;
	const phone = chosen === "phone", rim = 12;
	const wide = phone ? PHONE[0] : chosen === "desktop" ? Math.max(DESKTOP, clientWidth) : clientWidth;
	const scale = phone ? Math.min(1, (clientWidth - rim) / PHONE[0], (clientHeight - rim) / PHONE[1]) : clientWidth / wide;
	const tall = phone ? PHONE[1] : clientHeight / scale;
	Object.assign(screen.style, { width: `${wide * scale}px`, height: `${tall * scale}px` });
	Object.assign(page.style, { width: `${wide}px`, height: `${tall}px`, transform: scale === 1 ? "" : `scale(${scale})` });
	if (phone) screen.style.borderRadius = `${44 * scale}px`;
	else screen.style.borderRadius = "";
}
for (const button of choices) {
	button.onclick = () => {
		choose(button.value);
		try { sessionStorage.setItem(address, button.value); } catch {}
	};
	button.onkeydown = ({ key }) => {
		const step = { ArrowRight: 1, ArrowLeft: -1 }[key], shown = choices.filter((each) => !each.hidden);
		if (!step) return;
		const next = shown.at((shown.indexOf(button) + step) % shown.length);
		next.click();
		next.focus();
	};
}
new ResizeObserver(fit).observe(stage);

fit();
say("Connecting…", { brief: true });
look();
