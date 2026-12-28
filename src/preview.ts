// A live preview: an app that runs on the session's cloud Mac, seen and used from the web page and the apps. The Mac
// sends the pictures (macPreview.ts), the session passes them on to whoever is watching, and what a person taps and
// types goes the other way.
import { BRIDGE, KEYBOARD, SERVE_SIM, WINDOW } from "./macPreview.ts";

export type PreviewKind = "phone" | "mac";
// `folds` is an iPhone Duo, which needs the room of its open screen.
export type PreviewInfo = { preview: string; kind: PreviewKind; name: string; folds?: boolean };
// Kept with the Mac. `key` lets that Mac connect to this session and nothing else.
export type Preview = PreviewInfo & { key: string; state: "starting" | "live" | "failed"; error?: string };
export type PreviewChoice = { kind: PreviewKind; app?: string; device?: string };
type FromMac = { state?: unknown; name?: unknown; message?: unknown; hinge?: unknown };

// What the agent asked for, or nothing if it can't be shown.
export function parsePreview(text: string): PreviewChoice | undefined {
	let value: Record<string, unknown> | null;
	try { value = JSON.parse(text); } catch { return; }
	const { app, device } = value ?? {};
	const name = (text: unknown): text is string => typeof text === "string" && !!text.trim() && text.length <= 200 && !/[\0-\x1f]/.test(text);
	if (app !== undefined) return name(app) && device === undefined ? { kind: "mac", app: app.trim() } : undefined;
	if (device !== undefined) return name(device) ? { kind: "phone", device: device.trim() } : undefined;
	return { kind: "phone" };
}

// Replaces the last preview on the Mac, if any. The programs stay compiled there. $1 is the configuration, then come
// the bridge and the two programs.
export const START_PREVIEW = `mkdir -p /tmp/tiny-preview && cd /tmp/tiny-preview || exit 1
[[ -f pid ]] && sudo -n kill -KILL -- "-$(<pid)" 2>/dev/null
umask 077
printf %s "$1" > config.json
printf %s "$2" > bridge.mjs
[[ -f keys.m && "$(<keys.m)" == "$3" ]] || { printf '%s\\n' "$3" > keys.m; rm -f keys; }
[[ -f window.swift && "$(<window.swift)" == "$4" ]] || { printf '%s\\n' "$4" > window.swift; rm -f window; }
perl -MPOSIX -e 'setsid; exec @ARGV' sudo -n launchctl asuser "$(id -u)" sudo -H -u "$(id -un)" /bin/zsh -lc 'cd /tmp/tiny-preview && exec node bridge.mjs' >log 2>&1 </dev/null &
echo $! > pid`;
export const previewFiles = (config: object) => [JSON.stringify({ ...config, tool: SERVE_SIM }), BRIDGE, KEYBOARD.trimEnd(), WINDOW.trimEnd()];

// How many pictures may be on their way to someone. Beyond it they get no more until they have caught up, and then a
// whole one, so a slow connection shows fewer pictures and never old ones.
const AHEAD = 45;
const MAX_INPUT = 4096;

export class Relay {
	private source?: WebSocket;
	private said?: string;
	// Whether this connection of the Mac has said that its app can be seen. It says so again whenever the device is turned.
	private ready = false;
	private readonly viewers = new Map<WebSocket, { ahead: number; behind: boolean }>();
	private readonly heard: (message: FromMac) => void;
	constructor(heard: (message: FromMac) => void) { this.heard = heard; }

	// The Mac. It connects again by itself after a deploy or a lost connection, and the last one counts.
	attach() {
		return this.accept((socket) => {
			const last = this.source;
			this.source = socket;
			this.ready = false;
			this.end(last);
		}, (socket, data) => {
			if (socket !== this.source) return;
			if (typeof data !== "string") return this.show(data);
			let message: FromMac | null;
			try { message = JSON.parse(data); } catch { return; }
			if (!message) return;
			this.tell(data);
			this.heard(message);
			const ready = message.state === "ready";
			if (ready && !this.ready) this.ask();
			this.ready = ready;
		}, (socket) => {
			if (socket !== this.source) return;
			this.source = undefined;
			this.tell(JSON.stringify({ state: "connecting" }));
		});
	}

	view() {
		return this.accept((socket) => {
			this.viewers.set(socket, { ahead: 0, behind: true });
			socket.send(this.said ?? JSON.stringify({ state: "connecting" }));
			this.ask();
		}, (socket, data) => {
			const viewer = this.viewers.get(socket);
			if (!viewer || typeof data !== "string" || data.length > MAX_INPUT) return;
			let message: { type?: unknown; count?: unknown } | null;
			try { message = JSON.parse(data); } catch { return; }
			if (message?.type === "seen") {
				viewer.ahead = Math.max(0, viewer.ahead - (Number(message.count) || 0));
				if (viewer.behind && !viewer.ahead) this.ask();
			} else if (message?.type === "refresh") {
				Object.assign(viewer, { ahead: 0, behind: true });
				this.ask();
			} else if (message && message.type !== "pause") this.pass(data);
		}, (socket) => {
			if (this.viewers.delete(socket) && !this.viewers.size) this.pass('{"type":"pause"}');
		});
	}

	close() {
		const all = [this.source, ...this.viewers.keys()];
		this.said = this.source = undefined;
		this.viewers.clear();
		for (const socket of all) this.end(socket);
	}

	private accept(open: (socket: WebSocket) => void, message: (socket: WebSocket, data: string | ArrayBuffer) => void, closed: (socket: WebSocket) => void) {
		const [client, socket] = Object.values(new WebSocketPair());
		socket.accept();
		socket.binaryType = "arraybuffer";
		socket.addEventListener("message", ({ data }) => message(socket, data as string | ArrayBuffer));
		for (const type of ["close", "error"] as const) socket.addEventListener(type, () => {
			closed(socket);
			if (type === "error") this.end(socket);
		});
		open(socket);
		return new Response(null, { status: 101, webSocket: client });
	}
	private end(socket?: WebSocket) { try { socket?.close(); } catch {} }
	private pass(data: string) { try { this.source?.send(data); } catch {} }
	private ask() { if (this.viewers.size) this.pass('{"type":"refresh"}'); }
	private tell(data: string) {
		this.said = data;
		for (const socket of this.viewers.keys()) try { socket.send(data); } catch {}
	}

	private show(data: ArrayBuffer) {
		const [tag] = new Uint8Array(data, 0, Math.min(1, data.byteLength));
		if (tag !== 1 && tag !== 2 && tag !== 3) return;
		for (const [socket, viewer] of this.viewers) {
			if (tag === 3 && (viewer.behind || viewer.ahead >= AHEAD)) {
				viewer.behind = true;
				continue;
			}
			if (tag === 2) viewer.behind = false;
			if (tag !== 1) viewer.ahead++;
			try { socket.send(data); } catch {}
		}
	}
}
