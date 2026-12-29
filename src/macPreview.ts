// What runs on the cloud Mac while someone watches an app there: the bridge, which connects to the session, and the two
// small programs it compiles. The Mac opens the connection, so nothing on it listens to the internet.
//
// A picture travels as H.264 in messages of one byte that says what follows (1 the decoder's configuration, 2 a whole
// picture, 3 a change) and the data. serve-sim (https://github.com/EvanBacon/serve-sim, Apache 2.0) reads the iPhone
// Simulator's screen and touches it. WINDOW does the same for a Mac app.
export const SERVE_SIM = "serve-sim@0.1.50";

// Device Hub in Xcode 27 takes the simulator's input for itself while it is open, and leaves it cut off when it closes.
// Taking it back closes the apps in the simulator.
const FREE_INPUT = String.raw`
async function freeInput(id) {
	const flag = "com.apple.coredevice.dtuhidd.active";
	const inside = (...args) => run("xcrun", ["simctl", "spawn", id, ...args]);
	const { stdout } = await inside("notifyutil", "-g", flag).catch(() => ({ stdout: "" }));
	if (!stdout.trim().endsWith(" 1")) return false;
	await run("pkill", ["-9", "-x", "DeviceHub"]).catch(() => {});
	await inside("notifyutil", "-s", flag, "0");
	await inside("launchctl", "kickstart", "-k", "system/com.apple.backboardd").catch(() => {});
	return true;
}
`.trimStart();

// Installs and launches a built app, whatever built it, and says on its last line what the preview should show. tiny
// sends it to the Mac as a command (macCli.ts), so nothing of it stays there.
export const OPEN = String.raw`
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

const [given, wanted] = process.argv.slice(2), path = given.replace(/^~(?=\/)/, process.env.HOME), OUTPUT = "/tmp/tiny-app.log";
const run = promisify(execFile), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = async (...args) => (await run("xcrun", ["simctl", ...args], { maxBuffer: 1e8 })).stdout;
const lines = (text) => text.split("\n").filter(Boolean);
${FREE_INPUT}
async function read(app) {
	const mac = await stat(join(app, "Contents")).then(() => true, () => false);
	const plist = join(app, mac ? "Contents/Info.plist" : "Info.plist");
	const get = (key, as = "raw") => run("plutil", ["-extract", key, as, "-o", "-", plist]).then(({ stdout }) => stdout.trim(), () => "");
	const [id, name, platform, sdk, least, families] = await Promise.all([get("CFBundleIdentifier"), get("CFBundleExecutable"), get("DTPlatformName"), get("DTPlatformVersion"), get("MinimumOSVersion"), get("UIDeviceFamily", "json")]);
	return { app, id, name, platform: mac ? "macosx" : platform || "iphonesimulator", sdk, least, families, built: (await stat(join(app, mac ? "Contents/MacOS" : "", name)).catch(() => stat(app))).mtimeMs };
}

// The app at the path or in the folder. What only tests or a real iPhone can use doesn't count.
async function find() {
	const found = await stat(path).catch(() => { throw "There is no " + path + " on the Mac. If the Mac stopped after the build, its files went with it: build again, then repeat this."; });
	if (found.isFile() && found.mode & 0o111) return read(await wrap(await realpath(path)));
	const { stdout } = await run("find", [await realpath(path), "-name", "node_modules", "-prune", "-o", "-name", "Index.noindex", "-prune", "-o", "-type", "d", "-name", "*.app", "-prune", "-print"], { maxBuffer: 1e8 });
	const all = await Promise.all(lines(stdout).filter((app) => !app.endsWith("-Runner.app")).map(read));
	const newest = new Map();
	for (const app of all.sort((a, b) => a.built - b.built)) if (["iphonesimulator", "macosx"].includes(app.platform)) newest.set(app.id + app.platform, app);
	const apps = [...newest.values()];
	if (apps.length > 1) throw "Several apps are in " + path + ". Name one:\n" + apps.map(({ app }) => app).join("\n");
	if (apps.length) return apps[0];
	if (all.length) throw all[0].app + " is built for " + all[0].platform + ". A preview shows apps for the iPhone and iPad simulator (iphonesimulator) and for the Mac.";
	throw "There is no .app in " + path + ".";
}

// A Swift package makes a program without a bundle, and macOS gives those no menus and no keyboard.
async function wrap(program) {
	const name = basename(program), app = "/private/tmp/tiny-apps/" + name + ".app", inside = join(app, "Contents/MacOS");
	await rm(app, { recursive: true, force: true });
	await mkdir(inside, { recursive: true });
	await cp(program, join(inside, name));
	for (const other of await readdir(dirname(program))) if (/\.(bundle|framework|dylib)$/.test(other)) await symlink(join(dirname(program), other), join(inside, other));
	const keys = { CFBundleExecutable: name, CFBundleName: name, CFBundleIdentifier: "local." + name.replace(/[^A-Za-z0-9]/g, "-"), CFBundlePackageType: "APPL", NSHighResolutionCapable: true };
	await writeFile(join(app, "Contents/Info.plist"), JSON.stringify(keys));
	await run("plutil", ["-convert", "xml1", join(app, "Contents/Info.plist")]);
	return app;
}

const version = (text) => { const [major = 0, minor = 0] = text.split(/[.-]/).map(Number); return major * 100 + minor; };
async function simulator({ sdk, least, families }, last) {
	const { devices } = JSON.parse(await simctl("list", "devices", "available", "-j"));
	const all = Object.entries(devices).flatMap(([runtime, list]) => {
		const os = runtime.split("SimRuntime.iOS-")[1];
		return os ? list.map(({ udid, name, state, dataPath }) => ({ udid, name, dataPath, os: os.replace("-", "."), on: state === "Booted" })) : [];
	});
	// First what is on, then the system the app was built for, or the nearest one.
	const built = version(sdk) || 1e6, far = ({ os }) => version(os) > built ? 1e6 + version(os) : built - version(os);
	all.sort((a, b) => (b.udid === last) - (a.udid === last) || b.on - a.on || far(a) - far(b));
	const fits = all.filter(({ os }) => version(os) >= version(least));
	if (!fits.length) throw "The app needs iOS " + least + ", and no simulator on this Mac has it.";
	const kind = families && !families.includes("1") ? /^iPad/ : /^iPhone/;
	const chosen = fits.find(({ udid, name }) => wanted ? udid === wanted || name === wanted : kind.test(name));
	if (!chosen) throw "No simulator is named " + wanted + ". There are: " + [...new Set(fits.map(({ name }) => name))].join(", ");
	return chosen;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch ({ code }) { return code === "EPERM"; } };
async function stays(app, pid) {
	for (let i = 0; i < 25; i++, await wait(200)) if (!alive(pid)) {
		const printed = (await readFile(OUTPUT, "utf8").catch(() => "")).trim();
		throw app.name + " quit right after it started. " + (printed ? "It printed:\n" + printed.slice(-3000) : "It printed nothing. macOS may have a report in ~/Library/Logs/DiagnosticReports.");
	}
}

async function phone(app, last) {
	const { udid, name, os, dataPath } = await simulator(app, last);
	await run("xcrun", ["simctl", "bootstatus", udid, "-b"], { timeout: 300_000 });
	await freeInput(udid);
	await simctl("install", udid, app.app);
	// simctl writes what the app prints to a path inside the simulator.
	const printed = join(dataPath, OUTPUT);
	await rm(printed, { force: true });
	await symlink(printed, OUTPUT);
	const pid = Number((await simctl("launch", "--terminate-running-process", "--stdout=" + OUTPUT, "--stderr=" + OUTPUT, udid, app.id)).split(": ")[1]);
	await stays(app, pid);
	return [{ device: udid }, app.id + " runs on " + name + ", iOS " + os + " (" + udid + ")."];
}

async function mac(app) {
	const program = join(app.app, "Contents/MacOS", app.name);
	const running = async () => lines((await run("ps", ["-axo", "pid=,comm="])).stdout).map((line) => line.trim().split(/ (.*)/)).filter(([, name]) => name === program).map(([pid]) => Number(pid));
	for (const pid of await running()) {
		process.kill(pid);
		for (let i = 0; alive(pid) && i < 25; i++) await wait(200);
		if (alive(pid)) process.kill(pid, "SIGKILL");
	}
	await run("open", ["-F", "--stdout", OUTPUT, "--stderr", OUTPUT, app.app]).catch(({ stderr }) => {
		throw /spawn failed/.test(stderr) ? "macOS refuses to start " + app.app + ". An entitlement that needs an Apple account, such as iCloud or push, does that. Build it with CODE_SIGNING_ALLOWED=NO for the preview." : stderr;
	});
	let pid;
	for (let i = 0; !pid && i < 50; i++, await wait(200)) [pid] = await running();
	await stays(app, pid ?? 0);
	return [{ app: app.app }, app.id + " runs on the Mac."];
}

try {
	await rm(OUTPUT, { force: true });
	// What the preview shows now. The same app launched again shows there by itself.
	const now = await readFile("/tmp/tiny-preview/config.json", "utf8").then(JSON.parse, () => ({}));
	if (!alive(Number(await readFile("/tmp/tiny-preview/pid", "utf8").catch(() => "")) || 1e9)) now.kind = "";
	const app = await find();
	const [choice, said] = await (app.platform === "macosx" ? mac(app) : phone(app, now.kind === "phone" && now.device));
	// One app is shown at a time, and a second simulator slows everything down. The new preview turns off the last one.
	if (now.kind === "phone" && now.device && now.device !== choice.device) await writeFile("/tmp/tiny-preview/last", now.device);
	console.log(said + " What it prints is in " + OUTPUT + ".");
	console.log(JSON.stringify({ choice, shown: now.kind !== "" && (choice.device ?? choice.app) === (now.device ?? now.app) }));
} catch (error) {
	console.error(error.stderr || error.message || error);
	process.exit(1);
}
`.trimStart();

export const BRIDGE = String.raw`
import { execFile, spawn } from "node:child_process";
import { access, readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";

const { url, key, kind, app, device, tool } = JSON.parse(await readFile("config.json", "utf8"));
const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
${FREE_INPUT}
// ---- The session ----

let socket, state = null, lost = Date.now();
function tell(next) {
	state = next;
	if (socket?.readyState === 1) socket.send(JSON.stringify(state));
}
function connect() {
	const mine = socket = new WebSocket(url, { headers: { authorization: "Bearer " + key } });
	mine.binaryType = "arraybuffer";
	mine.onopen = () => {
		lost = Infinity;
		if (state) tell(state);
	};
	mine.onmessage = ({ data }) => { try { heard(JSON.parse(data)); } catch (error) { console.error(error); } };
	mine.onerror = () => {};
	mine.onclose = () => {
		source.pause();
		if (lost === Infinity) lost = Date.now();
		if (Date.now() - lost > 10 * 60_000) process.exit();
		setTimeout(connect, 1000);
	};
}
function fail(message) {
	console.error(message);
	tell({ state: "failed", message });
	setTimeout(() => process.exit(1), 2000);
}

// A picture the network can't take yet is worth less than the next one. After a gap only a whole picture helps.
let gap = false;
function show(tag, data) {
	if (socket?.readyState !== 1 || tag > 3) return;
	if (socket.bufferedAmount > 1_500_000) {
		if (!gap) setTimeout(() => source.refresh(), 1000);
		gap = true;
	}
	if (gap && tag === 3) return;
	if (tag === 2) gap = false;
	const message = new Uint8Array(data.length + 1);
	message[0] = tag;
	message.set(data, 1);
	socket.send(message);
}
// Each message in the stream follows its length in four bytes.
async function read(stream, each) {
	let rest = Buffer.alloc(0);
	for await (const chunk of stream) {
		rest = rest.length ? Buffer.concat([rest, chunk]) : Buffer.from(chunk);
		let at = 0;
		while (rest.length - at >= 4) {
			const size = rest.readUInt32BE(at);
			if (rest.length - at - 4 < size) break;
			each(rest[at + 4], rest.subarray(at + 5, at + 4 + size));
			at += 4 + size;
		}
		rest = rest.subarray(at);
	}
}

// ---- Keys ----

// Each key's place on a US keyboard: its USB usage, which iOS takes, and its Mac key code.
const LETTERS = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6], DIGITS = [18, 19, 20, 21, 23, 22, 26, 28, 25, 29];
const KEYS = {
	...Object.fromEntries("abcdefghijklmnopqrstuvwxyz".split("").map((name, i) => [name, [4 + i, LETTERS[i]]])),
	...Object.fromEntries("1234567890".split("").map((name, i) => [name, [30 + i, DIGITS[i]]])),
	Enter: [40, 36], Escape: [41, 53], Backspace: [42, 51], Tab: [43, 48], " ": [44, 49], "-": [45, 27], "=": [46, 24], "[": [47, 33], "]": [48, 30],
	"\\": [49, 42], ";": [51, 41], "'": [52, 39], "\x60": [53, 50], ",": [54, 43], ".": [55, 47], "/": [56, 44],
	Home: [74, 115], PageUp: [75, 116], Delete: [76, 117], End: [77, 119], PageDown: [78, 121],
	ArrowRight: [79, 124], ArrowLeft: [80, 123], ArrowDown: [81, 125], ArrowUp: [82, 126],
};
const SHIFTED = Object.fromEntries('!1 @2 #3 $4 %5 ^6 &7 *8 (9 )0 _- += {[ }] |\\ :; "\' ~\x60 <, >. ?/'.split(" ").map((pair) => [pair[0], pair[1]]));
// The key that writes a character, and whether it takes Shift.
function keyFor(name) {
	if (Object.hasOwn(KEYS, name)) return { key: KEYS[name], shift: false };
	const plain = Object.hasOwn(SHIFTED, name) ? SHIFTED[name] : /^[A-Z]$/.test(name) ? name.toLowerCase() : undefined;
	return plain && { key: KEYS[plain], shift: true };
}
const NAMED = { "\n": "Enter", "\t": "Tab" };
// The keys that write a letter on a US keyboard: Option and a letter for the accent, then the letter under it.
const ACCENTS = { "\u0301": ["e", "aeiou"], "\u0300": ["\x60", "aeiou"], "\u0302": ["i", "aeiou"], "\u0308": ["u", "aeiou"], "\u0303": ["n", "ano"] };
const OPTION = { "¡": "1", "¿": "?", "€": "@", "ç": "c", "Ç": "C" };
function strokesFor(letter) {
	const stroke = (name, alt) => { const found = keyFor(NAMED[name] ?? name); return found && { usage: found.key[0], shift: found.shift, alt }; };
	const plain = stroke(letter);
	if (plain) return [plain];
	if (OPTION[letter]) return [stroke(OPTION[letter], true)];
	const [base, accent, more] = letter.normalize("NFD"), [key, over] = ACCENTS[accent] ?? [];
	return key && !more && over.includes(base.toLowerCase()) ? [stroke(key, true), stroke(base)] : undefined;
}

// ---- The iPhone Simulator ----

class Phone {
	held = new Map();

	async start() {
		const { devices } = JSON.parse((await run("xcrun", ["simctl", "list", "devices", "booted", "-j"])).stdout);
		const booted = Object.values(devices).flat().filter((entry) => !device || entry.udid === device || entry.name === device);
		if (!booted.length) throw new Error((device ? "No booted simulator is named " + device + "." : "No simulator is booted.") + " Run tiny mac preview with the path of the .app you built, which boots one and launches the app in it.");
		if (booted.length > 1) throw new Error("Several simulators are booted. Choose one with --device: " + booted.map((entry) => entry.name + " (" + entry.udid + ")").join(", "));
		this.id = booted[0].udid;
		this.name = booted[0].name;
		if (await freeInput(this.id)) throw new Error("Device Hub had taken over the simulator’s input, so it was closed, and the apps in the simulator with it. Run tiny mac preview with the path of the app again, or launch the app and run this again. Don’t open Device Hub during a preview.");
		await Promise.all([this.serve(), this.keyboard()]);
		tell({ state: "ready", kind, name: this.name });
	}

	async serve() {
		await access("node_modules/serve-sim/package.json").catch(() => run("npm", ["install", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", tool]));
		const server = spawn("node_modules/.bin/serve-sim", ["--no-preview", "--quiet", "--port", "3917", "--max-bitrate", "6", this.id], { stdio: ["ignore", "ignore", "inherit"] });
		server.on("exit", () => fail("The simulator’s stream ended. Run tiny mac preview again."));
		const at = "http://127.0.0.1:3917/helper/" + this.id;
		for (let tries = 0; !await fetch(at + "/health").then((response) => response.ok, () => false); tries++) {
			if (tries > 150) throw new Error("The simulator’s stream didn’t start.");
			await wait(200);
		}
		this.at = at;
		await this.control();
	}

	control() {
		return new Promise((resolve) => {
			const open = () => {
				this.input = new WebSocket(this.at.replace("http", "ws") + "/ws");
				this.input.onopen = resolve;
				this.input.onerror = () => {};
				this.input.onclose = () => setTimeout(open, 500);
			};
			open();
		});
	}

	// iOS 27 ignores the keys a Mac sends to it, so this keyboard stands inside the simulator.
	async keyboard() {
		await access("keys").catch(() => run("xcrun", ["--sdk", "iphonesimulator", "clang", "-arch", "arm64", "-mios-simulator-version-min=15.0", "-fobjc-arc", "-framework", "Foundation", "-Wl,-adhoc_codesign", "-o", "keys", "keys.m"]));
		this.keys = spawn("xcrun", ["simctl", "spawn", this.id, process.cwd() + "/keys"], { stdio: ["pipe", "ignore", "inherit"] });
		this.keys.stdin.on("error", () => {});
		this.keys.on("exit", () => setTimeout(() => this.keyboard().catch(console.error), 2000));
	}
	press(usages) { this.keys?.stdin.write(usages.map(([usage, down]) => usage + " " + down + "\n").join("")); }

	refresh() {
		this.pause();
		if (!this.at) return;
		const request = this.request = new AbortController();
		void fetch(this.at + "/stream.avcc", { signal: request.signal }).then(({ body }) => read(body, (tag, data) => { if (!request.signal.aborted) show(tag, data); })).catch(() => {}).then(async () => {
			await wait(500);
			if (!request.signal.aborted) this.refresh();
		});
	}
	pause() { this.request?.abort(); }

	send(tag, data) { if (this.input?.readyState === 1) this.input.send(Buffer.concat([Buffer.from([tag]), Buffer.from(JSON.stringify(data))])); }

	heard({ type, phase, x, y, x2, y2, edge, dx, dy, name, down, meta, ctrl, alt, shift, text }) {
		if (type === "touch") {
			if (x2 === undefined) this.send(3, { type: phase, x, y, ...(edge ? { edge } : {}) });
			else this.send(5, { type: phase, x1: x, y1: y, x2, y2 });
		} else if (type === "scroll") this.send(11, { dx, dy, x, y });
		else if (type === "home") this.send(4, { button: "home" });
		else if (type === "text") this.write(text);
		else if (type === "key") {
			const found = keyFor(name);
			if (!found) { if (down && [...name].length === 1) this.write(name); return; }
			const [usage] = found.key;
			if (down) {
				if (this.held.has(usage)) return;
				const extra = [[227, meta], [224, ctrl], [226, alt], [225, shift || found.shift]].filter(([, on]) => on).map(([modifier]) => modifier);
				this.held.set(usage, extra);
				this.press([...extra.map((modifier) => [modifier, 1]), [usage, 1]]);
			} else if (this.held.has(usage)) this.release(usage);
		}
	}
	release(usage) {
		const extra = this.held.get(usage);
		this.held.delete(usage);
		this.press([[usage, 0], ...extra.map((modifier) => [modifier, 0])]);
	}

	// Letters go in as keys, with their accents, and what a US keyboard can't write is pasted. So is a longer text: iOS
	// puts spaces around what is pasted next to a word, so it goes in as one piece.
	write(text) {
		this.writing = (this.writing ?? Promise.resolve()).then(async () => {
			const strokes = [...text].map(strokesFor);
			if (text.length > 40 || strokes.includes(undefined)) {
				await new Promise((resolve) => spawn("xcrun", ["simctl", "pbcopy", this.id], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, LANG: "en_US.UTF-8" } }).on("exit", resolve).stdin.end(text));
				this.press([[227, 1], [25, 1], [25, 0], [227, 0]]);
				return wait(150);
			}
			for (const { usage, shift, alt } of strokes.flat()) {
				const extra = [...(shift ? [225] : []), ...(alt ? [226] : [])];
				this.press([...extra.map((modifier) => [modifier, 1]), [usage, 1], [usage, 0], ...extra.map((modifier) => [modifier, 0])]);
				await wait(12);
			}
		}).catch(console.error);
	}
}

// ---- A Mac app ----

class Desktop {
	async start() {
		await access("window").catch(() => run("xcrun", ["swiftc", "-O", "-swift-version", "5", "-o", "window", "window.swift"]));
		// The Dock lies over the foot of a tall window and would take its clicks.
		await run("defaults", ["write", "com.apple.dock", "autohide", "-bool", "true"]).then(() => run("killall", ["Dock"])).catch(() => {});
		this.program = spawn("./window", [app], { stdio: ["pipe", "pipe", "inherit"] });
		this.program.stdin.on("error", () => {});
		this.program.on("exit", () => fail("The window’s stream ended. Run tiny mac preview again."));
		let missing, seen = false;
		void read(this.program.stdout, (tag, data) => {
			if (tag !== 9) return show(tag, data);
			const { state, name, others } = JSON.parse(data);
			seen ||= state === "ready";
			missing = others ? "No app named " + name + " is running. These are: " + (others.join(", ") || "none") + "." : name + " is running but has no window on the screen.";
			tell({ state, kind, name });
		});
		// Later it may well be gone for a while, during a build.
		setTimeout(() => { if (!seen && missing) fail(missing); }, 30_000);
	}
	write(data) { this.program?.stdin.write(JSON.stringify(data) + "\n"); }
	refresh() { this.write({ type: "refresh" }); }
	pause() { this.write({ type: "pause" }); }
	heard(event) {
		if (event.type === "key") {
			const letter = [...event.name].length === 1, found = keyFor(event.name);
			if (found || letter) this.write({ ...event, code: found?.key[1] ?? 0, shift: !!(event.shift || found?.shift), text: letter ? event.name : "" });
		} else if (event.type === "text") {
			for (const letter of event.text) for (const down of [true, false]) this.heard({ type: "key", name: NAMED[letter] ?? letter, down });
		} else this.write(event);
	}
}

const source = kind === "phone" ? new Phone() : new Desktop();
function heard(message) {
	if (message.type === "refresh") source.refresh();
	else if (message.type === "pause") {
		source.pause();
		// Whoever left can't let go of a key any more.
		if (kind === "phone") for (const usage of [...source.held.keys()]) source.release(usage);
	}
	else if (state?.state === "ready") source.heard(message);
}
connect();
// The simulator tiny chose for the app shown before, now that another took its place.
readFile("last", "utf8").then(async (last) => {
	await rm("last");
	await run("xcrun", ["simctl", "shutdown", last]);
}).catch(() => {});
source.start().catch((error) => fail(error.stderr ? String(error.stderr).slice(-1500) : error.message));
`.trimStart();

// A keyboard inside the iPhone Simulator. It reads "usage down" lines.
export const KEYBOARD = String.raw`
#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <mach/mach_time.h>
#import <objc/message.h>

@interface Keyboard : NSObject
@end
@implementation Keyboard
- (id)propertyForKey:(NSString *)key forService:(id)service {
	return @{@"PrimaryUsagePage": @1, @"PrimaryUsage": @6, @"DeviceUsagePairs": @[@{@"DeviceUsagePage": @1, @"DeviceUsage": @6}],
		@"Transport": @"USB", @"Product": @"tiny keyboard", @"Built-In": @NO, @"VendorID": @0, @"ProductID": @0, @"VersionNumber": @0}[key];
}
- (BOOL)setProperty:(id)value forKey:(NSString *)key forService:(id)service { return YES; }
- (id)copyEventMatching:(id)matching forService:(id)service { return nil; }
- (BOOL)setOutputEvent:(id)event forService:(id)service { return YES; }
- (void)notification:(uint32_t)type withProperty:(id)property forService:(id)service {}
@end

int main(void) {
	dlopen("/System/Library/PrivateFrameworks/HID.framework/HID", RTLD_NOW);
	void *io = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_NOW);
	CFTypeRef (*event)(CFAllocatorRef, uint64_t, uint32_t, uint32_t, Boolean, uint32_t) = dlsym(io, "IOHIDEventCreateKeyboardEvent");
	id service = [[NSClassFromString(@"HIDVirtualEventService") alloc] init], keyboard = [Keyboard new];
	if (!event || !service) { fprintf(stderr, "No keyboard in this simulator\n"); pause(); }
	((void (*)(id, SEL, id))objc_msgSend)(service, sel_registerName("setDelegate:"), keyboard);
	((void (*)(id, SEL, id))objc_msgSend)(service, sel_registerName("setDispatchQueue:"), dispatch_queue_create("keys", DISPATCH_QUEUE_SERIAL));
	((void (*)(id, SEL))objc_msgSend)(service, sel_registerName("activate"));
	unsigned usage, down;
	while (scanf("%u %u", &usage, &down) == 2) @autoreleasepool {
		CFTypeRef key = event(NULL, mach_absolute_time(), 7, usage, down, 0);
		((BOOL (*)(id, SEL, id))objc_msgSend)(service, sel_registerName("dispatchEvent:"), (__bridge id)key);
		CFRelease(key);
	}
	return 0;
}
`.trimStart();

// Shows one Mac app: its largest window, with the menus and sheets over it, and nothing of the desktop behind.
export const WINDOW = String.raw`
import AppKit
import ScreenCaptureKit
import VideoToolbox

let wanted = CommandLine.arguments[1].lowercased()
let output = DispatchQueue(label: "output")
let work = DispatchQueue(label: "work")

func note(_ error: Error) { FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8)) }

// Waiting for the reader keeps old pictures from piling up: ScreenCaptureKit skips what nobody took.
func emit(_ tag: UInt8, _ data: Data) {
	output.sync {
		var size = UInt32(data.count + 1).bigEndian
		var message = Data(bytes: &size, count: 4)
		message.append(tag)
		message.append(data)
		try? FileHandle.standardOutput.write(contentsOf: message)
	}
}

final class Show: NSObject, SCStreamOutput, SCStreamDelegate {
	var app: NSRunningApplication?
	var frame = CGRect.zero
	var stream: SCStream?
	var encoder: VTCompressionSession?
	var last: CVPixelBuffer?
	var playing = false, whole = true, said = "", starting = false
	// Where the window was when a drag began, because dragging its title bar moves it under the pointer.
	var held: CGRect?

	// "others" is what runs instead of an app that doesn't.
	func say(_ state: String, _ name: String, _ others: [String]? = nil) {
		let message = "\(state) \(name) \(others ?? [])"
		guard said != message else { return }
		said = message
		emit(9, try! JSONSerialization.data(withJSONObject: ["state": state, "name": name, "others": others as Any? ?? NSNull()]))
	}

	// Follows the app as it is quit, built, opened again, moved, and resized.
	func look() {
		let running = NSWorkspace.shared.runningApplications.filter { app in
			!app.isTerminated && [app.localizedName, app.bundleIdentifier, app.bundleURL?.deletingPathExtension().lastPathComponent, app.bundleURL?.path].contains { $0?.lowercased() == wanted }
		}
		let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).filter { $0[kCGWindowLayer as String] as? Int == 0 }
		var best: (NSRunningApplication, CGRect)?
		for app in running {
			for window in windows where window[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier {
				guard let bounds = window[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: bounds), rect.width > 60, rect.height > 60 else { continue }
				if rect.width * rect.height > (best.map { $0.1.width * $0.1.height } ?? 0) { best = (app, rect) }
			}
		}
		guard let (found, rect) = best else {
			if stream != nil { stop() }
			return say("waiting", running.first?.localizedName ?? CommandLine.arguments[1], running.isEmpty ? NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.localizedName) : nil)
		}
		if found.processIdentifier != app?.processIdentifier || stream == nil {
			guard !starting else { return }
			stop()
			start(found, rect)
		} else if rect != frame {
			let resized = rect.size != frame.size
			frame = rect
			if resized { last = nil; encoder = nil; whole = true }
			stream?.updateConfiguration(configuration()) { _ in }
		}
	}

	func configuration() -> SCStreamConfiguration {
		let settings = SCStreamConfiguration()
		let scale = min(2, 2560 / max(frame.width, frame.height))
		settings.sourceRect = frame
		settings.width = Int(frame.width * scale) & ~1
		settings.height = Int(frame.height * scale) & ~1
		settings.minimumFrameInterval = CMTime(value: 1, timescale: 60)
		settings.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
		settings.showsCursor = false
		settings.queueDepth = 5
		settings.ignoreShadowsDisplay = true
		return settings
	}

	func start(_ found: NSRunningApplication, _ rect: CGRect) {
		starting = true
		app = found
		frame = rect
		found.activate()
		settle(found, rect)
		SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, error in
			work.async {
				guard let content, let display = content.displays.first, let mine = content.applications.first(where: { $0.processID == found.processIdentifier }) else {
					self.starting = false
					if let error { note(error) }
					return
				}
				let stream = SCStream(filter: SCContentFilter(display: display, including: [mine], exceptingWindows: []), configuration: self.configuration(), delegate: self)
				try? stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: work)
				stream.startCapture { error in
					work.async {
						self.starting = false
						if let error { return note(error) }
						self.stream = stream
						self.whole = true
						self.say("ready", found.localizedName ?? CommandLine.arguments[1])
					}
				}
			}
		}
	}

	// Against the right edge of the screen, macOS opens every menu to the left, which keeps it over the window.
	func settle(_ found: NSRunningApplication, _ rect: CGRect) {
		var windows: CFTypeRef?
		AXUIElementCopyAttributeValue(AXUIElementCreateApplication(found.processIdentifier), kAXWindowsAttribute as CFString, &windows)
		for window in windows as? [AXUIElement] ?? [] {
			var value: CFTypeRef?
			var place = CGPoint.zero
			AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &value)
			guard let value, AXValueGetValue(value as! AXValue, .cgPoint, &place), place == rect.origin else { continue }
			place.x = CGDisplayBounds(CGMainDisplayID()).maxX - rect.width
			if let moved = AXValueCreate(.cgPoint, &place) { AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, moved) }
		}
	}

	func stop() {
		stream?.stopCapture { _ in }
		stream = nil
		encoder = nil
		last = nil
		app = nil
	}

	func stream(_ stream: SCStream, didStopWithError error: Error) { work.async { if self.stream === stream { self.stop() } } }

	func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
		guard let notes = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
			notes.first?[.status] as? Int == SCFrameStatus.complete.rawValue, let picture = buffer.imageBuffer else { return }
		last = picture
		encode(picture)
	}

	func encode(_ picture: CVPixelBuffer) {
		guard playing else { return }
		if encoder == nil {
			VTCompressionSessionCreate(allocator: nil, width: Int32(CVPixelBufferGetWidth(picture)), height: Int32(CVPixelBufferGetHeight(picture)), codecType: kCMVideoCodecType_H264,
				encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &encoder)
			guard let encoder else { return }
			for (key, value) in [(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue as CFTypeRef), (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse as CFTypeRef),
				(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel as CFTypeRef), (kVTCompressionPropertyKey_AverageBitRate, 6_000_000 as CFNumber),
				(kVTCompressionPropertyKey_ExpectedFrameRate, 60 as CFNumber), (kVTCompressionPropertyKey_MaxKeyFrameInterval, 100_000 as CFNumber)] {
				VTSessionSetProperty(encoder, key: key, value: value)
			}
			whole = true
		}
		guard let encoder else { return }
		let options = whole ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
		whole = false
		VTCompressionSessionEncodeFrame(encoder, imageBuffer: picture, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), duration: .invalid, frameProperties: options, infoFlagsOut: nil) { status, _, sample in
			guard status == noErr, let sample, let data = try? sample.dataBuffer?.dataBytes() else { return }
			let notes = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
			let change = notes?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false
			if !change, let format = sample.formatDescription,
				let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any], let description = atoms["avcC"] as? Data {
				emit(1, description)
			}
			emit(change ? 3 : 2, data)
		}
	}

	func heard(_ event: [String: Any]) {
		let type = event["type"] as? String
		if type == "pause" { playing = false; return }
		if type == "refresh" {
			playing = true
			whole = true
			if let last { encode(last) }
			return
		}
		guard let app, !app.isTerminated else { return }
		func number(_ key: String) -> Double { (event[key] as? NSNumber)?.doubleValue ?? 0 }
		func flag(_ key: String) -> Bool { event[key] as? Bool ?? false }
		let phase = event["phase"] as? String
		if phase == "begin" { held = frame }
		let area = held ?? frame
		let point = CGPoint(x: area.minX + number("x") * area.width, y: area.minY + number("y") * area.height)
		if phase == "end" { held = nil }
		var flags = CGEventFlags()
		if flag("meta") { flags.insert(.maskCommand) }
		if flag("ctrl") { flags.insert(.maskControl) }
		if flag("alt") { flags.insert(.maskAlternate) }
		if flag("shift") { flags.insert(.maskShift) }
		// Another app in front would take the click or the key.
		if type != "touch" || phase == "begin", NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier { app.activate(); usleep(80_000) }
		switch type {
		case "touch":
			let right = flag("right")
			let kind: CGEventType = switch phase {
			case "begin": right ? .rightMouseDown : .leftMouseDown
			case "end": right ? .rightMouseUp : .leftMouseUp
			case "hover": .mouseMoved
			default: right ? .rightMouseDragged : .leftMouseDragged
			}
			guard let mouse = CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: right ? .right : .left) else { return }
			if phase != "hover" { mouse.setIntegerValueField(.mouseEventClickState, value: Int64(max(1, number("clicks")))) }
			mouse.flags = flags
			mouse.post(tap: .cghidEventTap)
		case "scroll":
			CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
			let turn = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(clamping: Int(-number("dy") * area.height)), wheel2: Int32(clamping: Int(-number("dx") * area.width)), wheel3: 0)
			turn?.location = point
			turn?.post(tap: .cghidEventTap)
		case "key":
			guard let key = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(number("code")), keyDown: flag("down")) else { return }
			key.flags = flags
			if let text = event["text"] as? String, !text.isEmpty, !flag("meta"), !flag("ctrl") {
				let letters = Array(text.utf16)
				key.keyboardSetUnicodeString(stringLength: letters.count, unicodeString: letters)
			}
			key.post(tap: .cghidEventTap)
		default: break
		}
	}
}

let show = Show()
let clock = DispatchSource.makeTimerSource(queue: work)
clock.schedule(deadline: .now(), repeating: 0.25)
clock.setEventHandler { show.look() }
clock.resume()
Thread.detachNewThread {
	while let line = readLine() {
		guard let event = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
		work.async { show.heard(event) }
	}
	exit(0)
}
// AppKit tells what runs only while its loop turns.
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.run()
`.trimStart();
