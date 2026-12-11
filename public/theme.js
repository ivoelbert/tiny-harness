// Applies the theme chosen in this browser before the page paints, so it never shows the default first.
// A classic script, so the app's module can call applyTheme again when the person picks another theme.
// Warm, the default, needs no attribute. The browser's bars take each theme's page color, light and dark.
const THEME_COLORS = { warm: ["#fcfbfa", "#161514"], volt: ["#ffffff", "#0d0d0d"], press: ["#f8f4ea", "#110e0b"], klein: ["#f8fafe", "#081339"], bauhaus: ["#f5f1e8", "#0f0e0c"], panel: ["#e6e7e9", "#0f0f10"] };

function applyTheme(name) {
	const theme = name in THEME_COLORS ? name : "warm";
	if (theme === "warm") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;
	const [light, dark] = THEME_COLORS[theme];
	for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = meta.media.includes("dark") ? dark : light;
	return theme;
}

applyTheme(localStorage.getItem("theme"));
