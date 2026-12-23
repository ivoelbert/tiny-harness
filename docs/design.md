# Design

tiny-harness is set as a Bauhaus page: black rules on unbleached paper, a geometric typeface for the harness and a plain one for what people read, and the three primary colors as three shapes. The style is bold, but it is never decoration. **Every color and shape on the page means one thing**, so a person learns to read the page at a glance, and function decides everything else. It should feel charming and a little playful, and it must stay a dense, professional tool.

This document records the system so every change keeps it. The tokens and rules live in `public/style.css`; its header repeats the core of what follows.

This is the web page's system. The Mac and iPhone apps have moved to a more native look that keeps the colors, the shapes, and Jost for a few large words. `docs/mac-app.md` says what they draw, and it wins over this document there. The page is to follow (issue #41).

## Three shapes, three meanings

Kandinsky's 1923 Bauhaus questionnaire paired the yellow triangle, the red square, and the blue circle. The page gives each pair one job:

| Shape and color | Means | Where it appears |
|---|---|---|
| Blue circle | **The person** | Their messages (a blue block ending in a half circle), their avatar, the Send button, numbered steps they follow, switches that are on, the chosen option in a menu, "connected" |
| Yellow triangle | **The agent at work** | The command it is running now, what it thought, the open session in the list, text selection, server marks |
| Red square | **Act, stop, or fail** | New session, the one primary button of a dialog, Stop, a failed step, the top bar of every dialog, the logo |

Everything else is **black on paper by day, paper on black at night**: text, the edges of controls, and finished steps.

How to apply it:

- Before you add something, decide what it means. If it belongs to the person, the agent's work, or an action, use that shape and color. Otherwise it is black or a neutral.
- Never use a primary only to make something livelier. A red that does not act, or a blue that is not the person, teaches the reader the wrong thing.
- A view has one red primary action. Danger is red too, so a destructive dialog has no other red button.
- At night, blue marks use `--blue-mark`, which is lighter, because the plain blue does not read on black. Large blue areas, such as a message, keep `--blue`.

## Signature moments

These are the places where the system shows its character. Keep them, and keep them working:

- **Send stays put.** The blue circle with an arrow sends even while the agent works. A separate red square to its left stops the turn.
- **A running turn is one shape changing.** It goes from triangle to square to circle and back, next to what the agent is doing and a timer. The marks by the title, in the list, and beside the timer share one clock (`.morph`). The polygons are generated with matching points so they melt into each other; regenerate them rather than editing them by hand.
- **Effort is a stair of five steps**, lit up to the one chosen, with the chosen step in red.
- **The welcome is a small poster** of the three shapes on a black bar. It composes itself once when it appears.
- **Sign-in is half poster**: the shapes at large scale, cut by the edge of the page.
- **Menus are cut paper**: a black edge and a hard black block behind them, with no blur. **Dialogs** have a heavy red bar across the top.

## Type

- **Two faces, two voices.** Jost, a geometric sans after Futura, is the harness's own voice: the brand, headings, session titles, buttons, menus, and meta such as times and step counts. Its small x-height and even, round letters look best in short lines. **What people and the agent wrote is set in Geist** (`--text`), a grotesk with a taller x-height that stays easy to read line after line: messages, replies, thinking, step descriptions, and the composer. Geist Mono sets commands, code, and addresses, and matches Geist.
- **Prose stops at about 80 characters** (`--measure`, 640px). Steps, tables, and code still use the whole column.
- **Headings the harness writes itself are lowercase**, as Herbert Bayer set them: "what should we work on?", "connections", "today". Names and everything people or the agent wrote keep their case: session titles, messages, button labels, and replies.
- Hierarchy comes from weight and size, and large headings are tight (letter-spacing about −0.035em). Numbers that matter, such as usage percentages, are set large and bold.

## Geometry

- **Square corners everywhere.** The only curves are circles and the person's half circle. Do not add a border radius to make something softer.
- **A two-pixel black edge means you can act here**: the composer, buttons, fields, menus, and dialogs. Nothing that only divides gets one, the same way a primary color carries only its own meaning.
- **Areas are divided by tone and space first**, and by a one-pixel hairline in `--line` only when those are not enough. The sidebar is a darker paper with no edge, group labels stand alone above their rows, and the header keeps a hairline so content scrolling under it has an edge. In the conversation, steps sit in a hairline frame, tables are ruled by hairlines with no frame, and code blocks are a block of `--code-bg` with no lines at all.
- No soft shadows, except the one that lifts a dialog. Depth is a hard block offset (`--block`).

## Density

Bold does not mean big. Rows are 34 to 38 pixels, as in any dense tool: sessions, command steps, menu items. The conversation is set to read comfortably without going airy: replies and messages share one size and weight, so hierarchy comes from the blue block and the shapes, not from type. Space is generous on the welcome and tight where people scan (the sidebar, the steps, menus).

Between replies, commands, calls and threads share one quiet line with no frame. A yellow triangle marks the current command. When it finishes, the same line counts the work, such as “9 commands · 2 Slack reads”. Opening the line reveals the steps card, where consecutive calls to one server share a row and each step opens on demand. Only individual commands and calls show failures.

## The calendar

Schedules are read on a calendar, and the calendar is black on paper. It uses the three primaries only where they already mean something:

- **A run is a small square, and its fill says how it went.** An outline is planned, solid black is done, red failed or was stopped, and a short dash was skipped. A run going now is the morphing shape, on the same clock as every running turn (`.run-mark`, `.morph`).
- **Schedules are told apart by name, never by color.** A color for each schedule would be a primary that means nothing, and a fourth color the page does not have.
- **The person's part is blue**: the switch that turns a schedule on, and the line on a card that says they started it. **The one red action is Start schedule**, on the card of what the agent proposed. New schedule is a secondary button, so the red stays with what waits for an answer.
- **A day holds three rows**: three runs, or two and "+2 more", which opens the list at that day. A schedule's runs in one day fold into one row with their count, and the row takes the state that most needs a look: running, then failed, stopped, planned, done, skipped. When a day's column is narrow, the time goes before the name does.
- **The month never changes height.** It is always six weeks, so the page keeps its place from month to month, and a month not seen yet is drawn whole when the Worker has answered. The bar with the month and the views stays in view.
- **The list starts today.** The days already over fold into one row above it, so nothing scrolls when the list opens and what waits for the person stays on top. Below 760 pixels the calendar is always the list, because a month cannot hold names there.
- **What the agent proposed is a card with the black edge**, because the person acts on it: its name, when it would run, and the whole message every run would start with. Once answered, the card keeps its place and says what happened.
- Times are 24-hour. A timezone is named only when it is not the person's own.
- **The Mac app draws the same calendar** (`macos/TinyHarness/Places/SchedulesPlace.swift`), in the window's main column, so Back returns from a run to the month. It becomes the list when the month would have less than 644 points. The choice of view, the project shown, and New Schedule are in the window's toolbar.

## Threads

A session's agent can start threads: sessions of their own that work at the same time. They are sessions, so they look like sessions.

- **A thread sits under its session in the list**, set in from a hairline, in the order the agent started them, so a row keeps its place while others work. Threads go one level deep.
- **The button at the end of the session's row counts its threads and folds them away.** The open thread always shows. A session wears the running shape while any thread of it runs, so a folded session still says it is at work.
- **In the conversation, threads the agent started in a row fold into one row of the steps card**, like calls to one MCP server. It opens to list each thread, and a thread opens from there. A thread the agent deleted keeps its row, marked with the trash can and set in `--ink-2`, and opens nothing; the list of sessions lets it go.
- **What an agent wrote to its thread is not blue.** Blue is the person, so that message is a square block of `--fill`, and the line under it says who sent it. When the person writes in a thread, their message is blue as anywhere.
- **In a thread, the header reads its session, then its name**, and the session's name goes back to it.
- **The Mac app files threads the same way** (`Family` in `macos/Core/Listing.swift`), and remembers what is folded on that Mac. It does not notify when a thread finishes, only when its session does.

## Motion

Motion explains a change and stops. Use the curves in the tokens (`--ease`, `--ease-out`, `--spring`). Only new things animate: the person's message slides in from the right, new output rises, the welcome composes once. History drawn while a session loads appears whole, without entrances. The morphing shape and the blinking cursor are the only motion that loops, and only while a turn runs. Everything respects `prefers-reduced-motion`.

## The rest of the polish

What AGENTS.md says holds here too. Nothing pops in piece by piece or jumps. What replaces something takes the same space. Focus rings are whole. Empty, loading, failed, long, and narrow states get the same care as the common one.

## Where it lives in the code

- `public/style.css`: the tokens at the top, then base, controls, sign-in, documents, the app, the open session, the composer, menus, dialogs, schedules, and narrow screens, in that order.
- `public/index.html`: the page's markup and its icon sprite.
- `public/app.js` ties the page together: sign-in, the account, the session list, and the composer. The other modules each own one part:
  - `transcript.js` draws a session's events.
  - `schedules.js` draws the calendar, a schedule and its runs, and the card of a proposed schedule.
  - `connections.js` holds MCP servers.
  - `plans.js` connects AI providers and shows each plan’s usage.
  - `settings.js` holds Settings, and `microphones.js` the microphone chosen there.
  - `ui.js` has the small shared pieces.
  - `api.js` talks to the Worker.
  - `state.js` holds what the page knows and chooses models and effort levels from the account’s catalog.
- `public/theme.js` applies Auto, Light, or Dark before the page paints. There are no other themes. The page is Bauhaus.
