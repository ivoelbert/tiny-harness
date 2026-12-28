// An app that runs on the session's cloud Mac: its picture, and what the person does with it. The page and both apps
// show this same view. src/preview.ts says what the messages are.
const base = `/api/sessions/${encodeURIComponent(location.hash.slice(1))}/mac`;
const $ = (id) => document.getElementById(id);
const screen = $("screen"), stage = $("stage"), typing = $("typing");
const [words, retry] = $("status").children;
const picture = screen.getContext("2d", { alpha: false, desynchronized: true });
let socket, info = {}, phone = false, delay = 500, tries = 0;

const send = (message) => { if (socket?.readyState === 1) socket.send(JSON.stringify(message)); };
// What the person does. It also says they are still here, so the Mac stays awake for them.
let used = Date.now();
function act(message) {
	used = Date.now();
	if (info.state === "ready") send(message);
}

function say(text = "", again = false) {
	$("status").hidden = !text;
	words.textContent = text;
	retry.hidden = !again;
	screen.classList.toggle("old", !!text);
}

// ---- The picture ----

let decoder, setup, waiting = true, seen = 0, time = 0;
function reset() {
	if (decoder && decoder.state !== "closed") decoder.close();
	decoder = undefined;
	waiting = true;
}
function decode(tag, data) {
	if (tag === 1) {
		setup = data.slice();
		return reset();
	}
	// Every picture counts as seen once it is here, also one that is skipped.
	if (++seen >= 4) {
		send({ type: "seen", count: seen });
		seen = 0;
	}
	if (tag === 2) waiting = false;
	if (waiting || !setup) return;
	if (!decoder) {
		const mine = decoder = new VideoDecoder({
			output: (frame) => { mine === decoder ? draw(frame) : frame.close(); },
			error: () => {
				if (mine !== decoder) return;
				reset();
				setTimeout(() => send({ type: "refresh" }), 500);
			},
		});
		const codec = "avc1." + [...setup.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		decoder.configure({ codec, description: setup, optimizeForLatency: true });
	}
	decoder.decode(new EncodedVideoChunk({ type: tag === 2 ? "key" : "delta", timestamp: time += 16_667, data }));
}
// The pictures stand as the glass is built. How far they are turned to be read, in quarter turns to the right.
const TURNS = { landscape_left: 1, portrait_upside_down: 2, landscape_right: 3 };
let turns = 0;
// A phone that folds goes on on its other screen, which wakes up black and still turned like the last one. Until it has
// its own way up, the last picture stays. `drawn` is the screen that picture is of.
let drawn = {}, folding = 0;
function wakes(height) {
	if (info.hinge === undefined || !drawn.height || (drawn.height === height && !folding)) return false;
	folding ||= performance.now();
	return performance.now() - folding < (drawn.orientation === info.orientation ? 1500 : 350);
}
function draw(frame) {
	const { displayWidth, displayHeight } = frame;
	const wait = wakes(displayHeight);
	screen.classList.toggle("folding", wait);
	if (wait) return frame.close();
	folding = 0;
	drawn = { height: displayHeight, orientation: info.orientation };
	const turned = phone && TURNS[info.orientation] || 0;
	const [width, height] = turned % 2 ? [displayHeight, displayWidth] : [displayWidth, displayHeight];
	if (screen.width !== width || screen.height !== height || turns !== turned) {
		turns = turned;
		screen.width = width;
		screen.height = height;
		fit();
	}
	picture.setTransform(...[[1, 0, 0, 1, 0, 0], [0, 1, -1, 0, width, 0], [-1, 0, 0, -1, width, height], [0, -1, 1, 0, 0, height]][turns]);
	picture.drawImage(frame, 0, 0);
	frame.close();
	if (screen.hidden) {
		screen.hidden = false;
		fit();
	}
	if (info.state === "ready" && !$("status").hidden) say();
}
function fit() {
	const { clientWidth, clientHeight } = stage;
	const { width, height } = screen;
	// A window is never shown larger than it is on the Mac, where it has two pixels to a point.
	const scale = Math.min((clientWidth - 12) / width, (clientHeight - 12) / height, phone ? 1 : 0.5);
	const shown = width * scale;
	screen.style.width = `${shown}px`;
	screen.style.height = `${height * scale}px`;
	// The glass of a phone without a home button, an iPad, and a Mac window.
	const long = Math.max(width, height) / Math.min(width, height);
	const folds = info.hinge !== undefined, open = folds && Math.max(width, height) > 2400;
	const round = phone ? (folds ? 177 * scale : long > 2 ? Math.min(shown, height * scale) * 0.137 : long > 1.7 ? 2 : shown * 0.03) : 52 * scale;
	const corners = [round, round, round, round];
	// Folded, an iPhone Duo is nearly square along its hinge, which is on the left.
	if (folds && !open) corners[0] = corners[3] = 24 * scale;
	screen.style.borderRadius = corners.map((_, i) => `${corners[(i + 4 - turns) % 4]}px`).join(" ");
	const crease = $("crease"), bend = open ? Math.min(1, (180 - info.hinge) / 50) : 0;
	crease.hidden = !bend;
	crease.style.cssText = `width: ${shown}px; height: ${height * scale}px; border-radius: ${screen.style.borderRadius}; --bend: ${bend}; --across: ${turns % 2 ? "90deg" : "180deg"}`;
}
new ResizeObserver(() => { if (!screen.hidden) fit(); }).observe(stage);

// ---- The connection ----

function connect() {
	if (!window.VideoDecoder) return say("This browser can’t show live previews. Update it, or use the Mac desktop.");
	const address = new URL(`${base}/preview`, location.href);
	address.protocol = location.protocol === "https:" ? "wss:" : "ws:";
	const mine = socket = new WebSocket(address);
	mine.binaryType = "arraybuffer";
	mine.onmessage = ({ data }) => {
		if (mine !== socket) return;
		tries = 0;
		delay = 500;
		if (typeof data !== "string") {
			const bytes = new Uint8Array(data);
			return decode(bytes[0], bytes.subarray(1));
		}
		info = JSON.parse(data);
		if (info.kind) {
			phone = info.kind === "phone";
			screen.classList.toggle("phone", phone);
			$("controls").hidden = !phone && !matchMedia("(pointer: coarse)").matches;
			$("home").hidden = $("turn").hidden = !phone;
			$("fold").hidden = info.hinge === undefined;
			for (const button of $("fold").children) button.setAttribute("aria-checked", String(button.value === (info.hinge < 45 ? "0" : info.hinge > 165 ? "180" : "130")));
			if (!screen.hidden) fit();
			screen.setAttribute("aria-label", info.name);
		}
		if (info.state === "waiting") say(`Waiting for ${info.name} to open`);
		else if (info.state === "failed") say("The preview ended. Ask for it again to go on.");
		else if (info.state === "connecting") say("Connecting…");
		else if (screen.hidden) say("Loading…");
	};
	mine.onclose = async () => {
		if (mine !== socket) return;
		info = {};
		reset();
		// The Mac may be gone for good, which its session can tell.
		const response = await fetch(`${base}/heartbeat`, { method: "POST" }).catch(() => null);
		if (mine !== socket) return;
		if (response?.status === 409) return say("The Mac stopped. Ask for the preview again to go on.");
		if (++tries > 8) return say("Couldn’t reach the app.", true);
		say("Connecting…");
		setTimeout(() => { if (mine === socket) connect(); }, delay = Math.min(delay * 2, 8000));
	};
}
retry.onclick = () => { tries = 0; say("Connecting…"); connect(); };

// Someone who looks at the app keeps its Mac awake, for as long as they used it in the last quarter of an hour.
setInterval(() => {
	if (!document.hidden && socket?.readyState === 1 && Date.now() - used < 15 * 60_000) void fetch(`${base}/heartbeat`, { method: "POST" }).catch(() => {});
}, 60_000);

// ---- Pointer and touch ----

const at = (event) => {
	const box = screen.getBoundingClientRect();
	const place = (value) => Math.round(Math.min(1, Math.max(0, value)) * 1e5) / 1e5;
	return { x: place((event.clientX - box.left) / box.width), y: place((event.clientY - box.top) / box.height) };
};
// The same place, movement and edge on the glass as it is built, for a screen that is shown turned.
const onGlass = ({ x, y }) => [{ x, y }, { x: y, y: 1 - x }, { x: 1 - x, y: 1 - y }, { x: 1 - y, y: x }][turns];
const alongGlass = (dx, dy) => [[dx, dy], [dy, -dx], [-dx, -dy], [-dy, dx]][turns];
const BOTTOM = [3, 4, 2, 1];
const modifiers = ({ metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift }) => ({ meta, ctrl, alt, shift });
const fingers = new Map();
// Moves go out once a frame, however often the pointer reports them.
let next, frame;
function soon(message) {
	next = message;
	frame ??= requestAnimationFrame(() => { frame = undefined; if (next) act(next); next = undefined; });
}
function now(message) {
	if (next) act(next);
	next = undefined;
	act(message);
}

let press;
screen.addEventListener("pointerdown", (event) => {
	event.preventDefault();
	screen.setPointerCapture(event.pointerId);
	if (document.activeElement !== typing) screen.focus({ preventScroll: true });
	const point = onGlass(at(event));
	fingers.set(event.pointerId, point);
	if (phone) {
		if (fingers.size === 2) {
			const [one, two] = fingers.values();
			if (press) now({ type: "touch", phase: "end", ...one });
			press = { pinch: true };
			now({ type: "touch", phase: "begin", ...one, x2: two.x, y2: two.y });
		} else if (fingers.size === 1) {
			// Holding Option pinches around the middle, as in the Simulator. A swipe from the bottom edge goes home.
			press = { pinch: event.altKey, mirror: event.altKey, edge: at(event).y > 0.965 ? BOTTOM[turns] : undefined };
			now({ type: "touch", phase: "begin", ...point, ...mirrored(point), edge: press.edge });
		}
		return;
	}
	if (event.pointerType !== "touch") {
		press = { right: event.button === 2, clicks: event.detail || clicks(event) };
		return now({ type: "touch", phase: "begin", ...point, right: press.right, clicks: press.clicks, ...modifiers(event) });
	}
	// A finger on a Mac app: a tap clicks, a swipe scrolls, and holding still first drags.
	if (fingers.size > 1) return;
	press = { finger: true, start: point, last: point, count: clicks(event), hold: setTimeout(() => {
		press.dragging = true;
		now({ type: "touch", phase: "begin", ...point, clicks: 1 });
	}, 350) };
});
const mirrored = ({ x, y }) => press?.mirror ? { x2: 1 - x, y2: 1 - y } : {};
let lastClick = { time: 0, count: 0, x: 0, y: 0 };
function clicks({ timeStamp, clientX, clientY }) {
	const again = timeStamp - lastClick.time < 400 && Math.hypot(clientX - lastClick.x, clientY - lastClick.y) < 6;
	lastClick = { time: timeStamp, count: again ? lastClick.count + 1 : 1, x: clientX, y: clientY };
	return lastClick.count;
}
screen.addEventListener("pointermove", (event) => {
	const point = onGlass(at(event));
	if (!fingers.has(event.pointerId)) {
		if (!phone && event.pointerType === "mouse") soon({ type: "touch", phase: "hover", ...point });
		return;
	}
	fingers.set(event.pointerId, point);
	if (phone) {
		const [one, two] = fingers.values();
		return soon({ type: "touch", phase: "move", ...one, ...(two ? { x2: two.x, y2: two.y } : mirrored(one)), edge: press?.edge });
	}
	if (!press?.finger) return soon({ type: "touch", phase: "move", ...point, right: press?.right, ...modifiers(event) });
	if (press.dragging) return soon({ type: "touch", phase: "move", ...point });
	const dx = press.last.x - point.x, dy = press.last.y - point.y;
	if (!press.scrolling && Math.hypot(dx * screen.clientWidth, dy * screen.clientHeight) < 8) return;
	clearTimeout(press.hold);
	press.scrolling = true;
	press.last = point;
	turn(dx, dy, press.start);
});
function lift(event) {
	if (!fingers.has(event.pointerId)) return;
	const all = [...fingers.values()], point = onGlass(at(event));
	fingers.delete(event.pointerId);
	if (phone) {
		if (!press) return;
		if (press.pinch) {
			const [one, two] = all;
			now({ type: "touch", phase: "end", ...one, ...(two ? { x2: two.x, y2: two.y } : mirrored(one)) });
		} else now({ type: "touch", phase: "end", ...point, edge: press.edge });
		press = undefined;
		return;
	}
	if (!press) return;
	const { finger, dragging, scrolling, hold, right, clicks: count, start } = press;
	press = undefined;
	clearTimeout(hold);
	if (!finger) return now({ type: "touch", phase: "end", ...point, right, clicks: count, ...modifiers(event) });
	if (dragging) return now({ type: "touch", phase: "end", ...point, clicks: 1 });
	if (scrolling || event.type === "pointercancel") return;
	for (const phase of ["begin", "end"]) now({ type: "touch", phase, ...start, clicks: lastClick.count });
}
screen.addEventListener("pointerup", lift);
screen.addEventListener("pointercancel", lift);
screen.addEventListener("contextmenu", (event) => event.preventDefault());

let turned;
function turn(dx, dy, point) {
	if (turned) {
		turned.dx += dx;
		turned.dy += dy;
		return;
	}
	turned = { type: "scroll", dx, dy, ...point };
	requestAnimationFrame(() => { act(turned); turned = undefined; });
}
screen.addEventListener("wheel", (event) => {
	event.preventDefault();
	const unit = event.deltaMode === 1 ? 16 : 1;
	turn(...alongGlass(event.deltaX * unit / screen.clientWidth, event.deltaY * unit / screen.clientHeight), onGlass(at(event)));
}, { passive: false });

// ---- Keys ----

const NAMED = /^(Enter|Escape|Backspace|Tab|Home|End|PageUp|PageDown|Delete|Arrow(Left|Right|Up|Down))$/;
const down = new Map();
function key(event, isDown) {
	if (event.isComposing) return;
	// The key's own name can change while it is down, when Shift is let go first.
	const name = isDown ? event.key : down.get(event.code) ?? event.key;
	if (!NAMED.test(name) && [...name].length !== 1) return;
	// Pasting brings the person's own clipboard along, as text.
	if ((event.metaKey || event.ctrlKey) && name.toLowerCase() === "v") return;
	event.preventDefault();
	const held = modifiers(event);
	// macOS tells nothing of a key let go while Command is down, so such a key goes up again at once.
	const once = isDown && held.meta;
	if (isDown && !once) down.set(event.code, name);
	else if (!isDown && !down.delete(event.code)) return;
	// Option writes other letters on a Mac's keyboard. The letter is what counts then.
	if ([...name].length === 1 && !held.meta && !held.ctrl) held.alt = held.shift = false;
	act({ type: "key", name, down: isDown, ...held });
	if (once) act({ type: "key", name, down: false, ...held });
}
screen.addEventListener("keydown", (event) => key(event, true));
screen.addEventListener("keyup", (event) => key(event, false));
function release() {
	for (const name of down.values()) act({ type: "key", name, down: false });
	down.clear();
}
screen.addEventListener("blur", release);
screen.addEventListener("paste", (event) => {
	const text = event.clipboardData?.getData("text/plain");
	if (text) act({ type: "text", text: text.slice(0, 2000) });
});

// The keyboard of a phone or a tablet writes into a field nobody sees.
const tap = (name) => { for (const isDown of [true, false]) act({ type: "key", name, down: isDown }); };
$("keyboard").onpointerdown = (event) => event.preventDefault();
$("keyboard").onclick = () => { document.activeElement === typing ? typing.blur() : typing.focus({ preventScroll: true }); };
typing.addEventListener("beforeinput", (event) => {
	if (event.inputType === "insertCompositionText") return;
	event.preventDefault();
	if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") tap("Enter");
	else if (event.inputType.startsWith("delete")) tap("Backspace");
	else {
		const text = event.data ?? event.dataTransfer?.getData("text/plain");
		if (text) act({ type: "text", text: text.slice(0, 2000) });
	}
});
typing.addEventListener("compositionend", ({ data }) => {
	if (data) act({ type: "text", text: data.slice(0, 2000) });
	typing.value = "";
});
typing.addEventListener("focus", () => { typing.value = " "; });
$("home").onclick = () => act({ type: "home" });
$("turn").onclick = () => act({ type: "turn" });
$("fold").onclick = ({ target }) => { if (target.value) act({ type: "fold", hinge: Number(target.value) }); };

connect();
