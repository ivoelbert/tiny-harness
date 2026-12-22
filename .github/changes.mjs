import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";

// Xcode includes the whole TinyHarness folder in Phone except for the Mac frame.
const project = readFileSync(new URL("../macos/TinyHarness.xcodeproj/project.pbxproj", import.meta.url), "utf8");
const exceptions = project.match(/Exceptions for "TinyHarness" folder in "Phone" target[^}]*membershipExceptions = \(([^)]*)\)/);
if (!exceptions) throw new Error("Cannot find Phone target membership in the Xcode project");
const macOnly = new Set(exceptions[1].split(",").map(name => `macos/TinyHarness/${name.trim().replaceAll('"', '')}`));

export function changes(paths) {
	// Match whole directories by prefix so dotfiles are included too.
	const has = (...patterns) => paths.some(path => patterns.some(pattern =>
		pattern.endsWith("/") ? path.startsWith(pattern) : matchesGlob(path, pattern)));
	const web = has("public/", "src/", "Dockerfile*", "scripts/install-agy.sh", "scripts/neon-turn.mjs", "scripts/codex-*",
		"package*.json", "wrangler.jsonc");
	const shared = has("macos/Core/", "macos/SessionLinks.plist", "macos/TinyHarness.xcodeproj/project.pbxproj");
	const macScheme = has("macos/**/TinyHarness.xcscheme");
	const mac = shared || macScheme || has("macos/TinyHarness/", "macos/package.sh", "macos/Microphone.entitlements", "macos/Mac.entitlements", ".github/mac-signing.mjs", ".github/sign-mac.sh", ".github/notarize-mac.sh");
	const phone = shared || has("macos/Phone/", "macos/Phone.entitlements", "macos/**/Phone.xcscheme") ||
		paths.some(path => path.startsWith("macos/TinyHarness/") && !macOnly.has(path));
	const ci = has(".github/changes.mjs", ".github/workflows/ci.yml");
	const phoneWorkflow = has(".github/workflows/phone.yml", ".github/testflight.mjs", ".github/appstore.mjs", ".github/ExportOptions.plist");
	return {
		web, mac, phone,
		// After a workflow edit, exercise the same credentials on main without publishing an unchanged app.
		verifyCloudflare: !web && (ci || has(".github/workflows/deploy.yml")),
		verifyApple: !phone && (ci || phoneWorkflow),
		checkWeb: web || has("test/", "scripts/", "tsconfig.json", "macos/Fixtures/providers.json", ".github/"),
		checkCore: shared || ci || macScheme || has("macos/CoreTests/", "macos/Fixtures/", "macos/check.sh"),
		checkMac: mac || ci || has(".github/workflows/mac.yml"),
		checkPhone: phone || ci || phoneWorkflow,
	};
}

if (import.meta.main) {
	// Diff the proposed merge against its base. See both sides of moves, even beyond GitHub's 300-file filter.
	const files = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", process.argv[2], "HEAD", "--"], { encoding: "utf8" });
	for (const [key, value] of Object.entries(changes(files.split("\0")))) console.log(`${key}=${value}`);
}
