// Codex's remote browser login (https://developers.openai.com/codex/auth). Wrangler can pipe a command
// over SSH without adding an OpenSSH key to the container. Forward only the CLI's loopback port, and
// only for the lifetime of this sign-in. Neither the Worker nor the app needs to interpret the callback.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

const [instance, login] = process.argv.slice(2);
const ssh = ["containers", "ssh", instance, "--no-tty", "--"];
const running = new Set();
function stop(child) {
	if (running.delete(child)) {
		try { process.kill(-child.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
	}
}
function finish(status) {
	for (const child of running) stop(child);
	if (status) console.log(status);
	process.exit(status === "done" ? 0 : 1);
}
process.on("SIGTERM", () => finish());
process.stdin.resume().on("end", () => finish());
setTimeout(() => finish("timeout"), 9 * 60_000);

function wrangler(...args) {
	const child = spawn("npx", ["--yes", "--prefer-offline", "wrangler@4.172.0", ...args], {
		detached: true, // Stop npx and its whole process group together, including Wrangler.
		env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "044370c7cf0a904fdd78e219cb09df54", WRANGLER_SEND_METRICS: "false" },
	});
	child.on("error", () => finish("node"));
	child.stdin.on("error", () => child.kill());
	child.on("close", () => running.delete(child));
	running.add(child);
	return child;
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) finish("node");
if (!/^[a-f0-9]{64}$/.test(instance)) finish("failed");
if (login === "login") {
	const auth = wrangler("login");
	auth.stdout.resume();
	auth.stderr.resume();
	if ((await once(auth, "close"))[0] !== 0) finish("cloudflare");
}

const tunnel = createServer((socket) => {
	socket.on("error", () => socket.destroy());
	// Browsers may preconnect without ever sending anything.
	socket.once("readable", () => {
		if (!socket.readableLength) return socket.destroy();
		const remote = wrangler(...ssh, "node", "-e", `
			const socket = require('node:net').connect(1455, '127.0.0.1');
			process.stdin.pipe(socket).pipe(process.stdout);
			socket.on('close', () => process.stdin.destroy());`);
		remote.stderr.resume();
		socket.pipe(remote.stdin);
		remote.stdout.pipe(socket);
		socket.on("close", () => stop(remote));
	});
});
tunnel.maxConnections = 4;
let opened = false;
let failure = "failed";
const cli = wrangler(...ssh, "sh", "-c", `
	export HOME=/root XDG_RUNTIME_DIR=/run/agent DBUS_SESSION_BUS_ADDRESS=unix:path=/run/agent/bus
	timeout 8m codex login && touch /run/agent/signed-in`);
for (const input of [cli.stdout, cli.stderr]) {
	createInterface({ input }).on("line", (line) => {
		if (/CLOUDFLARE_API_TOKEN|wrangler login|authentication error/i.test(line)) failure = "cloudflare";
		if (opened || !line.startsWith("https://auth.openai.com/oauth/authorize?")) return;
		const url = new URL(line);
		if (url.searchParams.get("redirect_uri") !== "http://127.0.0.1:1455/auth/callback") return finish("busy");
		opened = true;
		tunnel.on("error", () => finish("busy"));
		tunnel.listen(1455, "127.0.0.1", () => console.log(url.href));
	});
}
const [code] = await once(cli, "close");
// Let the browser finish reading Codex's success page even if the login command exited first.
if (opened) await Promise.race([new Promise(resolve => tunnel.close(resolve)), new Promise(resolve => setTimeout(resolve, 2000))]);
finish(code === 0 && opened ? "done" : code === 124 ? "timeout" : failure);
