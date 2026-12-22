// Finds the Developer ID certificate that belongs to MAC_SIGNING_KEY, and the profile that lets the app open session
// links. Writes both to RUNNER_TEMP for sign-mac.sh. Xcode can't do this at export: Apple doesn't let an API key use
// a cloud-managed Developer ID certificate (https://developer.apple.com/forums/thread/776036).
import { createPublicKey, X509Certificate } from "node:crypto";
import { writeFileSync } from "node:fs";
import { apple } from "./appstore.mjs";

const identifier = "dev.tinyharness.mac";
const name = "Tiny Harness Mac releases";
const { MAC_SIGNING_KEY, RUNNER_TEMP: dir } = process.env;
if (!MAC_SIGNING_KEY) throw new Error("Set MAC_SIGNING_KEY in the testflight environment");
const signer = createPublicKey(MAC_SIGNING_KEY);

const { data: certificates } = await apple("certificates?limit=200");
const certificate = certificates.find(({ attributes }) => attributes.certificateType.startsWith("DEVELOPER_ID_APPLICATION") &&
	new X509Certificate(Buffer.from(attributes.certificateContent, "base64")).publicKey.equals(signer));
if (!certificate) {
	const found = certificates.map(({ attributes }) => `${attributes.certificateType} ${attributes.displayName}`).join(", ") || "none";
	throw new Error(`No Developer ID Application certificate matches MAC_SIGNING_KEY. The account has: ${found}`);
}
if (new Date(certificate.attributes.expirationDate) < new Date()) throw new Error("The Developer ID certificate has expired");

// Apple's filters also match part of a value.
let app = (await apple(`bundleIds?filter[identifier]=${identifier}&limit=200`)).data.find(({ attributes }) => attributes.identifier === identifier);
app ??= (await apple("bundleIds", "POST", { type: "bundleIds", attributes: { identifier, name: "Tiny Harness Mac", platform: "MAC_OS" } })).data;
const bundleId = { data: { type: "bundleIds", id: app.id } };
const { data: capabilities } = await apple(`bundleIds/${app.id}/bundleIdCapabilities`);
if (!capabilities.some(({ attributes }) => attributes.capabilityType === "ASSOCIATED_DOMAINS")) {
	await apple("bundleIdCapabilities", "POST", { type: "bundleIdCapabilities", attributes: { capabilityType: "ASSOCIATED_DOMAINS" }, relationships: { bundleId } });
}

// A new certificate or capability needs a new profile. Apple marks the old one invalid when a capability changes.
const { data: profiles } = await apple(`profiles?filter[name]=${encodeURIComponent(name)}&include=certificates&limit=200`);
let profile;
for (const candidate of profiles.filter(({ attributes }) => attributes.name === name)) {
	const current = candidate.attributes.profileState === "ACTIVE" && candidate.relationships.certificates.data?.some(({ id }) => id === certificate.id);
	if (current) profile = candidate;
	else await apple(`profiles/${candidate.id}`, "DELETE");
}
profile ??= (await apple("profiles", "POST", {
	type: "profiles", attributes: { name, profileType: "MAC_APP_DIRECT" },
	relationships: { bundleId, certificates: { data: [{ type: "certificates", id: certificate.id }] } },
})).data;

writeFileSync(`${dir}/signing.cer`, Buffer.from(certificate.attributes.certificateContent, "base64"));
writeFileSync(`${dir}/signing.provisionprofile`, Buffer.from(profile.attributes.profileContent, "base64"));
console.log(`Signing with ${certificate.attributes.displayName}, valid until ${certificate.attributes.expirationDate}.`);
