// Run inside the existing private home, including homes restored from older images. Only the
// native reply ID (on save) or the new conversation ID (on fork) leaves the machine.
export const PRIVATE_FORK = String.raw`
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [, , provider, source, point] = process.argv;
const codex = provider === "codex";
const cli = codex ? spawn("codex", ["app-server", "--stdio"]) : spawn("agy", ["acp"]);
cli.stderr.resume();
const lines = createInterface({ input: cli.stdout })[Symbol.asyncIterator]();
let next = 0;
async function call(method, params, update) {
	const id = ++next;
	cli.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
	while (true) {
		const { value, done } = await lines.next();
		if (done) throw new Error("Missing response");
		const event = JSON.parse(value);
		if (event.method === "session/update") update?.(event.params);
		if (event.method && event.id != null) throw new Error("Unexpected request");
		if (event.id !== id) continue;
		if (event.error) throw new Error("Conversation unavailable");
		return event.result;
	}
}

async function codexPoint() {
	await call("initialize", { clientInfo: { name: "tiny_harness", version: "1" } });
	cli.stdin.write('{"method":"initialized"}\n');
	if (point) {
		const { thread } = await call("thread/fork", { threadId: source, lastTurnId: point, excludeTurns: true, sandbox: "read-only", approvalPolicy: "never" });
		return thread.id;
	}
	const { data } = await call("thread/turns/list", { threadId: source, limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
	if (data[0]?.status === "completed") return data[0].id;
}

async function geminiPoint() {
	await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
	const params = { sessionId: source, cwd: process.cwd(), mcpServers: [] };
	if (point) {
		const fork = { version: 1, messageId: point };
		const { sessionId } = await call("session/fork", { ...params, _meta: { jetbrains: { air: { fork } } } });
		return sessionId;
	}
	let last;
	await call("session/load", params, ({ sessionId, update }) => {
		if (sessionId !== source) return;
		if (update.sessionUpdate === "user_message_chunk") last = undefined;
		if (update.sessionUpdate === "agent_message_chunk") last = update.messageId;
	});
	return last;
}

try {
	const id = await (codex ? codexPoint() : geminiPoint());
	if (typeof id !== "string" || !id || id === source) process.exitCode = 1;
	else console.log(id);
} finally {
	cli.stdin.end();
}
`;
