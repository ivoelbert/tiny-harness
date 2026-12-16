// Run the real Codex binary with an empty home. Only the Responses API is a stand-in.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classify, toStored } from "../src/events.ts";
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
