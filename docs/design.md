# Design

tiny-harness is quiet, slim, and at home on the device it runs on, with Bauhaus in the details: the three primary colors as three shapes, and a few large words in a geometric typeface. **Every color and shape on the page means one thing**, so a person learns to read the page at a glance, and function decides everything else. It should feel charming and a little playful, and it must stay a dense, professional tool.

This document records the system so every change keeps it. The tokens and rules live in `public/style.css`; its header repeats the core of what follows.

The page, the Mac app, and the iPhone app share this look. On Apple's devices the system draws the window, the sidebar, and the dialogs; the page draws its own to match. `docs/mac-app.md` says what the apps draw and where they differ, and it wins over this document there.

The page was once unbleached paper with black rules, square corners, and hard black blocks behind its menus. The apps moved to the system's look first, and beside them the page read as heavy.

## Three shapes, three meanings

Kandinsky's 1923 Bauhaus questionnaire paired the yellow triangle, the red square, and the blue circle. The page gives each pair one job:

| Shape and color | Means | Where it appears |
|---|---|---|
| Blue circle | **The person** | Their messages, their avatar, the Send button, the button that confirms a dialog, the focus ring, numbered steps they follow, switches that are on, the chosen option in a menu, "connected" |
| Yellow triangle | **The agent at work** | The working shape, a thread it set to work, a quotation in its reply, text selection, server marks |
| Red square | **Act, stop, or fail** | The one primary action of a place, such as Start schedule or Restore project, Stop, a failed step, the logo |

Everything else is **black on white by day, white on near-black at night**, and the greys between: text, controls, the open session in the list, and finished steps.

How to apply it:

- Before you add something, decide what it means. If it belongs to the person, the agent's work, or an action, use that shape and color. Otherwise it is black or a neutral.
- Never use a primary only to make something livelier. A red that does not act, or a blue that is not the person, teaches the reader the wrong thing.
- A view has one red primary action. **A dialog's confirming button is blue**, as the system's default button is in the apps, so red in a dialog always means danger. The exceptions act on the page itself: Restore project, and the cards of what the agent asks for. New project is plain, since the directory is there to open projects and making one is rare.
- At night, blue marks use `--blue-mark`, which is lighter, because the plain blue does not read on black. Anything with white words on it, such as a message or a button, keeps `--blue`.

## Signature moments

These are the places where the system shows its character. Keep them, and keep them working:

- **Send stays put.** The blue circle with an arrow sends even while the agent works. A separate red square to its left stops the turn.
- **A running turn is one shape changing.** It goes from triangle to square to circle and back, next to what the agent is doing and a timer. The marks by the title and beside the timer share one clock (`.morph`). The polygons are generated with matching points so they melt into each other; regenerate them rather than editing them by hand.
- **Effort is a stair of five steps**, lit up to the one chosen, with the chosen step in red.
- **The welcome is a small poster** of the three shapes on a bar. It composes itself once when it appears.
- **The welcome says what is missing, once, in one card** (`#ready`, `ReadyCard`): the plan, GitHub, and the services the project uses, with how many are done. Every button in it is plain, since they can be connected in any order. What a session can’t do without has no “Not now”. Put away, the card becomes a chip in the composer, so it can be found again and never nags.
- **The Mac app is suggested once, above the account** (`#mac-app`), where the app itself offers its update. It shows only on a Mac that can run it, as far as the browser says. Downloading it or putting it away ends the suggestion in that browser, and the account menu keeps the link.
- **A live app stands beside the conversation** (`live.js`), the agent's words on one side and what it built on the other. It opens by itself above 1100 pixels, and never takes the keyboard. Closed, it stays closed in that session until the person opens it from its card or the header. On a narrower page it covers the conversation, and only a click opens it. The card stays where the agent showed the app and says when it has ended.
- **An invitation is in front until it is answered**: a card on the welcome, a row over the sessions, and a dot on the button that opens the sidebar on a phone. Its link opens the sign-in page with the project’s name as the headline.
- **Sign-in is half poster**: the shapes at large scale, cut by the edge of the page.
- **What the agent did is one quiet line of words.** Open it, and a shape heads each step: a black square is a command, a blue circle a call to a service, a yellow triangle a thread, and a red square a step that failed.
- **A thought is as quiet as the work around it.** A small grey brain stands before the word “Thought”. Opened, the words begin under that word in `--ink-2`, with no bar, box, or color. It has no yellow, because a thought is finished and there can be dozens in a session.

## Type

- **The type is the system's** (`--sans`): San Francisco on Apple's devices, and Geist elsewhere, which the page brings along. Commands, code, and addresses are in `--mono`.
- **Jost sets only the few large words that are ours** (`--display`): the brand, the welcome, sign-in, a project's name, the month. Those are lowercase, as Herbert Bayer set them, and tight. Everything else, including labels, dialogs, and buttons, is in sentence case.
- **What people and the agent wrote is 14 pixels** (`--read`), and code is 12, as on the Mac. Below 760 pixels it is 16, as on the iPhone, which also keeps Safari from zooming into a field.
- Hierarchy comes from weight and from the greys of `--ink`, `--ink-2`, and `--ink-3` before it comes from size.
- **Code is colored** in the same blue and red (`public/code.js`, the twin of `macos/Core/CodeColors.swift`; change them together).
- **A message is formatted without losing what was typed.** Code, bold, italics, links, lists and quotations are formatted when the marks can hardly mean anything else. Line breaks, blank lines, indentation, list numbers, headings, tables, backslashes and underscores stay as typed, because people paste code, logs and globs (`public/message.js`, the twin of `macos/Core/Message.swift`; change them together). The agent always receives the text itself.
- **What is formatted in a message keeps the message's own ink.** Links are underlined, code in a line has a lighter ground, and a quotation has a rule in that ink, not yellow. A block of code is the same card as in a reply, 8 pixels from the message's edge.

## Geometry

- **Corners are rounded by role**, from the `--r-*` tokens: the composer 20 pixels, a message 18, a card 12, and a control 8. A menu has 14 and a dialog 16. A thing inside another has the smaller corner. The person's message keeps one square corner, the one it is spoken from.
- **Settings is one dialog with its pages beside them in a sidebar**, as in the Mac's window (`settings.js`): General, AI providers, Connections, Spending, and Invitations. It keeps one size from page to page, and a page shows all it has: a plan's usage and Disconnect are on its card. Signing in to a provider is a dialog of its own that comes back here. Below 760 pixels the first page also lists the others, and Back and Esc return to it, as on the iPhone. The account's connections are only here. A project's connections are a dialog, which shows the same view.
- **Projects are a place, not a dialog.** The directory (`/projects`) takes the open session's place, as the calendar does. A project with sessions is a card with the three most worth a look: what works or waits to be read, then the newest, in the order they started. A project without any is a short row, and so is an archived one. The browser's Back returns to the session where the person left it.
- **A project's page is a new session in it** (`/projects/<id>`, and `/p/<id>` from before): the composer first, then its sessions and artifacts, with what is set up beside them. What someone writes there is already in the right place, and sending turns the page into the conversation. It offers no prompts to start from: people come with work of their own. On an archived project the composer gives way to Restore project.
- **The setup says what it holds**: who is in the project, what runs next, its connections, channels and secrets. Nobody opens a dialog to learn that it is empty.
- **A project has an emblem** (`emblem.js`, `Emblem.swift`): four shapes, each one of ten cuts of a square. It is always ink on a quiet ground, because a color here means something, so its form alone tells projects apart. A new project gets one, and an admin can choose another in its settings. A project from before has the one its id gives, the same on every device and after a rename.
- **A project can have its own icon instead** (`icon.js`, `ProjectIcon.swift`), which an admin uploads. It keeps its own colors, as a photo does. The client that uploads it makes every picture one opaque square: a photo or a finished app icon fills it, and a mark with nothing behind it stands on white, or on black when the mark is light, so it reads in both themes. A thin edge keeps a white icon from dissolving into the page. While an icon loads only its ground shows, never the emblem.
- **An edge is a hairline** in `--line` or `--edge`, never black. Areas are divided by tone and space first: the sidebar is a shade off the ground, group labels stand alone above their rows, and content fades out under the header instead of meeting a line.
- **Rows answer the pointer with a quiet fill** (`--fill`), and what is open or pressed has the stronger one (`--fill-strong`). A row never turns black, yellow, or blue.
- **Shadows are soft and only under what floats**: the composer, menus, and dialogs (`--shadow-*`).
- **One column, one pair of edges** (`--column`, 660px). Replies, code, tables, steps, and the words in the composer all begin at one line, and the person's messages end at the other.
- **Who a message goes to is a rule people can see, never the agent's guess** (`mentions.js`, `Mentions.swift`). Without an @ it goes to the agent. Naming a person sends it to them and leaves the agent quiet, unless @Tiny is named too. Only the words decide, also when answering someone, so the composer has no switch for it.
- **A name after an @ is set apart** (`mentionsIn`, `Mentions.all`): blue in the composer as soon as it is one that reaches someone, and semibold on a tint of its own in a sent message, in white on the reader's blue.
- **Only the reader's own messages are blue.** Someone else's is grey and stands on the left, with their name under it, whether it is for the agent or for a person. The line under a message to people also says who it is for. Ask Tiny is offered there on the person's own, while nobody has said anything since.
- **Someone invited can be named before they join**, by what their address has before the @. The menu lists them last, with an outlined initial and the word “Invited”. Once they join, the message shows their name in place of the address, there and in the line under it. The text itself is kept, and the agent reads it as it was typed.
- **Tiny names people only when someone asks it to**, or a schedule's instructions do (`crowdPrompt`). Only its final answer tells them, never progress, code or a quotation, and only a name that told someone is set apart. In a private session nobody is told. A line under the answer says who can't see it and offers Share and notify, and sharing it any other way tells them too.
- **Naming someone in a private session asks to share it**, and says what sharing opens. Cancel keeps the words.

## Density

Rows are 32 pixels (`--row`), as in any dense tool: sessions, command steps, menu items. Below 760 pixels they are 44, for a finger. The conversation is set to read comfortably without going airy: replies and messages share one size and weight, so hierarchy comes from the blue message and the shapes, not from type. **Say a thing once**: a message names its model and effort only when they differ from the message before. Space is generous on the welcome and tight where people scan (the sidebar, the steps, menus).

Between replies, commands, calls and threads share one quiet line with no frame, which counts the work and names the current command, such as “4 commands · Checking a match on the live site”. The count comes first, so it stays in place. A command that takes longer than ten seconds adds its own time. The name stays between two commands and goes once the agent moves on, which leaves “9 commands · 2 Slack reads”. Opening the line reveals the steps card, where consecutive calls to one server share a row and each step opens on demand. A command’s row is its description alone, in regular weight, and the command shows once the step is open. Only individual commands and calls show failures.

## The calendar

Schedules are read on a calendar, and the calendar is black on white. It uses the three primaries only where they already mean something:

- **A sign says how a run went, and no word repeats it in the month.** A clock is planned, a check is done, a cross in the red square failed, the stop sign in red was stopped, two chevrons were skipped, and two bars wait for a time. What is done is a shade quieter than what is to come. They were small squares told apart by their fill, which read as empty and ticked checkboxes. A run going now is the morphing shape, on the same clock as every running turn (`runMark`, `RunMark`, `.morph`).
- **Schedules are told apart by name, never by color.** A color for each schedule would be a primary that means nothing, and a fourth color the page does not have.
- **The person's part is blue**: the switch that turns a schedule on, and the line on a card that says they started it. **The one red action is Start schedule**, on the card of what the agent proposed. New schedule is a secondary button, so the red stays with what waits for an answer. A proposed deletion has the danger button in its place and asks once more, as deleting a schedule by hand does.
- **A day holds three rows**: three runs, or two and "+2 more", which opens the list at that day. A schedule's runs in one day fold into one row with their count, and the row takes the state that most needs a look: running, then failed, stopped, planned, done, skipped. When only some of them have that state, the count says how many, such as “1 of 3”. When a day's column is narrow, the time goes before the name does.
- **The month never changes height.** It is always six weeks, so the page keeps its place from month to month, and a month not seen yet is drawn whole when the Worker has answered. The bar with the month and the views stays in view.
- **The list starts today.** The days already over fold into one row above it, so nothing scrolls when the list opens and what waits for the person stays on top. Below 760 pixels the calendar is always the list, because a month cannot hold names there.
- **What the agent proposed is a card**, because the person acts on it: its name, when it would run, and the whole message every run would start with. Once answered, the card keeps its place and says what happened.
- **Only what the person wrote is their message.** Approving a card shows on the card, and the agent carries on beneath it. Never post words in the blue bubble for them.
- Times are 24-hour. A timezone is named only when it is not the person's own.
- **The Mac app draws the same calendar** (`macos/TinyHarness/Places/SchedulesPlace.swift`), in the window's main column, so Back returns from a run to the month. It becomes the list when the month would have less than 644 points. The choice of view, the project shown, and New Schedule are in the window's toolbar.

- **Anything with a time is on the calendar**, workflows too, and nothing without one is.

## Workflows

A workflow is drawn as a map, for someone who wasn't there when it was written. The agent writes it and the person reads it, so there is nothing to configure.

- **Every step says who and what**: a mark, a quiet word for who does it, and a few words that say what happens, such as "Posts it". The agent is the yellow triangle, the person is the blue circle, and a service has its own mark. The service is the one the step acts on, not one it only looks something up in. A step opens nothing: nobody reads a command to approve it, so the words have to say all it does.
- **It reads from top to bottom.** Ways it can go stand side by side and join again. Where a column would be too narrow they stand under each other, set in from a line. A way that ends or goes back says so. What repeats is in a frame.
- **A run lights its way**: ink where it passed, faded where it didn't, with an edge in blue where it waits for the person and in red where it failed. A run from before the steps changed is not drawn on the new ones.
- **A run itself is one line**, whatever its map looks like: a head for each step and what came of it below. Between steps there is no time, count or Fork.
- **What arrived is beside the runs** of a workflow that waits for a service, in the same column: each event with the run it started or why it started none. A click lights the run, or opens what the event said. It shows first until there is a run, because that is when someone wonders whether the service gets through.
- **A workflow is one card in the list** (`WorkflowCard`), in the shape of its page: what it does on the left, and what came of its last three runs on the right. Its name is there once. On a narrow page the runs stand below.
- **What it does is a track** (`track.js`, `WorkflowTrack`), the map in one row: a stop for each step at the top level, with the ways one can go fanned out between two stops. What is inside a way is only on the map. A long one counts the steps in its middle. Where words don't fit at every stop, the shape stays and one line says when it starts.
- **Pointing at a run lights its way** on the track. Without the pointer, a run that is under way, waits or needs a look lights it. One that is off keeps its shape and loses its color.
- **A run says what came of it**, never only that it is done. One without a result shows its name and the time.
- **What needs the person is on its card**, with its button: a question, a proposal, a workflow that can't hear what it waits for, or a last run that failed and nobody opened yet. Those cards are first when someone comes to the page, and no card moves while they look. The sidebar counts the same.
- **Someone without a workflow sees one that plays** (`story.js`, `WorkflowStory`), and no list of suggestions. It starts by itself, the agent's shape changes while it works, and then it waits: the ways on its track are the buttons, so the person finds out what a workflow is by answering one. It says it is only an example. It plays once and rests, and with motion reduced it goes from stop to stop without moving.
- **A new one starts with one question**, "What should happen, and when?", in a box on the page itself, beside the project it works in. It stands under the example or under the cards, always, and New workflow puts the cursor in it. Sending it opens the session where the agent draws the map, and an unsent draft in that project stays as it was.
- **Start workflow is the card's red action**, like Start schedule. New and different steps carry a small label when a change is proposed.

## Artifacts

An artifact is a page an agent published. It can look like anything, so everything of ours around it stays plain.

- **An artifact is known by its picture**, in one frame of 16 by 10 with a hairline and the card's corner. The frame keeps its size while the picture loads and when there is none, so nothing around it moves. Under it stand the title and one quiet line.
- **The card in a conversation is the picture**, not a row about it. It shows the version published there and opens the latest. A turn that publishes the same artifact several times shows one card, where it ended up.
- **The place is a grid**, the latest first. The line under a title names the project, the time, and Public or Shared when others can open it. Private is the usual case and goes without saying.
- **The page takes all the room under the bar.** Its versions, who can open it and what can be done with it are in the bar.
- **A page someone is reading never changes under them.** A newer version is offered as a button, and coming back to the artifact shows the latest.
- **Sharing says what it does where the switch is**: the project switch, then the public one, each with one line about who gets in. The project switch shows only where there are other people.
- **The apps draw the same place** (`macos/TinyHarness/Places/ArtifactsPlace.swift`). On an iPhone the versions are in the artifact's menu, since the bar has no room beside the title.

## Charts

`tiny chart` draws every chart the same way, for a picture and for the page that explores it (`public/chart.js` and `public/chart.css`).

- **In a chart the colors only tell series apart**, in a fixed order: blue, red, yellow, ink, then quieter ones. It is the one place where the primaries carry no other meaning, because the data is the subject. A chart with one series is blue.
- **Flat and square.** No gradients, rounded bars, shadows or frames. Hairlines mark the values, a darker one marks zero, and bars and areas always start there.
- **The title says what the chart shows**, and a ranking has its values beside its bars.
- **Explore stands in quiet words by Save.** The picture itself opens the same page.
- A picture is always drawn by day, since it travels. The page follows the device.

## Threads

A session's agent can start threads: sessions of their own that work at the same time. They are sessions, so they look like sessions.

- **A thread sits under its session in the list**, set in from a hairline, in the order the agent started them, so a row keeps its place while others work. Threads go one level deep.
- **The button at the end of the session's row counts its threads and folds them away.** The open thread always shows. A folded session shows what is unread or at work inside it.
- **In the conversation, threads the agent started in a row fold into one row of the steps card**, like calls to one MCP server. It opens to list each thread, and a thread opens from there. A thread the agent deleted keeps its row, marked with the trash can and set in `--ink-2`, and opens nothing; the list of sessions lets it go.
- **What an agent wrote to its thread is not blue.** Blue is the person, so that message is a block of `--fill`, and the line under it says who sent it. When the person writes in a thread, their message is blue as anywhere.
- **In a thread, the header reads its session, then its name**, and the session's name goes back to it.
- **The Mac app files threads the same way** (`Family` in `macos/Core/Listing.swift`), and remembers what is folded on that Mac. It notifies of a thread only when the person wrote in it last.

## What a session's row says

A row answers two questions, one at each end. The start says whether it is worth a look, with one mark or none. The end says where it came from and who can see it, in grey, and marks only what is not the usual case. An empty end is the person's own private session.

- **Working is a yellow triangle that tips onto its next side** (`.tip`, `Tip`). In a conversation the running shape changes from triangle to square to circle, and in a list that made a still glance read blue as unread. Here every frame is the same triangle.
- **Unread is a blue dot and a bolder name.** It is one state, and there is no second one for an agent that needs an answer: asking ends the turn, so the question is an answer nobody read. Failing is the same. The place of the mark is always kept, so a name never moves.
- **What turns unread is work the person asked for**, wherever they wrote last: a session, a thread, or a coworker's shared session. A run of their schedule counts. What a session's agent asks of a thread is quiet, because the thread reports to that session, and so is a question from Slack, which is answered there. Work that was stopped is quiet too.
- **Someone naming the person turns a session unread too**, at once, also while the agent works and also when it is muted: a coworker asked for them, not for the session. The mark is the same blue dot, and the row's tooltip and the Mac's notification say who it was.
- **What turns unread notifies, and nothing else does.** Opening a session reads it, and so does watching it end. Mark as Unread puts the dot back.
- **A notification says the news itself**, under the session's name: how the agent's answer begins, a workflow's question, why it failed, or what someone wrote to the person. A subtitle marks everything but an answer. "The agent finished" is only for work that ended without a word. The iPhone gets the same ones from the Worker, a few seconds later, so that work someone watches end on another device stays quiet. The Worker finds the words (`news()` in `src/session.ts`), so a session nobody opened on that Mac says as much as one that is open.
- **Mute keeps a session quiet** until it is unmuted, with a small crossed-out bell. It still shows when it works. On a run it mutes the schedule, since each run is a session of its own. Nothing missed comes back afterwards. Reading and muting are each person's own, also in a shared session.
- **A folded session speaks for its threads**, for an unread one before a working one. Unfolded, every row speaks for itself.
- **A row keeps its place.** People remember where a session is, so an answer, a reply or a mute never moves one, and a session that starts by itself waits until the pointer has left the list. When something unread is out of sight, the edge it lies beyond says how many there are and goes to the nearest.
- **A quiet week folds a session into Older**, at the end of its project. New work or an unread answer takes it out. Opening it does not, so no row leaves the pointer that chose it.

## What can be done with a session

- **A session's menu has the same actions in the same order as in the apps** (`SessionActions.swift`), from the header and on a right click in the sidebar or on a project's page. Change them together. The page has “Open in app” where the Mac has “Open in Browser”.
- **New session starts in the project the person is in**, with the project to change in the header. A project's page is already a new session in it, so from there New session starts one without a project, and the draft stays on the page. A project's name in the sidebar has a plus that starts one there, shown under the pointer and always on a touch screen. A right click on the name also shows the project.

## Where a session came from

Every session is listed in its project, in the order they started, whoever started it. A row never moves because someone replied to it or kept it.

- **A grey mark at the end of the row names the origin**: a calendar for a schedule's run, Slack's own mark for a Slack thread. The person's sessions have none, because theirs is the usual case. The mark is grey, since an origin is neither the person, the agent at work, nor something that acts.
- **Who can see it is last.** People mark one's own session that is shared with the project, and nothing marks a private one. No place is kept for a missing mark, so the last mark a row has is always at its end.
- **A coworker's session ends in their initial**, which also says it is shared, in a small grey circle (`.person-mark`, `PersonMark`). It is grey because blue is the person reading. Their shared sessions stand among one's own, in the same order. In a conversation, someone else's message is grey too, with their name under it.
- **A run also shows when it started**, because the runs of one schedule share a name: the time today, the date before that.
- **What goes by itself says so** in the row's tooltip and over the composer, beside Keep session.

## Sharing

- **Sharing shows only where it means something**: in a project with other people. A session can also be shared once someone is invited, because they read it as soon as they join. Alone in a project, nobody sees the words.
- **Private is the default and the switch is in plain sight.** Share sits in a session's header, with what it means under the switch. A schedule has the same switch on its card, in its sheet and in its form.
- **An invitation is asked once.** Choosing an account on an invitation’s sign-in page is the yes. Inside the app, the dialog says what people in a project share before they join.
- **People keeps who is still invited** in the same list, with an outlined initial and their link. The person reading is the blue circle, and everyone else is grey.
- **What someone can’t do is left out**, not greyed out, whether it takes the owner or an admin. A sheet that is then only for reading says in one line who can change it, and a card that waits for someone says who can answer it.
- **Every row in People ends in a role**, in one column. For an admin it opens a menu that says what each role can do and holds the way to take the person out, so rows carry no other buttons. Nobody changes their own role, and leaving is at the foot.
- **One line under the invite field** says what inviting does, then what happened or went wrong, so the list below never moves.

## Motion

Motion explains a change and stops. Use the curves in the tokens (`--ease`, `--ease-out`, `--spring`). Only new things animate: the person's message slides in from the right, new output rises, the welcome composes once. History drawn while a session loads appears whole, without entrances. The morphing shape and the blinking cursor are the only motion that loops, and only while a turn runs. The example workflow plays once, and again when the person asks. Everything respects `prefers-reduced-motion`. A loading state appears only when the wait is long enough to notice.

## The rest of the polish

Space and density. Be generous where people read and tight where they scan. Fold repeated things into one line that opens on demand, the way a run of MCP calls becomes one row. Leave out what everyone already knows, such as keyboard hints, and any label, border, or ornament that does not help someone understand what happened.

Stillness. Once something is on the page, it stays where it is until the person moves it. Nothing pops in piece by piece, jumps, flickers, or plays its entrance twice. Build what is coming out of sight and show it whole. When one thing replaces another, it takes exactly the same space. What the person just did shows at once, without waiting for the server.

The details. Text that turns into a field keeps its exact place. Focus rings are whole, never clipped. Truncation is deliberate. Empty, loading, failed, long, and narrow states get the same care as the common one. When you notice something slightly off, that is exactly what this project exists to fix.

## Where it lives in the code

- `public/style.css`: the tokens at the top, then base, controls, sign-in, documents, the app, the open session, the composer, menus, dialogs, schedules, workflows, and narrow screens, in that order.
- `public/index.html`: the page's markup and its icon sprite.
- `public/app.js` ties the page together: sign-in, the account, the session list, and the composer. The other modules each own one part:
  - `transcript.js` draws a session's events, with `markdown.js` for replies, `message.js` for what people sent, and `code.js` for the colors in code.
  - `mentions.js` decides who a message goes to, and `macos/Core/Mentions.swift` is its twin. Change them together.
  - `schedules.js` draws the calendar, a schedule and its runs, and the card of a proposed schedule.
  - `workflows.js` draws the list of workflows and one workflow’s page, `story.js` the example someone without one sees, `map.js` the map, `track.js` the row of it on a card, and `runs.js` the steps and questions in a run's conversation.
  - `connections.js` holds MCP servers, and those a project uses.
  - `emblem.js` draws a project's emblem, and `macos/Core/Emblem.swift` is its twin.
  - `icon.js` makes and draws the icon someone uploads, and `macos/Core/ProjectIcon.swift` is its twin.
  - `projects.js` draws the directory and a project's page, and holds project settings, Find, and a session's starting point.
  - `ready.js` holds the card of what a new session still needs.
  - `join.js` holds invitations, on the sign-in page and in the app.
  - `people.js` holds who is in a project and who is invited.
  - `tools.js` holds the tools a project installs, and the card of a proposed tool.
  - `plans.js` connects AI providers and shows each plan’s usage.
  - `live.js` shows a live app beside the conversation, and its card. The view in it is `preview.html` for an app on a Mac and `web.html` for a web app, which the apps load too.
  - `mac-app.js` decides whether a Mac can run the app the sidebar suggests.
  - `settings.js` holds Settings and moves between its pages, and `microphones.js` the microphone chosen there.
  - `shortcuts.js` lists the keyboard shortcuts. Add a new one there, and for the Mac in `macos/TinyHarness/Window/Shortcuts.swift`.
  - `ui.js` has the small shared pieces.
  - `api.js` talks to the Worker.
  - `state.js` holds what the page knows and chooses models and effort levels from the account’s catalog.
- `public/theme.js` applies Auto, Light, or Dark before the page paints. There are no other themes.
