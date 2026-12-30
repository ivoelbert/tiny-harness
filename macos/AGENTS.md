# The Mac app and the iPhone app

`macos/` holds the native Mac client and the iPhone app, which is the same places and sheets in the iPhone's own navigation. GitHub builds the iPhone app with Xcode 27, which App Store Connect requires from April 2027, and the Mac app with Xcode 26. They run on iOS 26 and macOS 26 or later. Read `docs/mac-app.md` before you change anything a person sees: it says what the Mac draws, what we draw, and why. The root AGENTS.md's Design section applies here in full.

## Where things live

- `Core/` is everything that is not a view: the Worker's API, the models, and the rules. It imports no AppKit, no UIKit, and no SwiftUI, because both apps build it. When Core needs something from the platform, such as an alert or opening a URL, add a closure to `Core/Platform.swift` and set it in each app's `Launch.platform()`.
- `TinyHarness/` is the views: `Design/` (tokens, control styles, shapes, prose), `Window/` (the split view, sidebar, sign-in), `Session/`, `Sheets/`, and `Places/` (projects, the calendar and artifacts). The iPhone app builds all of it except the Mac's frame: `TinyHarnessApp.swift`, `Updater.swift`, `Window/MainWindow.swift`, and `Window/Sidebar.swift`, which the project file lists as the `Phone` target's exceptions. So a change to any other file here is a change to both apps.
- `Phone/` is the iPhone's frame: `PhoneApp.swift` (the stack of screens, the alerts, and what Core asks of the iPhone) and `Home.swift` (the list of sessions).
- `Fixtures/` holds the demo's saved answers. `CoreTests/` covers both apps. `UITests/` and `PhoneUITests/` hold only the frame-rate benchmarks.
- Xcode picks up new files in these folders by itself. Two files in one target cannot share a file name, even in different folders.

## Who draws what

Every view is one of two kinds, and the kinds do not mix.

- **Chrome is the Mac's own**: the window, toolbar, sidebar `List`, sheets (`SheetPage` with a grouped `Form`), alerts (`app.report`, `Platform.confirm`), menus, popovers, and the Settings window. Use system controls there with no custom style, font, or color. Sheet buttons are `.toolbar` items with `.confirmationAction`, `.cancellationAction`, and `.destructiveAction`, which gives them Return, Esc, and their places.
- **Paper is ours**: everything inside a place's `.onPaper()`, which is the transcript, composer, welcome, project pages, calendar, and artifacts. Every button on paper takes a style from `Design/Controls.swift` (`.paper(kind)`, `.mark`, `.chip`, `.row`, `.menuRow`, `.paperLink`, `.floating`), and every switch takes `.toggleStyle(.paper)`. Those styles answer hover, press, and disabled in one place, and because they style a real `Button` or `Toggle`, the system draws the keyboard's focus ring and VoiceOver reads them.

When paper needs a control the styles do not cover, add a style to `Design/Controls.swift`, built on `ControlStyle` so it has all three states. Do not write `.buttonStyle(.plain)` with hover drawn by hand, and do not make something that acts out of `onTapGesture`: both lose the press state, the focus ring, and VoiceOver, which is how the app this one replaced came to feel like a port.

Colors, sizes, and fonts come from `Design/Theme.swift` (`Th`, `Fonts`). What people and the agent wrote is set at `Th.text` with the line heights beside it, never at a size written in a view; `docs/mac-app.md`, "Text", says why it is 14 points. Failures are an alert (`app.report`) or a `SheetError` in the open sheet, and a success shows in the interface itself. There are no toasts.

## What SwiftUI gets wrong on macOS 26

Each of these cost a debugging session. They were checked on macOS 26.3.

- Menus, context menus, and `.commands` are drawn outside the window's views, so `@Environment` objects are missing there and reading one crashes. Pass the model in, as `SessionActions(app:row:)` does.
- In a `List` with a selection, `.tag` goes after `.badge`, `.help`, and what watches the row, such as `.onGeometryChange` with `.onDisappear`. Before them, the row draws but cannot be selected.
- `.onSubmit(of: .search)` never fires for a `.searchable` field placed in the sidebar. `FindField` in `Window/Sidebar.swift` holds an `NSSearchField` for that reason.
- A view created in the same update as a focus request does not see the request. Resign the old first responder instead, and let the new view take the keyboard when it enters the window, as `ComposerText` does.
- `.accessibilityIdentifier` on a stack replaces the identifiers of the views inside it. Set identifiers on the control itself.
- A `Settings` scene centers its title as for a row of tabs and ignores `.windowToolbarStyle`. `SidebarWindow` in `TinyHarnessApp.swift` gives it the frame of a window with a sidebar. The toolbar's background draws a line under the name whatever `.scrollEdgeEffectStyle` says, so a page shows it only once it has scrolled. `dismiss()` in a page of that window closes the window.
- `.listRowBackground(.clear)` does nothing in a grouped `Form`. Put what should have no box in a section's footer or a `.safeAreaBar`.
- Bars above and below a list are `.safeAreaBar`, not `.safeAreaInset`, or rows show through them.

When SwiftUI cannot do what the Mac does, wrap the AppKit control (`NSSearchField`, `NSTextView`) in an `NSViewRepresentable`. Do not rebuild the control from shapes and gestures.

## Keeping it fast

`docs/mac-app.md`, "Performance", has the measurements behind these rules.

- A shape that moves for as long as a session works is a Core Animation layer with a repeating animation, as `MorphView` in `Design/Marks.swift` is. A `TimelineView(.animation)` redraws on the main thread at every screen refresh, which is fine for a spinner shown for a second and drains the battery for a mark shown for an hour.
- A transcript's row far off screen is discarded and its `@State` with it. Anything a row must remember goes in `SessionModel`, as `unfolded` does. Keep `Item` and what it holds `Equatable`, so a row whose item did not change is not drawn again.
- On the Mac the rows stand in `TranscriptList`, which holds the row being read and lays out the others around it (`docs/mac-app.md`, "Scrolling"). After a change to it or to what a row draws, run the probe: start the demo with `TH_DEMO_SCROLL=/tmp/scroll.log` and read the lines that begin with `==`. Start the app's binary itself, not with `open`, from the shell `setup.sh` ran in: the probe also posts real wheel events with the pointer over tables, code, and outputs, and needs that shell's permission. It turns the wheel, swipes as a trackpad does, streams replies, resizes, and opens steps for a few minutes, and counts every jump, blank view, and row whose height is not its content's. All should be 0; one misfit while following a reply is the probe looking between two layouts.
- (iPhone) Never put `.animation(_:value:)` or `.scrollTargetLayout()` on the transcript's `ScrollView` or its stack. A lazy stack places rows as they come near, an animation there animates that placement, and the layout then never comes to rest: the app hung at 100% CPU when a session loaded. Animate the one view that changes, as the "Scroll to the newest" button does.
- (iPhone) To move the transcript by an exact distance, use `Reading.scroll(by:)` in `Session/Transcript.swift`, which reaches the system's own scroll view through `ScrollReach` (`Design/Controls.swift`). `ScrollPosition.scrollTo(y:)` is off by the toolbar's height and moves again at the next layout.
- Text that changes many times a second changes `SessionModel` at most 30 times a second, as `write(_:)` does for `live`. `ProseText` replaces only the end of its text, so appending to a text is cheap and replacing its start is not.

## One set of views, two platforms

A place or a sheet is written once and must read well in a window 1180 points wide and on a phone 393 points wide. Keep `#if os(macOS)` out of places and sheets. What differs lives in a few helpers, and a view picks one:

- `Th.phone` and `Th.gutter` (`Design/Theme.swift`) for the sizes the page changes on narrow screens: the paper's margin, the large headings, the welcome's poster.
- `Th.text`, `Th.textLine`, `Th.messageLine`, `Th.code`, and `Th.codeLine` for what people read, which is 14 points on the Mac and 16 on the iPhone, and `Th.row`, `Th.listRow`, and `Th.chip` for the height of what acts, which is 44 points under a finger. A view that writes `34` for a row's height is right on one of the two.
- `NativeColor`, `NativeFont`, `NativeImage`, `Th.Native`, `Fonts.native`, and `Clipboard` for what the text views take. `ProseText` and `ComposerText` are an `NSTextView` on the Mac and a `UITextView` on the iPhone behind one name.
- In `Design/Controls.swift`: `.barless()`, `.paperBar()`, `.sheetLink()`, `.pointingHand()`, `.focusShape()`, `.dismissingKeyboard()`, and `ScrollReach`.
- In `Sheets/SheetParts.swift`: `SheetStack` around every sheet, also one opened over another; `.sheetBar` and `PageActions` for content that is a sheet in one place and a page of Settings in another (`isPage`), which has no Done or Cancel; `SheetField` for a text field of a form; `.typedExactly()` for a field a machine reads; and the placement `.sheetAside` for a sheet's third button.
- `ViewThatFits` when a row of controls should stack on a phone, as a project's page does.

The iPhone has no window to move around in, so its stack of screens follows the model. Anything that goes somewhere calls `app.open`, `app.show`, `app.showSchedules`, `app.showWorkflow`, or `app.showArtifact`, each of which counts in `AppModel.moves`, and `Shell.pushed` in `Phone/PhoneApp.swift` puts the model's place on top. Do not push a screen any other way, and do not use `NavigationLink`. Pages inside a sheet are the exception: a row there is a `NavigationLink(value:)` with a `Sheet`, and `.leadsToPages()` shows it.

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

## Run it and look at it

The demo is a stand-in for the Worker inside debug builds (`Core/Demo.swift`). It answers from `Fixtures/`, keeps changes in memory, and starts the same way every time, so nothing needs a sign-in or the network.

```sh
cd macos
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath /tmp/th-build \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build
open -n /tmp/th-build/Build/Products/Debug/tiny-harness.app --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_OPEN=s-flaky
```

These environment variables put the demo in any state without clicking to it:

- `TH_DEMO_STATE`: `signed-out`, `no-claude`, `no-github`, `claude-ended`, `empty` (an account with nothing in it), `invited` (two invitations wait), `joined` (a project just joined), `team` (other people in two projects), `team,developer` (the first project is someone else's, and the person is a developer in it), `marks` (unread and muted sessions, and older ones), `team,mention` (Max named the person in `s-max`), `team,answered` (the person named Max in `s-changelog` before he joined), `tools` (the first project has tools, and `s-tools` proposes two), `schedule-deletion` (`s-delete` proposes deleting a schedule), or `flows` (sessions workflows made: `s-propose` proposes one, `s-flow` asks a question, `s-checks` had agents side by side, and `s-stuck` stopped halfway), separated by commas.
- `TH_DEMO_OPEN`: a session id from `Fixtures/sessions.json`, such as `s-flaky` (every kind of item, with threads), `s-long` (349 events, for scrolling and performance), or `s-long-title`.
- `TH_DEMO_PLACE`: `schedules`, `workflows`, `workflow` (`TH_DEMO_WORKFLOW` is its number in `Fixtures/workflows.json`, and `TH_DEMO_RUN=1` shows its last run on the map), `projects`, `project`, `artifacts`, `artifact` (the one `TH_DEMO_ARTIFACT` names from `Fixtures/artifacts.json`), or `joined` (a new session in the project `joined` adds).
- `TH_DEMO_SHEET`: `claude`, `preferences` (Settings), `plans`, `billing`, and `invitations` (its pages, which the Mac opens in its Settings window), `settings`, `connections`, `project-connections`, `tools`, `project`, `new-project`, `people`, `join`, `schedule`, or `new-schedule`.
- `TH_DEMO_UNFOLD=1` opens each run of steps, and `TH_DEMO_SAY` sends a message, such as `slow`.
- `TH_DEMO_APPEARANCE`: `light` or `dark`. On the Mac, `TH_DEMO_WINDOW` is a size such as `760x620`, and `TH_DEMO_UPDATE=1` offers an update. On the iPhone, `TH_DEMO_NEW` starts in a new session, in the project whose id it holds; started this way with the simulator set to dark, the bar over it stays light, which a new session reached by a tap does not do.
- `TH_DEMO_FRAMES=1` prints a line a second to stderr such as `frames 1797425000 shown 58 missed 2 worst 34ms busiest 21ms`: the frames shown and missed, the longest gap between two frames, and the longest the main thread worked without rest. A path, such as `TH_DEMO_FRAMES=/tmp/frames.log`, writes the lines to that file, which is how to read them from the iPhone app in a simulator.
- A message that contains "slow" runs until stopped, "fail" ends in an error, and "no branch" is refused like a missing branch, "delete thread" has the agent delete the session's finished threads, "publish" has it publish an artifact or its next version, and "notify" has its answer name Max, whom the `team` state adds. "long reply" is answered with about 450 words, which take six seconds to write. Use `claude-refused` to simulate a rejected sign-in.

`macos/check.sh perf` measures both apps: it builds them with the optimizer on, has `UITests/PerfTests` and `PhoneUITests/PhonePerfTests` send "long reply" and scroll `s-long`, and adds up the `frames` lines between the marks they print. When it fails, look by hand: build with the optimizer on as below, because a plain debug build is several times slower than what people run and the demo exists only in debug builds, then `sample <pid> 5` shows where the main thread spent its time and `top -pid` what the app costs.

```sh
xcodebuild -project TinyHarness.xcodeproj -scheme TinyHarness -derivedDataPath /tmp/th-opt \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
  SWIFT_OPTIMIZATION_LEVEL=-O SWIFT_COMPILATION_MODE=wholemodule ENABLE_TESTABILITY=NO build
open -n /tmp/th-opt/Build/Products/Debug/tiny-harness.app --stderr /tmp/app.log \
  --env TH_DEMO="$PWD/Fixtures" --env TH_DEMO_OPEN=s-long --env TH_DEMO_FRAMES=1
```

In an Amp orb use a `macos-26` satellite with `sync_paths: ["macos"]`. For screenshots or frame-rate benchmarks, run `macos/setup.sh mac` once for Mac only, or `macos/setup.sh` to also boot the iPhone simulator. No setup is needed for builds or Core tests.

Name just the states you changed: `macos/shots.sh mac session` or `macos/shots.sh phone connections` saves both themes to `/tmp/th-shots`. `WINDOW=760x620` narrows the Mac window. Omitting state names captures the entire demo.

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

## Tests

The root AGENTS.md says when a change needs a test, and most don't. GitHub runs the whole suite after a merge.

- `macos/check.sh` runs the native suite on Mac without building the apps or starting a simulator. To check one flow, pass `-only-testing:CoreTests/AppTests/testScheduledRunsStayTogetherUntilAReplyMovesOneToItsProject`.
- Test shared rules through `AppModel` with `TestApp.make()`. It uses the demo without simulated network and typing delays. Check layout and interaction in one app on the demo, and in the other only when the change depends on the platform or the size of the screen. Keep app launches out of the test suite.
- After merging a change to how the transcript draws or scrolls, run `macos/check.sh perf mac` or `macos/check.sh perf phone`, and fix or revert a real regression. Never hold a PR for it. Small differences between cloud runs are noise.

## Shipping

Follow the root shipping instructions. Shared changes need both the Mac disk image and a TestFlight build for the internal Team group. GitHub first compiles both when it releases them after the merge, and a build that fails publishes nothing. It publishes them independently. A Mac frame change needs only the disk image. A `Phone/` change needs only TestFlight. Don't wait for TestFlight in either case.
