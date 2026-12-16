# The Mac app and the iPhone app

`macos/` holds the native Mac client and the iPhone app, which is the same places and sheets in the iPhone's own navigation. Both need Xcode 26; the Mac app runs on macOS 26 and the iPhone app on iOS 26. Read `docs/mac-app.md` before you change anything a person sees: it says what the Mac draws, what we draw, and why. The root AGENTS.md's Design section applies here in full.

## Where things live

- `Core/` is everything that is not a view: the Worker's API, the models, and the rules. It imports no AppKit, no UIKit, and no SwiftUI, because both apps build it. When Core needs something from the platform, such as an alert or opening a URL, add a closure to `Core/Platform.swift` and set it in each app's `Launch.platform()`.
- `TinyHarness/` is the views: `Design/` (tokens, control styles, shapes, prose), `Window/` (the split view, sidebar, sign-in), `Session/`, `Sheets/`, and `Places/` (projects and the calendar). The iPhone app builds all of it except the Mac's frame: `TinyHarnessApp.swift`, `Updater.swift`, `Window/MainWindow.swift`, and `Window/Sidebar.swift`, which the project file lists as the `Phone` target's exceptions. So a change to any other file here is a change to both apps.
- `Phone/` is the iPhone's frame: `PhoneApp.swift` (the stack of screens, the alerts, and what Core asks of the iPhone) and `Home.swift` (the list of sessions).
- `Fixtures/` holds the demo's saved answers. `CoreTests/`, `UITests/` (the Mac), and `PhoneUITests/` (the iPhone) are the tests.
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
- To move the transcript by an exact distance, use `Reading.scroll(by:)` in `Session/Transcript.swift`, which reaches the system's own scroll view through `ScrollReach` (`Design/Controls.swift`). `ScrollPosition.scrollTo(y:)` is off by the toolbar's height and moves again at the next layout.
- Run all of `UITests/SessionTests` after a change to the transcript, not only the test for what you changed. The hang above showed only when one test followed another.
- Text that changes many times a second changes `SessionModel` at most 30 times a second, as `write(_:)` does for `live`. `ProseText` replaces only the end of its text, so appending to a text is cheap and replacing its start is not.
- After a change to how `Session/Transcript.swift`, `Design/Prose.swift`, `Design/Marks.swift`, or the parts of `SessionModel` they read lay out, draw, or update, run `macos/check.sh perf` once and report the four lines it prints. It fails when either app misses more than a quarter of its frames while a reply is written or `s-long` scrolls, which is what a real mistake costs: the transcript missed 37 to 80% before it was lazy. A change that moves code or ports it to the other platform needs no measurement.
- Do not compare two builds' frames by hand on a cloud Mac. The same build missed 8% in one run and 14% in the next, and 27 runs could not tell a build from `main`. When `check.sh perf` passes, a smaller difference is not measurable there; say so and go on.

## One set of views, two platforms

A place or a sheet is written once and must read well in a window 1180 points wide and on a phone 393 points wide. Keep `#if os(macOS)` out of places and sheets. What differs lives in a few helpers, and a view picks one:

- `Th.phone` and `Th.gutter` (`Design/Theme.swift`) for the sizes the page changes on narrow screens: the paper's margin, the large headings, the welcome's poster.
- `Th.text`, `Th.textLine`, `Th.messageLine`, `Th.code`, and `Th.codeLine` for what people read, which is 13 points on the Mac and 16 on the iPhone, and `Th.row`, `Th.listRow`, and `Th.chip` for the height of what acts, which is 44 points under a finger. A view that writes `34` for a row's height is right on one of the two.
- `NativeColor`, `NativeFont`, `NativeImage`, `Th.Native`, `Fonts.native`, and `Clipboard` for what the text views take. `ProseText` and `ComposerText` are an `NSTextView` on the Mac and a `UITextView` on the iPhone behind one name.
- In `Design/Controls.swift`: `.barless()`, `.paperBar()`, `.sheetLink()`, `.pointingHand()`, `.focusShape()`, `.dismissingKeyboard()`, and `ScrollReach`.
- In `Sheets/SheetParts.swift`: `SheetStack` around every sheet, also one opened over another; `SheetField` for a text field of a form; `.typedExactly()` for a field a machine reads; and the placement `.sheetAside` for a sheet's third button.
- `ViewThatFits` when a row of controls should stack on a phone, as a project's page does.

The iPhone has no window to move around in, so its stack of screens follows the model. Anything that goes somewhere calls `app.open`, `app.show`, or `app.showSchedules`, each of which counts in `AppModel.moves`, and `Shell.pushed` in `Phone/PhoneApp.swift` puts the model's place on top. Do not push a screen any other way, and do not use `NavigationLink`.

What the iPhone gets wrong, each checked on iOS 26.1:

- `.popover(arrowEdge:)` names the popover's edge on the iPhone and the control's on the Mac. With the Mac's value, a menu over the composer is squeezed under its chip. Use `.chipMenu`.
- A `Form` row with several buttons acts as one button unless they are borderless, which `SheetPage` makes them.
- A `TextField` in a `Form` shows its name only while it is empty. `SheetField` keeps the name beside it.
- A sheet's title between two bar buttons is cut short, so `SheetPage` sets the heading at the top of the form.
- A `Button` in a `List` draws its words in the tint. A row that goes somewhere sets its own color (`GoRow` in `Phone/Home.swift`).
- `UITextView` forgets its typing attributes whenever its text is set. `ComposerText` dresses the text again after each change.
- A view that ignores the safe area reads its insets as zero. Sign-in's `GeometryReader` stays inside the safe area to learn the height of the clock, and what it holds runs out to the edges.
- The bar is glass, and words that scroll behind it show through. A place whose words pass under the bar takes `.paperBar()`.
- The keyboard takes room from the transcript without moving it, which leaves the end of a conversation under the composer. `TranscriptView` returns a reader who was at the end to the end when its height changes.
- `xcodebuild test` runs `PhoneUITests` in a simulator of its own, not the one `simctl` booted, so `simctl ui booted appearance dark` does not reach it. Pass `-destination "platform=iOS Simulator,id=<the booted one's id>"` to test in that one.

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
- `TH_DEMO_APPEARANCE`: `light` or `dark`. On the Mac, `TH_DEMO_WINDOW` is a size such as `760x620`, and `TH_DEMO_UPDATE=1` offers an update. On the iPhone, `TH_DEMO_NEW` starts in a new session, in the project whose id it holds; started this way with the simulator set to dark, the bar over it stays light, which a new session reached by a tap does not do.
- `TH_DEMO_FRAMES=1` prints a line a second to stderr such as `frames 1797425000 shown 58 missed 2 worst 34ms busiest 21ms`: the frames shown and missed, the longest gap between two frames, and the longest the main thread worked without rest. A path, such as `TH_DEMO_FRAMES=/tmp/frames.log`, writes the lines to that file, which is how to read them from the iPhone app in a simulator.
- A message that contains "slow" runs until stopped, "fail" ends in an error, and "no branch" is refused like a missing branch, and "delete thread" has the agent delete the session's finished threads. "long reply" is answered with about 450 words, which take six seconds to write. The Claude code "wrong" is refused.

`macos/check.sh perf` measures both apps: it builds them with the optimizer on, has `UITests/PerfTests` and `PhoneUITests/PhonePerfTests` send "long reply" and scroll `s-long`, and adds up the `frames` lines between the marks they print. When it fails, look by hand: build with the optimizer on as below, because a plain debug build is several times slower than what people run and the demo exists only in debug builds, then `sample <pid> 5` shows where the main thread spent its time and `top -pid` what the app costs.

```sh
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath /tmp/th-opt \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule ENABLE_TESTABILITY=NO build
open -n /tmp/th-opt/Build/Products/Debug/tiny-harness.app --stderr /tmp/app.log \
  --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_OPEN=s-long --env TH_DEMO_FRAMES=1
```

After a change people can see, take pictures and look at them in light and dark, at 1180 and 760 points wide, and in the empty and failed states. `macos/shots.sh mac session connections` saves the Mac's window in those states of the demo, in light and dark, to `/tmp/th-shots`; `WINDOW=760x620` narrows the window, and no names means every state it knows. `macos/shots.sh phone` does the same in the simulator. In an Amp orb, start a Mac satellite with the image `macos-26` and `sync_paths: ["macos"]`, then run `macos/setup.sh` once: a fresh satellite cannot take pictures or run UI tests until that allows the agent's process to, and it starts the simulator.

The iPhone app runs on the same demo in a simulator, which reads the Mac's files. `simctl` hands a variable to the app when its name starts with `SIMCTL_CHILD_`:

```sh
cd macos
xcodebuild -project TinyHarness.xcodeproj -scheme Phone -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/th-phone \
  CODE_SIGNING_ALLOWED=NO build
xcrun simctl boot <an iPhone from `xcrun simctl list devices available`>
xcrun simctl install booted /tmp/th-phone/Build/Products/Debug-iphonesimulator/tiny-harness.app
SIMCTL_CHILD_TH_DEMO="$PWD/Fixtures" SIMCTL_CHILD_TH_DEMO_OPEN=s-flaky xcrun simctl launch booted dev.tinyharness.ios
xcrun simctl io booted screenshot /tmp/phone.png
```

After a change to a shared view, look at it on both: the Mac's window and the iPhone's screen, in light and dark. A state that needs a tap, such as an open menu or the keyboard, is easiest to reach from a temporary UI test that saves `XCUIScreen.main.screenshot()`.

## Tests

- `macos/check.sh` builds the iPhone app and runs `CoreTests`. It takes a few minutes. Run it after any change to Core.
- `macos/check.sh ui` also runs `UITests`, which click and type in the real Mac app on the demo. It takes about five minutes and needs a Mac whose screen can be driven. Run it before you push anything under `macos/`.
- `macos/check.sh phone` runs `PhoneUITests`, which tap and type in the iPhone app in a simulator. It takes about four minutes. Run it before you push a change to `Phone/` or to any view both apps build.
- `macos/check.sh perf` counts the frames both apps miss, in about four minutes. "Keeping it fast" says when to run it.
- Run these one after another. The Mac's tests need the keyboard, and a simulator running beside them takes it: side by side, a Mac test that typed a name failed.

A rule or a state change belongs in `CoreTests`, tested through `AppModel` on the demo (`TestApp.make()`). What only a window has belongs in `UITests`: a click, a key, where the keyboard goes, a sheet opening and closing.

**A screenshot shows how a view looks. Only a click shows that it works.** The sidebar's Schedules row looked right in every screenshot and ignored every click until a UI test clicked it. So when you add or fix something a person clicks or types into, add a UI test that does the same, and watch it fail before your fix where you can.

In UI tests, use the helpers in `UITests/Support.swift`: `titled()` because the window's title carries its subtitle, and `toolbar()` because the toolbar draws each button twice. On the iPhone (`PhoneUITests/PhoneSupport.swift`), a row's label goes on to say everything the row shows, so find it with `button()`, which matches how the label starts. The test runner is sandboxed and cannot write files; to see what the app exposes, `print(app.debugDescription)` and read the xcodebuild log.

## Shipping

A push to `main` that touches `macos/` publishes a release, and every installed app updates itself to it within four hours. Markdown files, `shots.sh`, and `setup.sh` are not the app: a push that changes only those publishes nothing and needs no UI tests. Ship only finished work that passed `macos/check.sh ui`, following the root AGENTS.md's Shipping section. `.github/workflows/mac.yml` runs `macos/check.sh` before it packages, so a failing unit test or an iPhone app that does not build stops the release; it does not run either app's UI tests.

The iPhone app reaches people through TestFlight, and nothing in CI uploads it. Its bundle ID is `dev.tinyharness.ios`. A build is an archive of the `Phone` scheme, uploaded to App Store Connect with a build number larger than the last one's. Archive it with `CODE_SIGNING_ALLOWED=NO` and let `xcodebuild -exportArchive` sign it: a signed archive wants a development profile, which Apple refuses while the team has no registered device. Upload only when the user asks for a build.
