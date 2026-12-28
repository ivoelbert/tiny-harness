import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("the web demo serves the saved sessions to each person, and its agent answers", { timeout: 30_000 }, async t => {
	const demo = spawn(process.execPath, ["scripts/demo.ts"], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
	t.after(() => demo.kill());
	const people: Record<string, string> = {};
	for await (const line of createInterface({ input: demo.stdout })) {
		const [, address, name] = line.match(/^(http:\S+)  (\w+)/) ?? [];
		if (name) people[name] = address;
		if (Object.keys(people).length === 4) break;
	}
	const get = async (who: string, path: string) => (await fetch(people[who] + path)).json();
	assert.match(await (await fetch(people.Nobody)).text(), /<!doctype html>/i);
	assert.equal((await fetch(people.Nobody + "/api/me")).status, 401);
	assert.ok((await get("Ada", "/api/sessions?runs=1")).length > 10);
	assert.equal((await get("Ada", "/api/mcp")).find((server: { name: string }) => server.name === "github").oauth.signedIn, true);
	assert.deepEqual((await get("Max", "/api/sessions?shared=1")).map((row: { id: string }) => row.id), ["s-changelog"]);
	assert.equal((await get("Jin", "/api/me")).invitations.length, 1);

	const sent = await fetch(people.Ada + "/api/sessions/s-hello/messages", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hello", model: "opus", effort: "high" }),
	});
	assert.equal((await sent.json()).accepted, true);
	const stream = await fetch(people.Ada + "/api/sessions/s-hello/stream");
	let log = "";
	for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
		log += chunk;
		if (/"harness.turn_end","turn":2/.test(log)) break;
	}
	assert.match(log, /You wrote: hello/);
});
