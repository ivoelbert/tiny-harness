import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { storage } from "../scripts/worker.ts";

const { Accounts } = await import("../src/accounts.ts");
const { Registry } = await import("../src/registry.ts");
const { notice, opening } = await import("../src/push.ts");
const { default: worker } = await import("../src/index.ts");

test("only an iPhone that is signed in, to someone who can open the session, is told what is new in it", async t => {
	const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const people = new Map(), jobs: Promise<unknown>[] = [];
	const env: any = {
		MCP_KEY: "ab".repeat(32), ALLOWED_EMAILS: "ana@example.org, max@example.org",
		APNS_KEY_ID: "KEY1234567", APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).replaceAll("\n", "\\n"),
		REGISTRY: { getByName: id => people.get(id) ?? assert.fail("made an account for " + id) },
		SESSION: { getByName: () => ({ news: person => ({ kind: "answer", text: person ? "Please look" : "**Done.** See `a.ts`" }), dropGuests() {} }) },
	};
	const accounts = new Accounts({ storage: storage() } as any, env);
	env.ACCOUNTS = { getByName: () => accounts };
	const join = async name => {
		const identity = { provider: "github", subject: name, email: `${name}@example.org`, name, avatar: null } as const;
		const { user } = accounts.signIn(identity) as { user: string };
		const store = storage(), registry: any = new Registry({ storage: store, waitUntil: job => jobs.push(job) } as any, env);
		people.set(user, registry);
		const phone = async token => {
			const secret = await registry.signedIn(identity, user);
			const add = value => worker.fetch(new Request("https://h.example/api/devices", { method: "PUT", body: JSON.stringify({ token: value }), headers: { authorization: `Bearer ${user}.${secret}` } }), env, {} as any);
			assert.equal((await add("../../evil")).status, 400);
			assert.equal((await add(token)).status, 200);
			return secret;
		};
		return { user, registry, store, phone };
	};
	const ana = await join("ana"), max = await join("max");
	const PHONE = "a".repeat(64), OLD = "b".repeat(64), THEIRS = "c".repeat(64);
	const secret = await ana.phone(PHONE);
	await ana.phone(OLD);
	const theirs = await max.phone(THEIRS);

	const sent: { device: string; body: any; headers: any }[] = [];
	let answer = (_device: string) => new Response(null);
	t.mock.method(globalThis, "fetch", async (url, { body, headers }) => {
		const device = String(url).replace("https://api.push.apple.com/3/device/", "");
		sent.push({ device, body: JSON.parse(body), headers });
		return answer(device);
	});
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const settle = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
	// Lets the wait pass, and answers which iPhones were told.
	const told = async (ms = 5000) => {
		await settle();
		t.mock.timers.tick(ms);
		for (const { registry } of [ana, max]) await registry.alarm();
		await settle();
		return sent.splice(0);
	};
	const devices = (list: typeof sent) => list.map(({ device }) => device).sort();

	const project = ana.registry.saveProject(null, { name: "Glide", repo: "", branch: "main", archived: false, accountCheckout: false });
	await ana.registry.addMember(ana.user, project.id, { id: max.user, name: "max", email: "max@example.org", role: "developer" });
	await max.registry.joinProject(await ana.registry.readShared(ana.user, project.id, max.user));
	const { session: { id } } = ana.registry.create({ projectId: project.id });
	ana.registry.rename(id, "Fix the build");
	const end = (asked: string[]) => ana.registry.setRunning(id, false, { ok: true, stopped: false, asked, at: Date.now() });

	// An iPhone without the app any more is forgotten.
	answer = device => device === OLD ? Response.json({ reason: "Unregistered" }, { status: 410 }) : new Response(null);
	await end([""]);
	const first = await told();
	assert.deepEqual(devices(first), [PHONE, OLD]);
	assert.deepEqual(first[0].body.aps.alert, { title: "Fix the build", body: "Done. See a.ts" });
	assert.equal(first[0].body.session, id);
	const [head, claims, signature] = first[0].headers.authorization.replace("bearer ", "").split(".");
	assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));

	// Seen as it ended.
	await end([""]);
	ana.registry.mark(id, { unread: false });
	assert.deepEqual(await told(), []);

	// Apple was away, and gets it once.
	answer = () => new Response(null, { status: 503 });
	t.mock.timers.tick(10);
	await end([""]);
	assert.deepEqual(devices(await told()), [PHONE]);
	answer = () => new Response(null);
	assert.deepEqual(devices(await told(20_000)), [PHONE]);
	assert.deepEqual(await told(600_000), []);

	// Nobody hears of a private session. Sharing it tells who was named, and not someone who has yet to join.
	await ana.registry.mention(ana.user, id, [{ id: max.user, name: "max" }, { id: crypto.randomUUID(), name: "new@example.org" }], "ana");
	assert.deepEqual(await told(), []);
	await ana.registry.share(ana.user, id, true);
	const [named, ...more] = await told();
	assert.deepEqual([named.device, named.body.aps.alert, more], [THEIRS, { title: "Fix the build", subtitle: "ana mentioned you", body: "Please look" }, []]);

	// What they asked for is theirs to hear of, until the session is private again.
	max.registry.mark(id, { unread: false });
	t.mock.timers.tick(10);
	await end([max.user]);
	assert.deepEqual(devices(await told()), [THEIRS]);
	t.mock.timers.tick(10);
	await end([max.user]);
	await ana.registry.share(ana.user, id, false);
	assert.deepEqual(await told(), []);

	// Signing out and losing access both end it, also for what was on its way.
	await end([""]);
	await ana.registry.signOut(secret);
	assert.deepEqual(await told(), []);
	await ana.registry.share(ana.user, id, true);
	await told();
	await end([max.user]);
	accounts.ctx.storage.kv.put("invitations", ["ana@example.org"]);
	assert.deepEqual(await told(), []);
	assert.equal(await max.registry.authenticate(theirs), false);
	assert.deepEqual(max.store.sql.exec("SELECT * FROM devices").toArray(), []);
});

test("a notification says the news as the Mac does", () => {
	assert.equal(opening("# Result\n\nIt **works**, see [the PR](https://x.example).\n\n- one\n- two\n\n```\ncode\n```\n![shot](a.png)"), "It works, see the PR.\n• one\n• two");
	assert.equal([...opening("😀".repeat(500))].length, 401);
	assert.deepEqual(notice("s", "", { kind: "failed", text: null }), { session: "s", title: "New session", subtitle: "Failed", body: "Open the session to see what happened." });
	assert.equal(notice("s", "Fix", { kind: "answer", text: "# Only a heading" }).body, "The agent finished.");
});
