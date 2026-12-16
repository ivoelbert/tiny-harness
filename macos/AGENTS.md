# The Mac app

`macos/` is the native Mac client, and the iPhone app will be built on its `Core/`. It needs macOS 26 and Xcode 26. Read `docs/mac-app.md` before you change anything a person sees: it says what the Mac draws, what we draw, and why. The root AGENTS.md's Design section applies here in full.

## Where things live

- `Core/` is everything that is not a view: the Worker's API, the models, and the rules. It imports no AppKit and no SwiftUI, because the iPhone app shares it, and `check.sh` typechecks it against the iPhone SDK. When Core needs something from the platform, such as an alert or opening a URL, add a closure to `Core/Platform.swift` and set it in `Launch.platform()`.
- `TinyHarness/` is the Mac's views: `Design/` (tokens, control styles, shapes, prose), `Window/` (the split view, sidebar, sign-in), `Session/`, `Sheets/`, and `Places/` (projects and the calendar).
- `Fixtures/` holds the demo's saved answers. `CoreTests/` and `UITests/` are the tests.
- Xcode picks up new files in these folders by itself. Two files in one target cannot share a file name, even in different folders.

## Who draws what

Every view is one of two kinds, and the kinds do not mix.

- **Chrome is the Mac's own**: the window, toolbar, sidebar `List`, sheets (`SheetPage` with a grouped `Form`), alerts (`app.report`, `Platform.confirm`), menus, popovers, and the Settings window. Use system controls there with no custom style, font, or color. Sheet buttons are `.toolbar` items with `.confirmationAction`, `.cancellationAction`, and `.destructiveAction`, which gives them Return, Esc, and their places.
- **Paper is ours**: everything inside a place's `.onPaper()`, which is the transcript, composer, welcome, project pages, and calendar. Every button on paper takes a style from `Design/Controls.swift` (`.paper(kind)`, `.mark`, `.chip`, `.row`, `.menuRow`, `.paperLink`, `.lift`, `.floating`), and every switch takes `.toggleStyle(.paper)`. Those styles answer hover, press, and disabled in one place, and because they style a real `Button` or `Toggle`, the system draws the keyboard's focus ring and VoiceOver reads them.

When paper needs a control the styles do not cover, add a style to `Design/Controls.swift`, built on `ControlStyle` so it has all three states. Do not write `.buttonStyle(.plain)` with hover drawn by hand, and do not make something that acts out of `onTapGesture`: both lose the press state, the focus ring, and VoiceOver, which is how the app this one replaced came to feel like a port.

Colors, sizes, and fonts come from `Design/Theme.swift` (`Th`, `Fonts`). What people and the agent wrote is set at `Th.text` with the line heights beside it, never at a size written in a view; `docs/mac-app.md`, "Text", says why it is the system's 13 points and not the page's 15. Failures are an alert (`app.report`) or a `SheetError` in the open sheet, and a success shows in the interface itself. There are no toasts.

## What SwiftUI gets wrong on macOS 26

Each of these cost a debugging session. They were checked on macOS 26.3.

- Menus, context menus, and `.commands` are drawn outside the window's views, so `@Environment` objects are missing there and reading one crashes. Pass the model in, as `SessionActions(app:row:)` does.
- In a `List` with a selection, `.tag` goes after `.badge` and `.help`. Before them, the row draws but cannot be selected.
- `.onSubmit(of: .search)` never fires for a `.searchable` field placed in the sidebar. `FindField` in `Window/Sidebar.swift` holds an `NSSearchField` for that reason.
- A view created in the same update as a focus request does not see the request. Resign the old first responder instead, and let the new view take the keyboard when it enters the window, as `ComposerText` does.
- `.accessibilityIdentifier` on a stack replaces the identifiers of the views inside it. Set identifiers on the control itself.
- Bars above and below a list are `.safeAreaBar`, not `.safeAreaInset`, or rows show through them.

When SwiftUI cannot do what the Mac does, wrap the AppKit control (`NSSearchField`, `NSTextView`) in an `NSViewRepresentable`. Do not rebuild the control from shapes and gestures.

## Keeping it fast

`docs/mac-app.md`, "Performance", has the measurements behind these rules.

- A shape that moves for as long as a session works is a Core Animation layer with a repeating animation, as `MorphView` in `Design/Marks.swift` is. A `TimelineView(.animation)` redraws on the main thread at every screen refresh, which is fine for a spinner shown for a second and drains the battery for a mark shown for an hour.
- The transcript is a `LazyVStack`, so a row far off screen is discarded and its `@State` with it. Anything a row must remember goes in `SessionModel`, as `unfolded` does. Keep `Item` and what it holds `Equatable`, so a row whose item did not change is not drawn again.
- Never put `.animation(_:value:)` or `.scrollTargetLayout()` on the transcript's `ScrollView` or its stack. A lazy stack places rows as they come near, an animation there animates that placement, and the layout then never comes to rest: the app hung at 100% CPU when a session loaded. Animate the one view that changes, as the "Scroll to the newest" button does.
- To move the transcript by an exact distance, use `Reading.scroll(by:)` in `Session/Transcript.swift`. `ScrollPosition.scrollTo(y:)` is off by the toolbar's height and moves again at the next layout.
- Run all of `UITests/SessionTests` after a change to the transcript, not only the test for what you changed. The hang above showed only when one test followed another.
- Text that changes many times a second changes `SessionModel` at most 30 times a second, as `write(_:)` does for `live`. `ProseText` replaces only the end of its text, so appending to a text is cheap and replacing its start is not.
- After a change to `Session/Transcript.swift`, `Design/Prose.swift`, `Design/Marks.swift`, or the parts of `SessionModel` they read, measure scrolling and a streamed reply in `s-long` before and after, and report both numbers. The commands are under "Run it and look at it".

## Run it and look at it

The demo is a stand-in for the Worker inside debug builds (`Core/Demo.swift`). It answers from `Fixtures/`, keeps changes in memory, and starts the same way every time, so nothing needs a sign-in or the network.

```sh
cd macos
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath /tmp/th-build \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build
open -n /tmp/th-build/Build/Products/Debug/tiny-harness.app --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_OPEN=s-flaky
```

These environment variables put the demo in any state without clicking to it:

- `TH_DEMO_STATE`: `signed-out`, `no-claude`, `claude-ended`, or `empty` (an account with nothing in it), separated by commas.
- `TH_DEMO_OPEN`: a session id from `Fixtures/sessions.json`, such as `s-flaky` (every kind of item, with threads), `s-long` (349 events, for scrolling and performance), or `s-long-title`.
- `TH_DEMO_PLACE`: `schedules`, `projects`, or `project`.
- `TH_DEMO_SHEET`: `claude`, `settings`, `connections`, `project-connections`, `project`, `new-project`, `schedule`, or `new-schedule`.
- `TH_DEMO_APPEARANCE`: `light` or `dark`. `TH_DEMO_WINDOW`: a size such as `760x620`. `TH_DEMO_UPDATE=1` offers an update.
- `TH_DEMO_FRAMES=1` prints a line a second to stderr such as `frames 1797425000 shown 58 missed 2 worst 34ms busiest 21ms`: the frames shown and missed, the longest gap between two frames, and the longest the main thread worked without rest.
- A message that contains "slow" runs until stopped, "fail" ends in an error, and "no branch" is refused like a missing branch, and "delete thread" has the agent delete the session's finished threads. The Claude code "wrong" is refused.

To measure, build with the optimizer on, because a plain debug build is several times slower than what people run and the demo exists only in debug builds. Scroll the transcript or send a long message (the demo writes it back word by word, about 80 words a second), then add up the `frames` lines. Compare CPU with `top -pid`. When frames are missed, `sample <pid> 5` shows where the main thread spent its time.

```sh
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath /tmp/th-opt \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule ENABLE_TESTABILITY=NO build
open -n /tmp/th-opt/Build/Products/Debug/tiny-harness.app --stderr /tmp/app.log \
  --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_OPEN=s-long --env TH_DEMO_FRAMES=1
```

After a change people can see, take screenshots (`screencapture -x -C`) and look at them in light and dark, at 1180 and 760 points wide, and in the empty and failed states. In an Amp orb, start a Mac satellite with the image `macos-26` and `sync_paths: ["macos"]`. A fresh satellite cannot take screenshots or run UI tests until the agent's process is allowed to: insert `kTCCServiceScreenCapture`, `kTCCServiceAccessibility`, and `kTCCServicePostEvent` for `/opt/namespace/vmguest` into `/Library/Application Support/com.apple.TCC/TCC.db` with `sudo sqlite3`, then `sudo killall tccd`.

## Tests

- `macos/check.sh` typechecks Core for the iPhone and runs `CoreTests`. It takes under a minute. Run it after any change to Core.
- `macos/check.sh ui` also runs `UITests`, which click and type in the real app on the demo. It takes about five minutes and needs a Mac whose screen can be driven. Run it before you push anything under `macos/`.

A rule or a state change belongs in `CoreTests`, tested through `AppModel` on the demo (`TestApp.make()`). What only a window has belongs in `UITests`: a click, a key, where the keyboard goes, a sheet opening and closing.

**A screenshot shows how a view looks. Only a click shows that it works.** The sidebar's Schedules row looked right in every screenshot and ignored every click until a UI test clicked it. So when you add or fix something a person clicks or types into, add a UI test that does the same, and watch it fail before your fix where you can.

In UI tests, use the helpers in `UITests/Support.swift`: `titled()` because the window's title carries its subtitle, and `toolbar()` because the toolbar draws each button twice. The test runner is sandboxed and cannot write files; to see what the app exposes, `print(app.debugDescription)` and read the xcodebuild log.

## Shipping

A push to `main` that touches `macos/` publishes a release, and every installed app updates itself to it within four hours. Ship only finished work that passed `macos/check.sh ui`, following the root AGENTS.md's Shipping section. `.github/workflows/mac.yml` runs `macos/check.sh` before it packages, so a failing unit test stops the release; it does not run the UI tests.
