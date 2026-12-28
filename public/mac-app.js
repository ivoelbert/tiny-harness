// The Mac app needs Apple silicon and macOS 26. Chromium says what a Mac has. Safari and Firefox don't, so there the
// answer is yes and the suggestion's own words name what the app needs. A browser built before macOS 26 calls it 16.
export const runsMacApp = ({ architecture, platformVersion } = {}) =>
	architecture !== "x86" && !(parseInt(platformVersion, 10) < 16);
