// One Codex turn against a loopback Responses server. Read the message on stdin and write the
// same JSON lines Session follows for Claude Code. No Codex login or OpenAI API key is needed.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { CodexTranscript } from "../src/codex.ts";
import { fixture } from "./codex-fixture.mjs";

const [endpoint, model, effort, threadId] = process.argv.slice(2);
const text = readFileSync(0, "utf8");
// The offline Cloudflare image has no external Responses server. Each turn starts its own fixture.
const local = endpoint === "fixture" ? await fixture(!!threadId) : null;
const port = local?.port ?? endpoint;
function emit(event) {
	console.log(JSON.stringify(event));
	if (event.event?.delta?.text) local?.firstDelta.resolve();
}

async function run() {
	if (!/^\d{1,5}$/.test(port) || !model || !effort || !text.trim()) throw new Error("Expected a local port, model, effort and message.");
	const server = spawn("codex", ["app-server", "--stdio",
		"-c", 'model_provider="tiny_harness"',
		"-c", 'model_providers.tiny_harness.name="tiny-harness"',
		"-c", `model_providers.tiny_harness.base_url="http://127.0.0.1:${port}/v1"`,
		"-c", 'model_providers.tiny_harness.wire_api="responses"',
		"-c", "model_providers.tiny_harness.requires_openai_auth=false",
		"-c", "model_providers.tiny_harness.supports_websockets=false",
		"-c", 'web_search="disabled"', "--disable", "multi_agent", "--disable", "plugins",
	], { stdio: ["pipe", "pipe", "inherit"] });
	await once(server, "spawn");
	const send = (message) => server.stdin.write(JSON.stringify(message) + "\n");
	process.once("SIGTERM", () => server.kill("SIGTERM"));
	const lines = createInterface({ input: server.stdout });
	const transcript = new CodexTranscript();
	let thread, turn;
	try {
		send({ id: 1, method: "initialize", params: { clientInfo: { name: "tiny_harness", title: "tiny-harness", version: "1" } } });
		for await (const line of lines) {
			const { id, method, result, error, params } = JSON.parse(line);
			if (method && id != null) throw new Error(`Codex requested an unsupported action: ${method}.`);
			if (error) throw new Error(error.message);
			if (id === 1) {
				send({ method: "initialized" });
				send({ id: 2, method: threadId ? "thread/resume" : "thread/start", params: {
					...(threadId && { threadId, excludeTurns: true }), model, cwd: process.cwd(),
					approvalPolicy: "never", sandbox: "workspace-write",
				} });
			} else if (id === 2) {
				thread = result.thread.id;
				emit({ type: "system", subtype: "init", session_id: thread, model: result.model });
				// The offline check runs in its own disposable VM, without internet or a nested sandbox.
				const sandboxPolicy = local ? { type: "externalSandbox", networkAccess: "restricted" } : undefined;
				send({ id: 3, method: "turn/start", params: { threadId: thread, effort, sandboxPolicy, input: [{ type: "text", text }] } });
			} else if (id === 3) {
				turn = result.turn.id;
			} else if (turn && params?.threadId === thread && (params.turnId ?? params.turn?.id) === turn) {
				const event = transcript.accept({ method, params });
				if (event) emit(event);
				if (method === "turn/completed") return;
			}
		}
		throw new Error("Codex exited before finishing the turn.");
	} catch (error) {
		server.kill();
		throw error;
	} finally {
		server.stdin.end();
	}
}

run().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
}).finally(() => local?.server.close());
