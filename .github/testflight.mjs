import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { apple, iss, kid, privateKey } from "./appstore.mjs";

const app = "6848173452";
const team = "c3ef986e-2927-452a-aee5-f3a67de8bbb3";
const { BUILD_NUMBER: number, RUNNER_TEMP: dir } = process.env;

// Apple signs the app for notifications only once its identifier has them.
async function allowPush() {
	const identifier = "dev.tinyharness.ios";
	const { data } = await apple(`bundleIds?filter[identifier]=${identifier}&limit=200`);
	const bundleId = data.find(({ attributes }) => attributes.identifier === identifier);
	if (!bundleId) throw new Error(`The Apple account has no identifier ${identifier}`);
	const { data: capabilities } = await apple(`bundleIds/${bundleId.id}/bundleIdCapabilities`);
	if (capabilities.some(({ attributes }) => attributes.capabilityType === "PUSH_NOTIFICATIONS")) return;
	await apple("bundleIdCapabilities", "POST", { type: "bundleIdCapabilities", attributes: { capabilityType: "PUSH_NOTIFICATIONS" }, relationships: { bundleId: { data: { type: "bundleIds", id: bundleId.id } } } });
	console.log("Turned on push notifications for the app.");
}

function upload() {
	const path = `${dir}/AuthKey_${kid}.p8`;
	writeFileSync(path, privateKey, { mode: 0o600, flag: "wx" });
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
if (process.argv[2] === "upload") {
	if ((await apple(query)).data.length) console.log(`Apple already has build ${number}.`);
	else {
		await allowPush();
		upload();
	}
	process.exit(0);
}

const deadline = Date.now() + 60 * 60_000;
let distributed = false, seen;
for (;; await wait(10_000)) {
	if (Date.now() > deadline) throw new Error(`Apple hasn't made build ${number} available to Team. Check App Store Connect before retrying.`);
	const { data: [build], included = [] } = await apple(query);
	const state = included.find(item => item.type === "buildBetaDetails")?.attributes.internalBuildState;
	const now = build ? `${build.attributes.processingState}, ${state ?? "no beta state yet"}` : "not listed yet";
	if (now !== seen) console.log(`Build ${number}: ${seen = now}`);
	// A build can be VALID before TestFlight knows it. Until it has a beta state, Apple answers 404 when Team is added.
	if (!build || build.attributes.processingState === "PROCESSING" || (build.attributes.processingState === "VALID" && !state)) continue;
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
