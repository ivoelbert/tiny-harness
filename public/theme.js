// Applies the theme and appearance chosen in this browser before the page paints, so it never shows the default first.
// A classic script, so the app's module can call applyTheme and applyAppearance again when the person picks another.
// Warm, the default, needs no attribute, and neither does Auto, where light and dark follow the device. The browser's
// bars take the theme's page color in the mode the page shows.
const THEME_COLORS = { warm: ["#fcfbfa", "#161514"], volt: ["#ffffff", "#0d0d0d"], riso: ["#f8f4eb", "#0e1019"], klein: ["#f8fafe", "#081339"], bauhaus: ["#f5f1e8", "#0f0e0c"], panel: ["#e6e7e9", "#0f0f10"] };

function paintBars() {
	const root = document.documentElement;
	const [light, dark] = THEME_COLORS[root.dataset.theme ?? "warm"];
	for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
		const mode = root.dataset.appearance ?? (meta.media.includes("dark") ? "dark" : "light");
		meta.content = mode === "dark" ? dark : light;
	}
}

function applyTheme(name) {
	const theme = name in THEME_COLORS ? name : "warm";
	if (theme === "warm") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;
	paintBars();
	return theme;
}

function applyAppearance(name) {
	const appearance = name === "light" || name === "dark" ? name : "auto";
	if (appearance === "auto") delete document.documentElement.dataset.appearance;
	else document.documentElement.dataset.appearance = appearance;
	paintBars();
	return appearance;
}

applyTheme(localStorage.getItem("theme"));
applyAppearance(localStorage.getItem("appearance"));
