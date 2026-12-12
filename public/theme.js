// Applies the appearance chosen in this browser before the page paints, so it never shows the other one first.
// A classic script, so the app can call applyAppearance again when the person picks another. Auto, the default,
// needs no attribute: light and dark then follow the device. The browser's bars take the page's color.
const PAPER = { light: "#f5f1e8", dark: "#0f0e0c" };

function applyAppearance(name) {
	const root = document.documentElement;
	const appearance = name === "light" || name === "dark" ? name : "auto";
	if (appearance === "auto") delete root.dataset.appearance;
	else root.dataset.appearance = appearance;
	for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
		meta.content = PAPER[root.dataset.appearance ?? (meta.media.includes("dark") ? "dark" : "light")];
	}
	return appearance;
}

applyAppearance(localStorage.getItem("appearance"));
