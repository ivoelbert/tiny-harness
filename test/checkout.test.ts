import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { catalogEntry } from "../src/catalog.ts";

// Node doesn't have Cloudflare's entrypoint base class. Supply only its two constructor arguments.
const hooks = registerHooks({
	resolve(name, context, next) {
		if (name !== "cloudflare:workers") return next(name, context);
		return { shortCircuit: true, url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }" };
	},
});
const { CHECKOUT, PREBUILD, PREPARE, GitEgress, GIT_HOST, repositories } = await import("../src/checkout.ts");
hooks.deregister();

const repo = "owner/example";
const base = `http://${GIT_HOST}/${repo}.git`;
const refs = `${base}/info/refs?service=git-upload-pack`;
const connected = { url: catalogEntry("github")!.url, signedIn: true, tools: null, headers: { "x-key": "not for git" } };
const token = "fixture-token";

function gateway(github = true, server = connected) {
	const calls: string[] = [];
	const registry = {
		mcpOpen(name: string) { calls.push(`open:${name}`); return server; },
		oauthToken(name: string) { calls.push(`token:${name}`); return token; },
	};
	const env = { REGISTRY: { getByName(user: string) { calls.push(user); return registry; } } };
	return { calls, env, worker: new GitEgress({ props: { user: "alice", repo, github } }, env) };
}

test("repository picker returns only names, visibility and actual default branches; public search is anonymous", async (t) => {
	const { env, calls } = gateway();
	const upstream = t.mock.method(globalThis, "fetch", (url: URL) => {
		const rows = [{ full_name: repo, private: false, default_branch: "develop", description: "omitted" }];
		return Response.json(url.pathname === "/user/repos" ? rows : { items: rows }, { headers: { link: '<next>; rel="next"' } });
	});
	const expected = { repos: [{ repo, private: false, branch: "develop" }], more: true };
	assert.deepEqual(await repositories(env, "alice", 2, ""), expected);
	assert.deepEqual(await repositories(env, "alice", 1, "example"), expected);
	assert.deepEqual(calls, ["alice", "open:github", "token:github"]);
	const [mine, search] = upstream.mock.calls.map((c) => c.arguments);
	assert.equal(mine[0].searchParams.get("page"), "2");
	assert.equal(mine[1].headers.get("authorization"), `Bearer ${token}`);
	assert.equal(search[1].headers.has("authorization"), false);
	assert.equal(search[0].searchParams.get("q"), "example in:name is:public");
});

test("only upload-pack for the chosen repository can reach GitHub or the account", async (t) => {
	const { worker, calls } = gateway();
	const upstream = t.mock.method(globalThis, "fetch", () => new Response());
	for (const request of [
		new Request(refs.replace(GIT_HOST, "other.example")), new Request(refs.replace(repo, "owner/other")),
		new Request(refs + "&extra=1"), new Request(refs.replace("upload", "receive")), new Request(refs, { method: "POST" }),
		new Request(`${base}/git-receive-pack`, { method: "POST" }), new Request(`${base}/git-upload-pack`),
		new Request(`${base}/git-upload-pack`, { method: "POST", body: "not git" }),
	]) assert.equal((await worker.fetch(request)).status, 403, request.url);
	assert.deepEqual(calls, []);
	assert.equal(upstream.mock.callCount(), 0);
});

test("only the enabled, connected built-in adds OAuth; neither side's extra headers pass through", async (t) => {
	const upstream = t.mock.method(globalThis, "fetch", () => new Response("refs", { headers: { "content-type": "application/x-git-upload-pack-advertisement", "x-secret": token } }));
	const enabled = gateway();
	const disabled = gateway(false);
	for (const connection of [enabled, disabled, gateway(true, { ...connected, signedIn: false }), gateway(true, { ...connected, url: "https://other.example" })]) {
		const response = await connection.worker.fetch(new Request(refs, { headers: { authorization: "other", cookie: "other", "git-protocol": "other" } }));
		assert.equal(await response.text(), "refs");
		assert.equal(response.headers.has("x-secret"), false);
		const [url, init] = upstream.mock.calls.at(-1)!.arguments;
		assert.equal(url, `https://github.com/${repo}.git/info/refs?service=git-upload-pack`);
		assert.equal(init.redirect, "manual");
		assert.equal(init.headers.get("authorization"), connection === enabled ? `Basic ${btoa(`x-access-token:${token}`)}` : null);
		for (const header of ["cookie", "git-protocol", "x-key"]) assert.equal(init.headers.has(header), false);
	}
	assert.deepEqual(enabled.calls, ["alice", "open:github", "token:github"]);
	assert.deepEqual(disabled.calls, []);
});

test("redirects, errors and non-Git replies cannot return credentials to Git", async (t) => {
	const { worker } = gateway();
	for (const status of [302, 401, 200]) {
		const upstream = t.mock.method(globalThis, "fetch", () => new Response(token, { status, headers: { location: `https://other.example/${token}` } }));
		const response = await worker.fetch(new Request(refs));
		assert.ok(response.status >= 400);
		assert.equal(await response.text(), "");
		assert.equal(response.headers.has("location"), false);
		upstream.mock.restore();
	}
});

test("real Git clones the requested branch through the gateway, atomically and only once", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "checkout-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = join(root, "workspace");
	const source = join(root, `${repo}.git`);
	mkdirSync(workspace);
	const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
	const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	git(root, "init", "-q", "-b", "main", source);
	writeFileSync(join(source, ".example"), "original");
	git(source, "add", ".example");
	git(source, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial");
	git(source, "branch", "topic/work");
	git(source, "tag", "release");

	// A local HTTP proxy stands in for interceptOutboundHttp, git http-backend for GitHub.
	const { worker } = gateway();
	let packRequests = 0;
	const proxy = createServer(async (req, res) => {
		const body = req.method === "POST" ? await new Response(req).arrayBuffer() : undefined;
		if (body && Buffer.from(body).includes("want ")) packRequests++;
		const reply = await worker.fetch(new Request(req.url!, { method: req.method, headers: req.headers, body }));
		res.writeHead(reply.status, Object.fromEntries(reply.headers));
		res.end(Buffer.from(await reply.arrayBuffer()));
	});
	proxy.listen(0, "127.0.0.1");
	await once(proxy, "listening");
	t.after(() => proxy.close());
	const upstream = t.mock.method(globalThis, "fetch", async (target, { method, headers, body }) => {
		const url = new URL(target);
		if (url.origin !== "https://github.com" || headers.get("authorization") !== `Basic ${btoa(`x-access-token:${token}`)}`) return new Response(null, { status: 401 });
		const result = execFileSync("git", ["http-backend"], {
			input: Buffer.from(await new Response(body).arrayBuffer()),
			env: {
				...env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", REQUEST_METHOD: method, PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
				CONTENT_TYPE: headers.get("content-type") ?? "", HTTP_GIT_PROTOCOL: headers.get("git-protocol") ?? "", HTTP_CONTENT_ENCODING: headers.get("content-encoding") ?? "",
			},
		});
		const split = result.indexOf("\r\n\r\n");
		const type = /Content-Type: (.+)/i.exec(result.toString("ascii", 0, split))![1];
		return new Response(result.subarray(split + 4), { headers: { "content-type": type } });
	});
	const run = (cwd: string, script: string, ...args: string[]) => promisify(execFile)("bash", ["-c", script, "harness", ...args], {
		cwd, env: { ...env, http_proxy: `http://127.0.0.1:${proxy.address().port}` }, timeout: 10000,
	});
	const prepare = (cwd: string, mode: "session" | "builder", input: string) => execFileSync("bash", ["-c", PREPARE, "harness", mode], {
		cwd, env, input, encoding: "utf8", stdio: "pipe", timeout: 10000,
	});
	const checkout = (branch: string) => run(workspace, CHECKOUT, repo, branch);
	for (const branch of ["missing", "release"]) {
		await assert.rejects(checkout(branch));
		assert.deepEqual(readdirSync(workspace), []);
		assert.ok(!readdirSync(root).some((file) => file.startsWith(".checkout.")));
	}
	writeFileSync(join(workspace, ".example"), "existing");
	await assert.rejects(checkout("topic/work"));
	assert.deepEqual(readdirSync(workspace), [".example"]);
	assert.equal(readFileSync(join(workspace, ".example"), "utf8"), "existing");
	rmSync(join(workspace, ".example"));
	await checkout("topic/work");
	assert.equal(git(workspace, "branch", "--show-current"), "topic/work");
	assert.equal(git(workspace, "remote", "get-url", "origin"), `https://github.com/${repo}.git`);
	assert.equal(readFileSync(join(workspace, ".example"), "utf8"), "original");
	const requests = upstream.mock.callCount();
	assert.ok(requests > 0);
	writeFileSync(join(workspace, ".example"), "edited");
	await checkout("topic/work");
	await assert.rejects(checkout("main"));
	assert.equal(upstream.mock.callCount(), requests);
	assert.equal(readFileSync(join(workspace, ".example"), "utf8"), "edited");

	await t.test("setup runs in the workspace after a cold checkout or without a repository", () => {
		prepare(workspace, "session", "git branch --show-current > branch");
		assert.equal(readFileSync(join(workspace, "branch"), "utf8"), "topic/work\n");
		const empty = join(root, "empty", "workspace");
		mkdirSync(empty, { recursive: true });
		prepare(empty, "session", "pwd > path");
		assert.equal(readFileSync(join(empty, "path"), "utf8"), empty + "\n");
		assert.throws(() => prepare(empty, "session", "false | true\ntouch after"), { status: 1 });
		assert.ok(!existsSync(join(empty, "after")));
	});

	await t.test("a prepared branch is reused only at its exact revision, after a fresh fetch", async () => {
		const branch = "setup/topic";
		git(source, "checkout", "-qb", branch);
		writeFileSync(join(source, ".gitignore"), "deps/\n");
		git(source, "add", ".gitignore");
		git(source, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "topic");
		const revision = git(source, "rev-parse", "HEAD");
		git(source, "checkout", "-q", "main");
		const builder = join(root, "prepared");
		const cwd = join(builder, "workspace");
		mkdirSync(cwd, { recursive: true });
		await run(cwd, PREBUILD, repo, branch);
		const setup = `test ! -e deps
mkdir deps
pwd > deps/path
git rev-parse HEAD > deps/revision
git branch --show-current > deps/branch
printf '#!/bin/sh\\nexit 9\\n' > .git/hooks/post-checkout
chmod +x .git/hooks/post-checkout
touch generated`;
		prepare(cwd, "builder", setup);
		assert.deepEqual(readdirSync(cwd), []);
		assert.equal(readFileSync(join(builder, ".prepared"), "utf8"), revision + "\n");
		const restore = async (name: string, target: string) => {
			cpSync(builder, join(root, name), { recursive: true });
			const session = join(root, name, "workspace");
			const before = upstream.mock.callCount();
			const { stdout } = await run(session, CHECKOUT, repo, target);
			assert.equal(stdout.includes("prepared revision changed"), revision !== git(source, "rev-parse", target));
			assert.ok(upstream.mock.callCount() > before);
			prepare(session, "session", setup);
			assert.ok(!existsSync(join(root, name, ".prepared")));
			assert.equal(git(session, "branch", "--show-current"), target);
			assert.equal(readFileSync(join(session, "deps/revision"), "utf8"), git(source, "rev-parse", target) + "\n");
			return session;
		};
		const same = await restore("same", branch);
		assert.equal(readFileSync(join(same, "deps/path"), "utf8"), cwd + "\n");
		assert.equal(readFileSync(join(same, "deps/branch"), "utf8"), "");
		const other = await restore("other", "main");
		assert.equal(readFileSync(join(other, "deps/path"), "utf8"), other + "\n");

		git(source, "checkout", "-q", branch);
		writeFileSync(join(source, "generated"), "now tracked");
		git(source, "add", "generated");
		git(source, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "update topic");
		git(source, "checkout", "-q", "main");
		const changed = await restore("changed", branch);
		assert.equal(readFileSync(join(changed, "generated"), "utf8"), "now tracked");
		assert.equal(readFileSync(join(changed, "deps/branch"), "utf8"), branch + "\n");
	});

	await t.test("failed or dirty setup cannot publish a snapshot or leak script output", async () => {
		const cwd = join(root, "failed", "workspace");
		mkdirSync(cwd, { recursive: true });
		await run(cwd, PREBUILD, repo, "main");
		const noisy = "echo private >&2\n".repeat(20) + "echo sensitive\nexit 37";
		assert.throws(() => prepare(cwd, "builder", noisy), {
			status: 37, stdout: "", stderr: "Last setup lines: 18,19,20,21,22.\n",
		});
		assert.deepEqual(readdirSync(cwd), []);
		assert.ok(!existsSync(join(cwd, "../.prepared")));
		assert.throws(() => prepare(cwd, "builder", "echo edited > .example\ngit add .example"), { status: 1, stderr: /tracked files/ });
		assert.deepEqual(readdirSync(cwd), []);
		assert.ok(!existsSync(join(cwd, "../.prepared")));
	});

	await t.test("a clean project snapshot serves independent sessions, fetching only changes with current access", async () => {
		const builder = join(root, "builder");
		mkdirSync(join(builder, "workspace"), { recursive: true });
		await run(join(builder, "workspace"), PREBUILD, repo);
		const restore = (name: string) => {
			cpSync(builder, join(root, name), { recursive: true });
			return join(root, name, "workspace");
		};
		const first = restore("first");
		const before = upstream.mock.callCount();
		const packs = packRequests;
		assert.ok(packs > 0);
		await run(first, CHECKOUT, repo, "main");
		assert.ok(upstream.mock.callCount() > before);
		assert.equal(packRequests, packs);
		writeFileSync(join(first, ".example"), "private edit");

		git(source, "branch", "-D", "topic/work");
		writeFileSync(join(source, ".example"), "updated");
		git(source, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qam", "update");
		git(source, "branch", "new/work");
		for (const branch of ["main", "new/work"]) {
			const next = restore(branch.replace("/", "-"));
			await run(next, CHECKOUT, repo, branch);
			assert.equal(git(next, "branch", "--format=%(refname:short)"), branch);
			assert.equal(git(next, "rev-parse", "HEAD"), git(source, "rev-parse", "HEAD"));
			assert.equal(git(next, "rev-parse", "--abbrev-ref", "@{upstream}"), `origin/${branch}`);
			assert.equal(git(next, "rev-list", "--count", "HEAD"), "2");
			assert.equal(git(next, "remote", "get-url", "origin"), `https://github.com/${repo}.git`);
			assert.equal(readFileSync(join(next, ".example"), "utf8"), "updated");
		}
		assert.equal(readFileSync(join(first, ".example"), "utf8"), "private edit");
		const denied = restore("denied");
		await assert.rejects(run(denied, CHECKOUT, repo, "topic/work"));
		await assert.rejects(run(denied, CHECKOUT, repo, "release"));
		await assert.rejects(run(denied, CHECKOUT, "other/repo", "main"));
		upstream.mock.mockImplementation(() => new Response(null, { status: 403 }));
		await assert.rejects(run(denied, CHECKOUT, repo, "main"));
		assert.deepEqual(readdirSync(denied), []);
	});
});
