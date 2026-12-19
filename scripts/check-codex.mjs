// Run the real Codex binary with an empty home. Only the Responses API is a stand-in.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classify, toStored, turnOutput } from "../src/events.ts";
import { CODEX_SERVER, CODEX_TURN } from "../src/privateCodex.ts";
import { PRIVATE_FORK } from "../src/privateFork.ts";
import { CODEX_PROMPT, THREADS_PROMPT } from "../src/prompt.ts";
import { TITLE_PROMPT } from "../src/title.ts";
import { command, fixture } from "./codex-fixture.mjs";

const runner = fileURLToPath(new URL("./codex-turn.mjs", import.meta.url));
const model = "gpt-5.4";

test("Codex edits a file, streams a reply and resumes it in a new process", { timeout: 30000 }, async (t) => {
	const home = mkdtempSync(join(tmpdir(), "tiny-codex-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const cwd = join(home, "workspace");
	mkdirSync(cwd);
	const { requests, firstDelta, server, port } = await fixture();
	t.after(() => server.close());
	const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: home };
	function turn(text, ...resume) {
		return new Promise((resolve, reject) => {
			const events = [];
			const proc = execFile(process.execPath, [runner, port, model, "high", ...resume], { cwd, env, timeout: 10000 }, (error) => {
				if (error) reject(error);
				else resolve(events);
			});
			createInterface({ input: proc.stdout }).on("line", (line) => {
				const event = JSON.parse(line);
				events.push(event);
				if (event.event?.delta?.text === "First ") firstDelta.resolve();
			});
			proc.stdin.end(text);
		});
	}
	const first = await turn("First question");
	assert.equal(requests.length, 2);
	assert.equal(readFileSync(join(cwd, "note.txt"), "utf8"), "from the shell");
	assert.match(requests[1].input.at(-1).output, /from the shell/);
	const live = first.filter((event) => classify(event) === "live");
	assert.equal(live.map(({ event }) => event.delta?.text).join(""), "First reply 🐝");
	const stored = first.filter((event) => classify(event) === "store").map((event) => JSON.parse(toStored(event)));
	assert.deepEqual(stored.map((event) => event.type), ["system", "assistant", "user", "assistant", "result"]);
	const [init, call, output, answer, result] = stored;
	assert.ok(init.session_id);
	assert.ok(call.message.content[0].input.command.includes(command));
	assert.deepEqual(output.message.content[0], { type: "tool_result", tool_use_id: call.message.content[0].id, content: "from the shell", is_error: false });
	assert.equal(answer.message.content[0].text, "First reply 🐝");
	assert.equal(result.result, "First reply 🐝");

	const second = await turn("Follow-up", init.session_id);
	assert.equal(second[0].session_id, init.session_id);
	assert.equal(second.at(-1).result, "Second reply");
	assert.equal(requests.length, 3);
	const history = requests[2].input.filter((item) => item.role === "assistant" || item.role === "user");
	assert.deepEqual(history.slice(-3).map((item) => item.content[0].text), ["First question", "First reply 🐝", "Follow-up"]);
	for (const request of requests) {
		assert.equal(request.model, model);
		assert.equal(request.reasoning.effort, "high");
		assert.equal(request.store, false);
		assert.equal(request.stream, true);
	}
	await assert.rejects(turn("Rejected", init.session_id), /Fixture rejected request/);
	await assert.rejects(turn("Missing thread", "00000000-0000-0000-0000-000000000000"));
	assert.equal(requests.length, 4, "a missing thread must not silently start a fresh conversation");
});

test("personal Codex keeps parallel workspaces separate and resumes from its private home", { timeout: 30000 }, async t => {
	const home = mkdtempSync(join(tmpdir(), "tiny-private-"));
	const calls = [];
	const bindings = new Set();
	const both = Promise.withResolvers();
	const { requests, server, port } = await fixture(false, async (req, res) => {
		if (req.method !== "POST") return res.writeHead(405).end();
		const { method, id, params } = await json(req);
		if (id === undefined) return res.writeHead(202).end();
		const reply = result => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
		if (method === "initialize") {
			bindings.add(req.url);
			return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "tiny", version: "1" } });
		}
		if (method === "tools/list") return reply({ tools: [{ name: "bash", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }] });
		if (method === "tools/call") {
			calls.push([req.url, params.name, params.arguments.command]);
			// Neither turn can finish until both workspaces have a pending command.
			if (calls.length === 2) both.resolve();
			await both.promise;
		}
		return reply({ content: [{ type: "text", text: "from the shell" }] });
	});
	t.after(() => server.close());
	const url = `http://127.0.0.1:${port}`;
	writeFileSync(join(home, "config.toml"), `model_provider="test"
[model_providers.test]
name="test"
base_url="${url}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
`);
	const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: home };
	const daemon = spawn("codex", [...CODEX_SERVER, "--listen", "ws://127.0.0.1:0"], { cwd: home, env });
	const exited = once(daemon, "exit");
	t.after(async () => {
		daemon.kill();
		await exited;
		rmSync(home, { recursive: true, force: true });
	});
	let endpoint;
	for await (const line of createInterface({ input: daemon.stderr })) {
		endpoint = line.match(/listening on: (ws:\/\/127\.0\.0\.1:\d+)/)?.[1];
		if (endpoint) break;
	}
	assert.ok(endpoint);
	const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAAQABABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AIAf/9k=";
	const turn = (text, ...resume) => new Promise((resolve, reject) => {
		const workspace = resume.length ? "/mcp/resumed" : text === "Sibling question" ? "/mcp/sibling" : "/mcp";
		const proc = execFile(process.execPath, ["--input-type=module", "-e", CODEX_TURN, endpoint, "gpt-6.3-astra", "high", url + workspace, ...resume], { cwd: home, env, timeout: 10000 }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout.trim().split("\n").map(line => JSON.parse(turnOutput(line, "codex").json)));
		});
		// Existing sessions started before the thread instructions were added.
		const prompt = text === "First question" ? "Use the remote workspace." : CODEX_PROMPT;
		const images = text === "Sibling question" ? [jpeg] : undefined;
		proc.stdin.end(JSON.stringify({ prompt, text, images, update: resume.length ? THREADS_PROMPT : undefined }));
	});
	const history = (...args) => new Promise((resolve, reject) => {
		const proc = execFile(process.execPath, ["--input-type=module", "-", "codex", ...args], { cwd: home, env, timeout: 10000 }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout.trim());
		});
		proc.stdin.end(PRIVATE_FORK);
	});
	const [first, sibling] = await Promise.all([turn("First question"), turn("Sibling question")]);
	const withImage = requests.filter(request => request.input.some(item => item.role === "user" && item.content.some(part => part.type === "input_image" && part.image_url === `data:image/jpeg;base64,${jpeg}`)));
	assert.equal(withImage.length, 2);
	assert.ok(withImage.every(request => JSON.stringify(request.input).includes("Sibling question")));
	assert.deepEqual(calls.sort(), [["/mcp", "bash", command], ["/mcp/sibling", "bash", "pwd"]]);
	assert.notEqual(first[0].session_id, sibling[0].session_id);
	assert.equal(sibling.at(-1).result, "Sibling reply");
	assert.equal(existsSync(join(home, "note.txt")), false);
	assert.deepEqual(first.filter(event => classify(event) === "store").map(event => event.type), ["system", "assistant", "result"]);
	assert.equal(first.map(event => event.event?.delta?.text).join(""), "First reply 🐝");
	assert.equal(first.at(-1).result, "First reply 🐝");
	assert.ok(first[0].session_id);
	assert.ok(await history(sibling[0].session_id));
	const point = await history(first[0].session_id);
	const second = await turn("Follow-up", first[0].session_id);
	assert.ok(bindings.has("/mcp/resumed"));
	assert.match(JSON.stringify(requests.at(-1).input), /threads\.internal/);
	assert.equal(second[0].session_id, first[0].session_id);
	assert.equal(second.at(-1).result, "Second reply");
	const fork = await history(first[0].session_id, point);
	assert.notEqual(fork, first[0].session_id);
	assert.equal(await history(fork), point);
	const tip = await history(first[0].session_id);
	assert.notEqual(tip, point);
	const branch = await turn("Different follow-up", fork);
	assert.equal(branch[0].session_id, fork);
	const messages = requests.at(-1).input.filter(item => item.role === "assistant" || item.role === "user");
	assert.deepEqual(messages.slice(-3).map(item => item.content[0].text), ["First question", "First reply 🐝", "Different follow-up"]);
	assert.equal(await history(first[0].session_id), tip);
	await assert.rejects(turn("Missing thread", "00000000-0000-0000-0000-000000000000"));
	assert.equal(requests.length, 6);

	const name = await new Promise((resolve, reject) => {
		const proc = execFile(process.execPath, ["--input-type=module", "-e", CODEX_TURN, endpoint, "gpt-6.3-astra", "low"], { cwd: home, env, timeout: 10000 }, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout.trim());
		});
		proc.stdin.end(JSON.stringify({ title: true, prompt: TITLE_PROMPT, text: "Name this session" }));
	});
	assert.equal(name, "Check the shell");
	assert.doesNotMatch(JSON.stringify(requests.at(-1)), /mcp__tiny|Sibling question|First question/);
	assert.equal(await history(first[0].session_id), tip);
});
