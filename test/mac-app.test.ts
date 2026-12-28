import assert from "node:assert/strict";
import { test } from "node:test";
import { runsMacApp } from "../public/mac-app.js";

test("the Mac app is suggested unless the browser says this Mac can't run it", () => {
	assert.equal(runsMacApp({ architecture: "arm", platformVersion: "26.1.0" }), true);
	assert.equal(runsMacApp({ architecture: "arm", platformVersion: "16.0.0" }), true);
	assert.equal(runsMacApp({ architecture: "arm", platformVersion: "15.7.2" }), false);
	assert.equal(runsMacApp({ architecture: "x86", platformVersion: "26.1.0" }), false);
	// Safari and Firefox say nothing, and a browser that guards its fingerprint answers with empty words.
	assert.equal(runsMacApp(undefined), true);
	assert.equal(runsMacApp({ architecture: "", platformVersion: "" }), true);
});
