# Design

tiny-harness has to be a delightful tool. Hold everything a person sees here, the page in `public/` and every word the harness shows them, to the standard of the best software you have used: simple, professional, and immaculate in its use of color, space, density, and motion. Polish is the product here. A change that works but looks or feels rough is not finished.

## What we care about

Calm. The interface stays quiet so the agent's work is the loudest thing on the page. Warm neutrals carry everything, and the one accent marks activity and focus and nothing else. Every color, size, radius, shadow, and easing comes from the tokens at the top of `public/style.css`, so the page reads as one hand in light and dark alike.

Space and density. Be generous where people read and tight where they scan. Fold repeated things into one line that opens on demand, the way a run of MCP calls becomes one row. Leave out what everyone already knows, such as keyboard hints, and any label, border, or ornament that does not help someone understand what happened.

Stillness. Once something is on the page, it stays where it is until the person moves it. Nothing pops in piece by piece, jumps, flickers, or plays its entrance twice. Build what is coming out of sight and show it whole. When one thing replaces another, it takes exactly the same space. What the person just did shows at once, without waiting for the server.

Motion. Motion explains a change and then gets out of the way: short, soft, and on the curves the stylesheet already defines. Only new things animate. A loading state appears only when the wait is long enough to notice.

The details. Text that turns into a field keeps its exact place. Focus rings are whole, never clipped. Truncation is deliberate. Empty, loading, failed, long, and narrow states get the same care as the common one. When you notice something slightly off, that is exactly what this project exists to fix.

Look at what you made, in both themes and at phone width, next to the best tools you know. If you would not be proud to show it, it is not done.
