import { execFileSync } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const app = "6848173452";
const team = "c3ef986e-2927-452a-aee5-f3a67de8bbb3";
const { BUILD_NUMBER: number, RUNNER_TEMP: dir, ASC_PRIVATE_KEY } = process.env;
delete process.env.ASC_PRIVATE_KEY;
const kid = process.env.ASC_KEY_ID?.trim();
const iss = process.env.ASC_ISSUER_ID?.trim();
if (!kid || !iss || !ASC_PRIVATE_KEY) throw new Error("Set ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY in the testflight environment");
if (!/^[A-Z0-9]{10}$/.test(kid)) throw new Error("ASC_KEY_ID must be the 10-character key ID from App Store Connect");
if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(iss)) throw new Error("ASC_ISSUER_ID must be the issuer UUID from App Store Connect Team Keys");
const key = createPrivateKey(ASC_PRIVATE_KEY);
if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("ASC_PRIVATE_KEY must be the P-256 private key from Apple's .p8 file");

// Processing can outlast a token. Sign each request separately.
async function apple(path, method = "GET", data) {
	const iat = Math.floor(Date.now() / 1000) - 30; // Allow for a small difference between the runner and Apple clocks.
	const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
	const token = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode({ iss, iat, exp: iat + 300, aud: "appstoreconnect-v1" })}`;
	const signature = sign("sha256", Buffer.from(token), { key, dsaEncoding: "ieee-p1363" });
	const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
		method, body: data && JSON.stringify({ data }),
		headers: { Authorization: `Bearer ${token}.${signature.toString("base64url")}`, "Content-Type": "application/json" },
	});
	if (response.status === 401) throw new Error("App Store Connect rejected the token (401). Check that the testflight issuer ID, key ID and .p8 belong to the same active Team Key.");
	if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
	if (response.status !== 204) return response.json();
}

function upload() {
	const path = `${dir}/AuthKey_${kid}.p8`;
	writeFileSync(path, ASC_PRIVATE_KEY, { mode: 0o600, flag: "wx" });
	try {
		execFileSync("xcodebuild", ["-exportArchive", "-archivePath", `${dir}/Phone.xcarchive`, "-exportPath", `${dir}/export`,
			"-exportOptionsPlist", ".github/ExportOptions.plist", "-allowProvisioningUpdates", "-authenticationKeyPath", path,
			"-authenticationKeyID", kid, "-authenticationKeyIssuerID", iss], { stdio: "inherit" });
	} finally {
		rmSync(path);
	}
}

async function distribute(id, included) {
	const notes = included.find(item => item.type === "betaBuildLocalizations" && item.attributes.locale === "en-US");
	if (!notes?.attributes.whatsNew) {
		const whatsNew = execFileSync("git", ["log", "-1", "--format=%s"], { encoding: "utf8" }).trim().slice(0, 4000);
		const type = "betaBuildLocalizations";
		if (notes) await apple(`${type}/${notes.id}`, "PATCH", { type, id: notes.id, attributes: { whatsNew } });
		else await apple(type, "POST", { type, attributes: { locale: "en-US", whatsNew }, relationships: { build: { data: { type: "builds", id } } } });
	}
	if (!included.some(item => item.type === "betaGroups" && item.id === team)) {
		await apple(`builds/${id}/relationships/betaGroups`, "POST", [{ type: "betaGroups", id: team }]);
	}
}

// A workflow-only change checks the same API and key without signing or uploading an archive.
if (process.env.VERIFY_ONLY === "true") {
	await apple(`builds?filter[app]=${app}&limit=1`);
	console.log("App Store Connect accepted the Team Key.");
	process.exit(0);
}
if (!number) throw new Error("Missing TestFlight build number");

// Like the Mac build, a main commit always has the same number. Resume an interrupted distribution without uploading twice.
const query = `builds?filter[app]=${app}&filter[version]=${number}&include=betaGroups,buildBetaDetail,betaBuildLocalizations`;
let distributed = false;
for (let attempt = 0; ; attempt++) {
	if (attempt === 36) throw new Error(`Apple hasn't made build ${number} available to Team. Check App Store Connect before retrying.`);
	if (attempt) await wait(60_000);
	const { data: [build], included = [] } = await apple(query);
	if (!build && attempt === 0) upload();
	if (!build || build.attributes.processingState === "PROCESSING") continue;
	const state = included.find(item => item.type === "buildBetaDetails")?.attributes.internalBuildState;
	console.log(`Build ${number}: ${build.attributes.processingState}, ${state}`);
	if (build.attributes.processingState !== "VALID" || build.attributes.expired || state === "MISSING_EXPORT_COMPLIANCE") {
		throw new Error(`Apple requires attention for build ${number}`);
	}
	if (!distributed) {
		await distribute(build.id, included);
		distributed = true;
	}
	if (state === "IN_BETA_TESTING" && included.some(item => item.type === "betaGroups" && item.id === team)) break;
}
console.log(`Team can install build ${number} in TestFlight.`);
