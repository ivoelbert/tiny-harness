import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changes } from "../.github/changes.mjs";

function selected(...paths: string[]) {
	return Object.entries(changes(paths)).filter(([, enabled]) => enabled).map(([name]) => name);
}

test("a PR only publishes the platforms that build its files", () => {
	for (const file of ["public/style.css", "src/index.ts", "Dockerfile.codex-home", "scripts/codex-turn.mjs", "wrangler.jsonc"]) {
		assert.deepEqual(selected(file), ["web", "checkWeb"]);
	}
	for (const file of ["Window/Sidebar.swift", "TinyHarnessApp.swift", "Updater.swift"]) {
		assert.deepEqual(selected(`macos/TinyHarness/${file}`), ["mac", "checkMac"]);
	}
	assert.deepEqual(selected("macos/SessionLinks.plist"), ["mac", "phone", "checkCore", "checkMac", "checkPhone"]);
	assert.deepEqual(selected("macos/Mac.entitlements"), ["mac", "checkMac"]);
	assert.deepEqual(selected("macos/Phone.entitlements"), ["phone", "checkPhone"]);
	assert.deepEqual(selected("macos/Phone/Home.swift"), ["phone", "checkPhone"]);
	assert.deepEqual(selected("macos/TinyHarness/Session/Transcript.swift"), ["mac", "phone", "checkMac", "checkPhone"]);
	assert.deepEqual(selected("macos/Core/API.swift"), ["mac", "phone", "checkCore", "checkMac", "checkPhone"]);
	assert.deepEqual(selected("macos/Phone/Home.swift", "public/app.js"), ["web", "phone", "checkWeb", "checkPhone"]);
});

test("tests, fixtures and release automation exercise checks without deploying", () => {
	assert.deepEqual(selected("README.md", "macos/AGENTS.md"), []);
	assert.deepEqual(selected("test/oauth.test.ts"), ["checkWeb"]);
	assert.deepEqual(selected("macos/CoreTests/AppTests.swift"), ["checkCore"]);
	assert.deepEqual(selected("macos/Fixtures/providers.json"), ["checkWeb", "checkCore"]);
	assert.deepEqual(selected(".github/workflows/ci.yml"), ["verifyCloudflare", "verifyApple", "checkWeb", "checkCore", "checkMac", "checkPhone"]);
	assert.deepEqual(selected(".github/workflows/deploy.yml"), ["verifyCloudflare", "checkWeb"]);
	assert.deepEqual(selected(".github/workflows/mac.yml"), ["checkWeb", "checkMac"]);
	// These sign the app, so a change to one is a change to the release.
	for (const file of [".github/mac-signing.mjs", ".github/sign-mac.sh", ".github/notarize-mac.sh"]) {
		assert.deepEqual(selected(file), ["mac", "checkWeb", "checkMac"]);
	}
	for (const file of [".github/workflows/phone.yml", ".github/testflight.mjs", ".github/appstore.mjs"]) {
		assert.deepEqual(selected(file), ["verifyApple", "checkWeb", "checkPhone"]);
	}
	// A real release already exercises its own credentials.
	assert.deepEqual(selected("public/app.js", ".github/workflows/deploy.yml"), ["web", "checkWeb"]);
	assert.deepEqual(selected("macos/Phone/Home.swift", ".github/testflight.mjs"), ["phone", "checkWeb", "checkPhone"]);
});

// Use an isolated process so the release script never sees real credentials or reaches Apple.
test("the TestFlight access check signs a single read and reports rejected credentials", () => {
	const script = `
		import assert from "node:assert/strict";
		import { generateKeyPairSync, verify } from "node:crypto";
		const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
		process.env.ASC_PRIVATE_KEY = privateKey.export({ format: "pem", type: "pkcs8" });
		let requests = 0;
		globalThis.fetch = async (url, { method, headers }) => {
			assert.equal(++requests, 1);
			assert.equal(method, "GET");
			assert.equal(new URL(url).pathname, "/v1/builds");
			const [header, payload, signature] = headers.Authorization.slice("Bearer ".length).split(".");
			const decode = value => JSON.parse(Buffer.from(value, "base64url"));
			assert.deepEqual(decode(header), { alg: "ES256", kid: "TEST123456", typ: "JWT" });
			const { iss, iat, exp, aud } = decode(payload);
			assert.equal(iss, "00000000-0000-0000-0000-000000000001");
			assert.equal(aud, "appstoreconnect-v1");
			assert.ok(iat <= Date.now() / 1000 && exp > Date.now() / 1000 && exp - iat <= 1200);
			assert.ok(verify("sha256", Buffer.from(header + "." + payload), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
			return Response.json({ data: [] }, { status: Number(process.env.STATUS) });
		};
		await import("./.github/testflight.mjs");
	`;
	const check = (status: string) => spawnSync(process.execPath, ["--input-type=module", "-e", script], {
		cwd: new URL("..", import.meta.url), encoding: "utf8",
		env: { VERIFY_ONLY: "true", STATUS: status, ASC_KEY_ID: " TEST123456\n", ASC_ISSUER_ID: "00000000-0000-0000-0000-000000000001\n" },
	});
	const ok = check("200");
	assert.equal(ok.status, 0, ok.stderr);
	assert.match(ok.stdout, /accepted/);
	const denied = check("401");
	assert.notEqual(denied.status, 0);
	assert.match(denied.stderr, /401.*Team Key/);
});

test("Mac signing uses the key's own certificate and replaces a profile that no longer fits", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "signing-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const openssl = (...args: string[]) => {
		const { status, stderr } = spawnSync("openssl", args, { encoding: "utf8" });
		assert.equal(status, 0, stderr);
	};
	for (const name of ["ours", "other"]) {
		openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${name}`, "-keyout", join(dir, `${name}.pem`), "-outform", "der", "-out", join(dir, `${name}.cer`));
	}
	const script = `
		import { generateKeyPairSync } from "node:crypto";
		import { readFileSync } from "node:fs";
		const dir = process.env.RUNNER_TEMP;
		const { certs, profileState, capable } = JSON.parse(process.env.ACCOUNT);
		process.env.ASC_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "pem", type: "pkcs8" });
		process.env.MAC_SIGNING_KEY = readFileSync(dir + "/ours.pem", "utf8");
		const content = name => readFileSync(dir + "/" + name + ".cer").toString("base64");
		const profile = (id, profileState) => ({ id, attributes: { name: "Tiny Harness Mac releases", profileState, profileContent: Buffer.from(id).toString("base64") }, relationships: { certificates: { data: [{ id: "ours" }] } } });
		globalThis.fetch = async (url, { method, body }) => {
			const path = new URL(url).pathname.slice(4);
			if (method !== "GET") console.log(method, path);
			if (method === "DELETE") return new Response(null, { status: 204 });
			if (method === "POST") return Response.json({ data: path === "profiles" ? profile("new", "ACTIVE") : { id: "app" } }, { status: 201 });
			return Response.json({ data: {
				certificates: certs.map(name => ({ id: name, attributes: { certificateType: "DEVELOPER_ID_APPLICATION_G2", displayName: name, certificateContent: content(name), expirationDate: "2999-01-01T00:00:00Z" } })),
				bundleIds: [{ id: "longer", attributes: { identifier: "dev.tinyharness.mac.CoreTests" } }, { id: "app", attributes: { identifier: "dev.tinyharness.mac" } }],
				"bundleIds/app/bundleIdCapabilities": capable ? [{ attributes: { capabilityType: "ASSOCIATED_DOMAINS" } }] : [],
				profiles: [profile("old", profileState)],
			}[path] });
		};
		await import("./.github/mac-signing.mjs");
	`;
	const run = (account: object) => spawnSync(process.execPath, ["--input-type=module", "-e", script], {
		cwd: new URL("..", import.meta.url), encoding: "utf8",
		env: { RUNNER_TEMP: dir, ACCOUNT: JSON.stringify(account), ASC_KEY_ID: "TEST123456", ASC_ISSUER_ID: "00000000-0000-0000-0000-000000000001" },
	});
	const changed = (stdout: string) => stdout.split("\n").filter(line => /^(POST|DELETE)/.test(line));

	const ready = run({ certs: ["other", "ours"], profileState: "ACTIVE", capable: true });
	assert.equal(ready.status, 0, ready.stderr);
	assert.deepEqual(changed(ready.stdout), []);
	assert.deepEqual(readFileSync(join(dir, "signing.cer")), readFileSync(join(dir, "ours.cer")));
	assert.equal(readFileSync(join(dir, "signing.provisionprofile"), "utf8"), "old");

	const first = run({ certs: ["ours"], profileState: "INVALID", capable: false });
	assert.equal(first.status, 0, first.stderr);
	assert.deepEqual(changed(first.stdout), ["POST bundleIdCapabilities", "DELETE profiles/old", "POST profiles"]);
	assert.equal(readFileSync(join(dir, "signing.provisionprofile"), "utf8"), "new");

	const missing = run({ certs: ["other"], profileState: "ACTIVE", capable: true });
	assert.notEqual(missing.status, 0);
	assert.deepEqual(changed(missing.stdout), []);
	assert.match(missing.stderr, /matches MAC_SIGNING_KEY/);
});
