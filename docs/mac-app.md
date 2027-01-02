# The Mac app's design

The Mac app is a Mac app first, with Bauhaus in the details. **macOS draws the window and everything that frames it; what we draw inside looks at home there, and is ours in its color, its shapes, and a few large words.** This document says where that line runs and why, so every change keeps it. `docs/design.md` records what the apps share with the web page: the colors, the shapes, and what they mean. The page took this look after the Mac, and `macos/AGENTS.md` says how to work on the code.

The first Mac app drew everything itself: its own title bar, sidebar, dialogs, menus, and buttons, each a copy of the page's CSS. Every one of those copies lacked something the Mac gives for free, such as a press state, arrow keys, a focus ring, a pointer that changes, or Esc. Fixing them one at a time never ended, and the app felt like a port. The rebuild gave those parts back to the system and kept our hand for the content, where it means something.

## What macOS draws

| Part | What it is | What follows from that |
|---|---|---|
| The window | A standard window with a unified toolbar | It drags, zooms, tiles, and goes full screen as any window does. The smallest it gets is 760 by 520 points. |
| The sidebar | `NavigationSplitView` with a source `List` | Selection, arrow keys, disclosure of threads, context menus, and the translucent material are the system's. |
| The toolbar | System toolbar items | Back and Forward, and each place's own items. New Session is the sidebar's first row, as on the page, and joins the toolbar beside Back and Forward only while the sidebar is hidden. The window's title is the name of what it shows, and the subtitle is where that is. |
| Sheets | A grouped `Form` of system controls in the system font | Return presses the confirming button and Esc closes. A sheet never grows past its window; its form scrolls instead. |
| Invitations | A section of the sidebar, above the sessions, with a small Join button on each row, and a sheet that asks | They wait where the person already looks. An invitation’s link opens the page, where the person signs in and joins. |
| Alerts | `NSAlert` attached to the window | Every question before something that cannot be undone, and every failure of something the person asked for. |
| Menus | The menu bar, context menus, and toolbar menus | Everything in the window is also in the menu bar, with its shortcut. |
| Popovers | The system popover | It places itself, points at its control, and closes on Esc or a click elsewhere. What is inside it is paper. |
| Settings | A Settings scene, opened with ⌘, | A sidebar of pages, as in System Settings: General, which has the appearance, the microphone, the quick prompt's shortcut, Open at Login, and the account, then AI Providers, Connections, Spending, and Invitations. The window keeps its size from page to page. The items for them in the app menu open the window at that page. The page has the same sidebar in a dialog. The iPhone shows the same settings in a sheet, where a row goes to its page and Back returns. |

Nothing in this table takes a custom font, color, corner, or button style. If a system control looks wrong next to the paper, the answer is not to restyle it.

The app's accent color is the person's blue, so the system's own selection, switches, and default buttons already speak the system: what the person chose is blue.

## What we draw

Each place in the window's main column is paper (`.onPaper()`): the session with its transcript and composer, the welcome, the projects directory, a project's page (which is a new session in it), the calendar, and the workflows with their maps. It was once cream paper with black rules, and beside the system's white sidebar it read as two apps in one window. What is on it now follows the system, and Bauhaus is in the details:

- **The ground is the window's white**, or its near-black at night. Cards and controls have the system's rounded corners and a hairline (`.card()`, `.framed()`), never a black edge.
- **The type is the system's.** Jost sets only the few large words that are ours: the welcome, a project's name, the month.
- **The person's message is their blue**, round but for the one square corner it is spoken from, and as wide as its words. `Core/Message.swift` reads what is formatted in it, and `MessageView` in `Design/Prose.swift` draws it.
- **What the agent did is one quiet line of words**, such as “4 commands”. Open it, and a shape heads each step (`Mark`): a black square is a command, a blue circle a call to a service the person connected, a yellow triangle a thread it set to work, and a red square a step that failed. A row of small shapes once stood before the words too, and only said the count a second time.
- **The working shape, the round blue Send, and the red square Stop** are as they are on the page.
- **Code is colored** in the same blue and red (`Core/CodeColors.swift`, and `public/code.js` on the page), and a quotation has a yellow rule.
- **One column, one pair of edges.** Replies, code, tables, steps, and the words in the composer all begin at one line, 660 points wide at most.
- **Say a thing once.** A message names its model and effort only when they differ from the message before.

Controls on paper are ours, and they are real buttons. Each takes a style from `macos/TinyHarness/Design/Controls.swift`, which gives it hover, a press that shows at once, and a disabled look. The system draws the keyboard's focus ring around them and offers them to VoiceOver, because they are `Button`s and `Toggle`s underneath.

Three marks of ours appear in the system's chrome, because each carries its meaning there: the mark that starts a session's row in the sidebar, the person's blue avatar at its foot, and the pictures of the services in Connections.

## Where the Mac differs from the page

These are decisions, not gaps. Do not "fix" them toward the page.

- **Dialogs are sheets**, and their headings are in title case, as the system's are. The page's are in sentence case.
- **A sheet's confirming button is the system's default button**, in the person's blue, which the page copies. Red stays on paper, for the one action of a place, such as Restore project on an archived project's page or Start schedule on a proposal.
- **Settings is a window, not a dialog, and never opens a sheet over a sheet.** Looking around is choosing a page, and a page shows all it has: a plan's usage and Disconnect are on AI Providers, not a level deeper, so the window needs no Back. One sheet is for a short task that is finished or cancelled, such as Connect Claude, here or from a session. A question before something that cannot be undone, such as Disconnect, is an alert.
- **A picture opens in a sheet**, whole and as large as the window allows (`Sheets/PictureSheet.swift`). A click or a pinch zooms, a drag moves it, and Done, Esc, or a click beside the sheet closes it. It is not Quick Look, whose panel is a window of its own and reads as another app. The iPhone keeps Quick Look, which opens inside the app there.
- **There are no toasts.** A failure is an alert, or a line in the sheet that is open. A success shows in the interface itself: the row appears, the switch moves. Archiving the open session is the one exception: it goes on to the next one, so that one offers Undo for eight seconds, at the top of a conversation or the bottom of a project’s page.
- **Find is the field at the top of the sidebar**, not a dialog. ⌘K puts the keyboard there, the list shows the matches as you type, Return opens the first, and the down arrow walks into them.
- **The composer's menus are paper inside the system's popover.** Their rows answer the pointer with the quiet fill, and a hairline divides them. A menu hangs from the start of its chip, so it stays still while a choice in it changes the chip's words.
- **The working shape has no edge.** In the sidebar it is its color alone, as everywhere else.
- **Moving a session is a menu**, as are its other actions, offered in the toolbar, on a right click, and in the Session menu.
- **Choosing a new session's project is a paper menu with a field**, the same in the toolbar and the quick prompt (`ProjectChoices` in `Session/Composer.swift`). The projects used last come first, and the one it starts on is the last used besides the chosen one, so ⌘P and Return switch to it. The list keeps its height and order while it is open. The iPhone keeps the system's menu.
- **The calendar's view, its project filter, and New Schedule are in the toolbar**, as in Calendar. The month's name and its arrows stay on the paper.
- **A live app stands beside the conversation**, with an edge the person can drag (`Session/PreviewBeside.swift`). It is not the system's inspector, which crashed the app when its edge was dragged. It opens by itself when the window is at least 1080 points wide. In a narrower one it is a sheet, which only the person opens. The view in it is the page's own (`preview.html`, or `web.html` for a web app), as with the Mac's desktop.
- **The transcript begins under the toolbar** and its words go out over 14 points there, so none stand behind the session's name.

## The quick prompt

⌃⇧Space opens a composer over any app, like Spotlight (`Window/QuickPrompt.swift`). It is for starting work without leaving what one is doing, so it holds only what a new session needs: the words, the model, and the project in place of the connections. It starts in the project used last: the one in the window, or that of the newest session the person started.

- **The app goes on when its window is closed**, or the shortcut would be gone too. The Dock, a notification, a link, and anything in the menus that needs the window bring it back. Open at Login, which is off until the person turns it on, starts the app without its window.
- **It takes the keyboard without bringing the app forward.** Esc, the shortcut, or a click elsewhere puts it away, and the person is where they were. Words left unsent are there the next time.
- **Sending opens the session in the window**, where a plan or a repository that still has to be connected is asked for, with the words kept in the composer.
- **Share screen sends a picture of the screen with the words**: the whole display the prompt is on, without the prompt and its menus. It is off each time the prompt opens, until the person turns it on with its chip or ⌃S. The picture is taken then, and is in the prompt before it is sent, so nobody sends a screen they haven't seen. Removing it turns the switch off. Its place is there from the first moment, so the words never move. macOS asks for Screen Recording the first time.
- **Its top stays where it opened.** New lines and the names after an @ grow it downward, and its menus open below it.
- **The shortcut is one of three, or off**, chosen in Settings. ⌃Space is not offered, because macOS uses it to switch keyboards.
- Only the Mac has it: a web page and an iPhone app can't answer a key while another app is in front.

## Text

What people and the agent wrote is set in the system font at 14 points: replies, messages, thoughts, table cells, and the composer. That is a point over the sidebar and the rest of the window, because a reply is read and a list is scanned. The size and its line heights are `Th.text`, `Th.textLine`, and `Th.messageLine` in `Design/Theme.swift`, and no view writes a size of its own for this text. Code is 12 points.

A text view must say how wide its words are, or a message is never narrower than the widest one allowed. `usedRect(for:)` does not say: it can answer with the whole container. `size(of:)` in `Design/Prose.swift` measures the lines.

The composer's placeholder stands on the line the typed text takes: both center their letters in a line of `Th.messageLine`, so the first letter typed does not move the line.

## The keyboard

A person can do everything without the pointer. These hold in every state:

- ⌃⇧Space opens the quick prompt over any app. ⌃S there shares the screen or stops sharing it.
- ⌘N starts a new session with the keyboard in the composer, in the project the window shows. ⌘P chooses another, there and in the quick prompt: type some of its name or use the arrows, then Return. The words stay, and the keyboard goes back to them. Return sends, and Shift-Return starts a new line. ⌘. stops a turn. ⌃⌘A archives the open session or thread, as in Mail.
- ⌘K finds. ⌘[ and ⌘] go back and forward. ⇧⌘P shows projects, ⇧⌘S shows schedules, ⇧⌘W shows workflows, and ⇧⌘A shows artifacts.
- ⌘/ shows every shortcut in a small window that floats over the app, so they can be tried while it is open (`Window/Shortcuts.swift`). The keyboard stays where it was, and ⌘/ closes it again. It is in the Help menu too. A new shortcut goes in it, and the page's in `public/shortcuts.js`.
- In the sidebar, the arrows walk the sessions and open each one passed, and Return goes on to write in the one selected.
- A sheet that has a field opens with the keyboard in it. Return confirms, and Esc closes.

Clicking a session puts the keyboard in the composer. Walking the list with the arrow keys keeps the keyboard in the sidebar.

## Widths

The window is designed at 1180 points wide and must hold together down to 760, with the sidebar open. The conversation's column is at most 660 points. Below 644 points of column, the calendar is the list, because a month cannot hold names there. Long names truncate at their end with the whole name in a tooltip.

## Performance

A session stays open for hours while others work beside it. The app must cost nothing while nothing on screen changes, and must not miss frames while the person scrolls or a reply is written. The first build of this app did neither, and nobody had measured it. Three decisions fixed it. Each number below is from a session of 150 events with 45 commands, and from the same session four times over, on a 60 Hz Mac.

- **Nothing redraws on a clock while a session works.** The working shape is a Core Animation layer whose animation is handed to the system once (`MorphView` in `Design/Marks.swift`). As a SwiftUI `TimelineView(.animation)`, every mark was drawn again on the main thread at each screen refresh for as long as any session ran: three marks took 6 to 7% of a core with the app idle, and macOS listed the app as using significant energy. They now take nothing that `top` can measure.
- **The transcript draws only the rows near the screen.** With every row alive, a frame of scrolling cost time in proportion to the whole session: 33% of a core for the session and 64% for the long one, which missed one frame in twenty. A row far off screen is discarded and comes back new, so what it remembers, such as a step the person opened, lives in the session's model. "Scrolling" below says how the Mac does this.
- **A reply being written costs what its new words cost.** The model shows the transcript new words 30 times a second however fast they arrive, the text view replaces only the end of its text, and the Markdown reader takes time in proportion to the reply's length. Before, each word set the whole reply again: a 600-word reply took a whole core while it streamed and missed 37% of frames, or 80% in the long session. It now takes 14% and misses about 5%, in either session.

When investigating a performance problem, `macos/check.sh perf` starts both apps with `TH_DEMO_FRAMES` set. `TinyHarness/FrameProbe.swift` writes, once a second, the frames shown, the frames missed, the longest gap between two frames, and the longest the main thread worked without rest. The check fails when either app misses more than a quarter of its frames while a reply is written or `s-long` scrolls. On a cloud Mac it can show a mistake of the size the three decisions above fixed and nothing smaller: the same build missed 8% of a streamed reply's frames in one run and 14% in the next.

One stall is known and open: about a second into a streamed reply, the main thread waits 60 to 100 ms for the GPU to take a layer's contents. It was measured on a virtual Mac, whose GPU is slow, and has not been measured on a real one. It comes in some runs and not in others, so one run says little: over nine runs of a 300-word reply, the same build missed between 7 and 26 frames of 600.

The iPhone app takes the same three decisions from the same files, each with its UIKit half: the working shape is the same layer in a `UIView`, the transcript is a `LazyVStack`, and its text view replaces only the end of its text (`Prose.set`). In `s-long` on a simulated iPhone 17 Pro, on the same virtual Mac, it missed no frame of 480 while idle, none of 600 with a turn at work and its shape on screen, none of 231 while a 300-word reply streamed, and 31 of 1980 (1.6%) across twelve fast swipes through the session. It has not been measured on a real iPhone, where a simulator's numbers do not carry over.

## Scrolling

Nothing on show moves unless the person moves it. The Mac's transcript is AppKit's own scroll view with a SwiftUI view for each row (`Session/TranscriptList.swift`), and not a `LazyVStack`. A lazy stack guesses the height of rows it has not drawn, and on macOS 26 it moves the reader when it finds out. Measured with `TH_DEMO_SCROLL`, on `s-long`:

| | `LazyVStack` | `TranscriptList` |
|---|---|---|
| Scrolling up through the session, 90 turns of the wheel | 13 jumps, up to 470 points | none |
| Opening every step, then scrolling | went blank at 18,445 of 23,001 points and stayed so | none |

The list holds one row, the one across the top of the view, and lays out the others around it (`Core/RowLayout.swift`), so a wrong guess moves only the scroll bar. While the app is idle it measures the rows it has not drawn. At the end of a session it holds the end instead, until the person scrolls up or opens something. Sending a message returns to the end. Pulled past an end by a trackpad, the list is left to AppKit until it springs back.

Tables, code, and opened outputs scroll too, inside the rows. SwiftUI's scroll views keep every wheel event that reaches them, even those they have no use for, so the transcript used to stop dead when one came under the pointer. `TranscriptScroll` therefore takes the events first and gives each movement to one view from start to finish. Up and down is the transcript's, except over a tall output that has more to show that way. Sideways is the wide block's under the pointer.

Text can move the list too. When the window or a column has been resized, AppKit scrolls every text view to its selection, also one that has none, and the transcript left its end for that. `ProseTextView` refuses it, and measures itself again when SwiftUI settled on the height of an earlier width.

The iPhone keeps its `LazyVStack`. The jumps were reported and measured on the Mac only.

## The iPhone

The iPhone app draws the line in the same place, with the same files: every place and every sheet is the Mac's view, built for both. **iOS draws what frames the paper, and we draw the paper.**

| Part | What it is | What follows from that |
|---|---|---|
| The list of sessions | The first screen, the system's grouped `List` | It is the Mac's sidebar, with New Session in the bar: Projects, Schedules, Workflows and Artifacts, then each project's sessions, runs and Slack threads included, with their threads folded under them, then Archived, collapsed. Find is the system's search field. Pulling down refreshes, a long press offers a session's actions, and a swipe offers Archive or, in Archived, Restore and Delete. |
| Places | Screens pushed on a `NavigationStack` | A session, the calendar, the projects, and one project, whose page is a new session in it. The bar's back button and the swipe from the edge are the system's. The bar's title is the name of what the screen shows, and the subtitle is where that is. |
| Sheets | The system's sheet over a grouped `Form` | The bar holds Cancel and the confirming button, and a third button such as Delete is in the bar at the foot. The heading opens the form, where a long name wraps whole. |
| Alerts | The system's alert | Every question and every failure, as on the Mac. Renaming a session asks for the name in one. |
| Menus | Context menus and bar menus | The account's menu hangs from the person's avatar in the list's bar. The composer's menus are paper inside the system's popover, as on the Mac. |

The marks of ours in that chrome are the Mac's: the morphing shape on a session at work, and the person's blue avatar.

On paper the iPhone follows the page's rules for narrow screens (`public/style.css`): a 16-point margin, large headings a size smaller, the welcome's poster at 0.72, sign-in as a band of poster over the way in, and a calendar that is always the list. The band's paper runs up under the clock, and its shapes start below the clock.

Three things on paper are sized for the iPhone and not taken from the page or the Mac. Each is a token in `Design/Theme.swift`, so no place or sheet knows which device it is on.

- **What people read is 16 points**, a point under the 17 of the lists and sheets the system draws around it. Its lines are 24 points apart in a reply and 22 in a message and the composer. Code is 13 points.
- **What a finger acts on is 44 points tall**: a step's row, a row of a menu, and a row of a list on paper (`Th.row`, `Th.listRow`). A chip under the composer and a button that is only a mark are 36 (`Th.chip`).
- **A server's details go under its row in Connections**, a fact to a line at the row's whole width. Beside the buttons, a phone's line broke them in the middle.

Where the iPhone differs from the Mac, by decision:

- **Return starts a new line, and the round button sends.** That is what Return does in every app that writes messages on an iPhone. With a keyboard attached, Return sends and Shift-Return starts a line.
- **Opening a session leaves the keyboard away**, so the conversation has the whole screen. A new session opens with the keyboard up, because the person asked to write. When the keyboard comes up under a reader at the end of a conversation, the end stays in view above the composer.
- **The bar over a conversation or a project is paper**, and words are cut at its edge, as under the Mac's toolbar. The iPhone's own bar is glass, and the words behind the session's name showed through it.
- **There is no Back and Forward.** The stack of screens is the history.
- **A row of calls or threads names only the service or “Threads”.** What was called is one tap away, in the open step.
- **Its notifications come from the Worker, through Apple**, because iOS suspends the app in the background. They say what the Mac's say, about the same sessions (`src/push.ts`). iOS asks to allow them with the person's first message, and only if the deployment can send them. A tap opens the session. None shows while the app is in front, where the list says it, and one goes away once its session was read on any device.
- **A live app is a sheet** that only Close puts away, because swipes belong to the app in it.
- **It does not update itself.** TestFlight does.
- **It is for the iPhone, held upright.** An iPad would want the Mac's split view.
