import { previewFiles, START_PREVIEW } from "./preview.ts";

// Namespace's Connect JSON API. Neither a container nor a desktop client supplies an
// instance ID, an upstream URL, or any of the headers sent to Namespace.
const COMPUTE = "https://us.compute.namespaceapis.com";
const API = "/namespace.cloud.compute.v1beta.";
export const MAC_LIMIT = 32 * 1024 * 1024;
export const MAC_IDLE_MINUTES = 5;
export const MAC_LEASE = 60 * 60_000;
export const MAC_RUN_MINUTES = 30;

// Deployment capability only. The Worker authenticates the account and the
// session checks its project grant. Cleanup must work after access is revoked.
export function macToken(env: Env) {
	return (env as { NAMESPACE_TOKEN?: string }).NAMESPACE_TOKEN;
}

export type Mac = { instanceId: string; endpoint: string; deadline: number };
type Grant = { resourceType: string; resourceId: string; actions: string[] };
type Instance = {
	metadata: { instanceId: string; deadline: string };
	extendedMetadata: { commandServiceEndpoint: string };
	workloadPermissions?: Grant[];
};
type Output = { stdout?: string; stderr?: string; exitCode?: number };
type Desktop = { endpoint: string; username: string; password: string };

export class MacError extends Error {}
// The session gave the Mac up, or lost the right to it.
export class MacEnded extends MacError {}
// Asking again won't help: Namespace has no such Mac, or has none to give.
export class MacRefused extends MacError {}
// The Mac answered, but the file asked for isn't there or is too large.
export class MacFileError extends MacError {
	readonly status: 404 | 413;
	constructor(status: 404 | 413) {
		super("Choose a readable Mac file up to 4 MiB.");
		this.status = status;
	}
}

// What a command printed, once it has ended.
export type MacRun = { exitCode: number; stdout: string; stderr: string };

// A command runs on the Mac by itself, because Namespace drops a request that takes about two minutes. It leaves its
// output and exit code in a directory, so asking again after a lost answer is safe. The process leads a session of
// its own: END can stop all of it, and it outlives the request that started it. XCTest and Simulator need the
// logged-in user's Aqua session, which launchctl gives it.
const START = `rm -rf /tmp/tiny-run-*(N)
mkdir "$2" || exit 1
perl -MPOSIX -e 'setsid; exec @ARGV' /bin/zsh -c "$3" mac "$1" "$2" >"$2/out" 2>"$2/err" </dev/null &
echo $! >"$2/pid"`;
const COMMAND = `sudo -n launchctl asuser "$(id -u)" sudo -H -u "$(id -un)" /bin/zsh -lc 'cd ~/workspace && /bin/zsh -c "$1"' mac "$1"
echo $? >"$2/code" && mv "$2/code" "$2/exit"`;
// Answers when the command ends, or after $2 tenths of a second. The first line is "missing", "running" or the exit
// code, and the output follows that code.
const WAIT = `[[ -f "$1/pid" ]] || { echo missing; exit }
for ((i = 0; i < $2; i++)); do
	[[ -f "$1/exit" ]] && break
	kill -0 "$(<"$1/pid")" 2>/dev/null || break
	sleep 0.1
done
if kill -0 "$(<"$1/pid")" 2>/dev/null && [[ ! -f "$1/exit" ]]; then echo running; exit
elif [[ -f "$1/exit" ]]; then cat "$1/exit"
else echo 137; fi
tail -c 100000 "$1/out"
tail -c 100000 "$1/err" >&2`;
// Makes ~/workspace match the archive in $1. A file goes when it came from the last archive and is gone from this one.
// What the Mac made there stays, such as installed packages, which a development server may be reading.
export const UNPACK = `set -e
dir=$(mktemp -d)
trap 'rm -rf "$dir" "$1"' EXIT
tar -xzf "$1" -C "$dir"
mkdir -p ~/workspace
cd ~/workspace
stale=(--delete)
if [[ -f ~/.tiny-synced ]]; then
	stale=()
	while IFS= read -r -d '' file; do
		[[ -f "$dir/$file" ]] && continue
		rm -f -- "$file"
		rmdir -p -- "\${file:h}" 2>/dev/null || true
	done < ~/.tiny-synced
fi
(cd "$dir" && find . -type f -print0) > ~/.tiny-synced.new
mv ~/.tiny-synced.new ~/.tiny-synced
rsync -a --force $stale --checksum "$dir/" ./`;
// Exits with 44 when there is no such readable file, and 43 when it is over 4 MiB.
const FILE = `cd ~/workspace || exit 1
[[ -f "$1" && -r "$1" ]] || exit 44
[[ "$(stat -f %z -- "$1")" -le 4194304 ]] || exit 43
cat -- "$1"`;
const END = `sudo -n kill -KILL -- "-$(<"$1/pid")"`;

function bytes(value = "") {
	const raw = atob(value);
	const data = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
	return data;
}

export class Namespace {
	private readonly token: string;
	constructor(token: string) {
		this.token = token;
	}

	private async call<T>(method: string, data: object, endpoint = COMPUTE): Promise<T> {
		const service = method === "RunCommandSync" ? "CommandService" : "ComputeService";
		const response = await fetch(`${endpoint}${API}${service}/${method}`, {
			method: "POST", redirect: "manual", body: JSON.stringify(data),
			headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", "connect-protocol-version": "1" },
			signal: AbortSignal.timeout(method === "WaitInstanceSync" ? 120_000 : method === "RunCommandSync" ? 90_000 : 30_000),
		});
		if (!response.ok) {
			if (response.status === 404 && method === "DestroyInstance") return {} as T;
			if (response.status === 429) throw new MacRefused("Namespace has no Mac available. Stop another session’s Mac or try again later.");
			const Failure = [400, 401, 403, 404, 422].includes(response.status) ? MacRefused : MacError;
			throw new Failure(`Namespace ${method} failed (${response.status}).`);
		}
		return response.json<T>();
	}

	async create(tag: string, deadline: number) {
		const instance = await this.call<Instance>("CreateInstance", {
			shape: { os: "macos", machineArch: "arm64", virtualCpu: 6, memoryMegabytes: 14336, selectors: [{ name: "macos.version", value: "26.x" }] },
			documentedPurpose: "tiny-harness: Xcode and Simulator", experimental: { uniqueTag: `th-${tag}` },
			deadline: new Date(deadline).toISOString(),
			// An empty grant list would give the guest Namespace's default permissions.
			workloadPermissions: [{ resourceType: "instance", resourceId: `unused-${tag}`, actions: ["get"] }],
		});
		if (!instance.metadata.instanceId) throw new MacError("Missing Mac instance ID.");
		return instance.metadata.instanceId;
	}

	async ready(instanceId: string, tag: string): Promise<Mac> {
		const instance = await this.call<Instance>("DescribeInstance", { instanceId });
		const grants = instance.workloadPermissions;
		const grant = grants?.[0];
		if (instance.metadata.instanceId !== instanceId || grants?.length !== 1 || grant?.resourceType !== "instance"
			|| grant.resourceId !== `unused-${tag}` || grant.actions.length !== 1 || grant.actions[0] !== "get") {
			throw new MacError("Namespace didn’t restrict the Mac’s permissions.");
		}
		const deadline = Date.parse(instance.metadata.deadline);
		const url = new URL(instance.extendedMetadata.commandServiceEndpoint);
		if (url.protocol !== "https:" || !url.hostname.endsWith(".namespaceapis.com") || !Number.isFinite(deadline)) throw new MacError("Invalid Mac configuration.");
		await this.call("WaitInstanceSync", { instanceId });
		return { instanceId, endpoint: url.origin, deadline };
	}

	async extend(instanceId: string) {
		const result = await this.call<{ newDeadline: string }>("ExtendInstance", { instanceId, ensureMinimum: "3600s" });
		const deadline = Date.parse(result.newDeadline);
		if (!Number.isFinite(deadline)) throw new MacError("Invalid Mac deadline.");
		return deadline;
	}

	async destroy(instanceId: string) {
		await this.call("DestroyInstance", { instanceId });
	}

	desktop(instanceId: string) {
		return this.call<Desktop>("GetVNCConfig", { instanceId });
	}

	async socket(endpoint: string) {
		const target = new URL(endpoint.includes("://") ? endpoint : `wss://${endpoint}`);
		if (target.protocol !== "wss:" || !target.hostname.endsWith(".nscluster.cloud")) throw new MacError("Invalid desktop endpoint.");
		target.protocol = "https:";
		const upstream = await fetch(target, {
			redirect: "manual", headers: { Upgrade: "websocket", "x-nsc-ingress-auth": `Bearer ${this.token}` },
		});
		if (!upstream.webSocket) throw new MacError("Desktop unavailable.");
		return upstream.webSocket;
	}

	private async exec(mac: Mac, script: string, ...args: string[]) {
		const command = ["/bin/zsh", "-c", `export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/nsc/bin\n${script}`, "mac", ...args];
		return this.call<Output>("RunCommandSync", { instanceId: mac.instanceId, command: { command } }, mac.endpoint);
	}

	// Keep each argv below macOS's exec limit and never buffer an entire checkout in the Worker.
	async sync(mac: Mac, body: ReadableStream<Uint8Array>, check: () => void) {
		const archive = `/tmp/${crypto.randomUUID()}.tgz`;
		let total = 0, chunk = "";
		const flush = async () => {
			check();
			const result = await this.exec(mac, 'printf %s "$1" | base64 -D >> "$2"', btoa(chunk), archive);
			if (result.exitCode) throw new MacError("Couldn’t upload the workspace.");
			chunk = "";
		};
		for await (const bytes of body) {
			total += bytes.length;
			if (total > MAC_LIMIT) throw new MacError("The compressed workspace exceeds 32 MiB.");
			for (let i = 0; i < bytes.length; i += 8192) {
				chunk += String.fromCharCode(...bytes.subarray(i, i + 8192));
				if (chunk.length >= 144 * 1024) await flush();
			}
		}
		if (chunk) await flush();
		check();
		const result = await this.exec(mac, UNPACK, archive);
		if (result.exitCode) throw new MacError("Couldn’t unpack the workspace on the Mac.");
	}

	async start(mac: Mac, id: string, command: string) {
		const result = await this.exec(mac, START, command, `/tmp/tiny-run-${id}`, COMMAND);
		if (result.exitCode) throw new MacError("Couldn’t start the command on the Mac.");
	}

	async wait(mac: Mac, id: string, seconds: number): Promise<MacRun | "running" | "missing"> {
		const result = await this.exec(mac, WAIT, `/tmp/tiny-run-${id}`, String(seconds * 10));
		const decoder = new TextDecoder();
		const output = bytes(result.stdout), line = output.indexOf(10);
		const state = decoder.decode(output.subarray(0, Math.max(line, 0)));
		if (state === "running" || state === "missing") return state;
		if (!/^\d+$/.test(state)) throw new MacError("Couldn’t read the command’s result.");
		return { exitCode: Number(state), stdout: decoder.decode(output.subarray(line + 1)), stderr: decoder.decode(bytes(result.stderr)) };
	}

	async end(mac: Mac, id: string) {
		await this.exec(mac, END, `/tmp/tiny-run-${id}`);
	}

	async preview(mac: Mac, config: object) {
		const result = await this.exec(mac, START_PREVIEW, ...previewFiles(config));
		if (result.exitCode) throw new MacError("Couldn’t start the preview on the Mac.");
	}

	async previewLog(mac: Mac) {
		return new TextDecoder().decode(bytes((await this.exec(mac, "tail -c 1500 /tmp/tiny-preview/log")).stdout));
	}

	async file(mac: Mac, path: string) {
		const result = await this.exec(mac, FILE, path);
		if (result.exitCode === 44) throw new MacFileError(404);
		if (result.exitCode === 43) throw new MacFileError(413);
		if (result.exitCode) throw new MacError("Couldn’t read the file on the Mac.");
		return bytes(result.stdout);
	}
}

// A direct pass-through would leave the desktop connected after revocation.
// Keep both endpoints in the owning Session and discard queued frames on close.
export class Desktops {
	private readonly connections = new Set<() => void>();

	connect(upstream: WebSocket) {
		const [client, server] = Object.values(new WebSocketPair());
		server.accept();
		upstream.accept();
		const close = () => {
			if (!this.connections.delete(close)) return;
			try { server.close(); } catch {}
			try { upstream.close(); } catch {}
		};
		this.connections.add(close);
		for (const socket of [server, upstream]) {
			const peer = socket === server ? upstream : server;
			socket.binaryType = "arraybuffer";
			socket.addEventListener("message", ({ data }) => {
				if (!this.connections.has(close)) return;
				try { peer.send(data); } catch { close(); }
			});
			socket.addEventListener("close", close);
			socket.addEventListener("error", close);
		}
		return new Response(null, { status: 101, webSocket: client });
	}

	close() {
		for (const close of this.connections) close();
	}
}
