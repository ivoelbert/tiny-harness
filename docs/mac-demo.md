# The Mac and iPhone demo

`macos/AGENTS.md` shows how to build and start it. Run the commands here in `macos/`.

These environment variables put the demo in any state without clicking to it:

- `TH_DEMO_STATE`: `signed-out`, `no-claude`, `no-github`, `claude-ended`, `empty` (an account with nothing in it), `invited` (two invitations wait), `joined` (a project just joined), `team` (other people in two projects), `team,developer` (the first project is someone else's, and the person is a developer in it), `marks` (unread and muted sessions, and older ones), `team,mention` (Max named the person in `s-max`), `team,answered` (the person named Max in `s-changelog` before he joined), `tools` (the first project has tools, and `s-tools` proposes two), `approval` (`s-approval` waits for an answer before an email is sent), `schedule-deletion` (`s-delete` proposes deleting a schedule), or `flows` (sessions workflows made: `s-propose` proposes one, `s-flow` asks a question, `s-checks` had agents side by side, and `s-stuck` stopped halfway), separated by commas.
- `TH_DEMO_OPEN`: a session id from `Fixtures/sessions.json`, such as `s-flaky` (every kind of item, with threads), `s-long` (349 events, for scrolling and performance), or `s-long-title`.
- `TH_DEMO_PLACE`: `schedules`, `workflows`, `workflow` (`TH_DEMO_WORKFLOW` is its number in `Fixtures/workflows.json`, and `TH_DEMO_RUN=1` shows its last run on the map), `projects`, `project`, `artifacts`, `artifact` (the one `TH_DEMO_ARTIFACT` names from `Fixtures/artifacts.json`), or `joined` (a new session in the project `joined` adds).
- `TH_DEMO_SHEET`: `claude`, `preferences` (Settings), `plans`, `billing`, and `invitations` (its pages, which the Mac opens in its Settings window), `settings`, `connections`, `project-connections`, `tools`, `project`, `new-project`, `people`, `join`, `schedule`, or `new-schedule`.
- `TH_DEMO_UNFOLD=1` opens each run of steps, and `TH_DEMO_SAY` sends a message, such as `slow`.
- `TH_DEMO_APPEARANCE`: `light` or `dark`. On the Mac, `TH_DEMO_WINDOW` is a size such as `760x620`, `TH_DEMO_UPDATE=1` offers an update, `TH_DEMO_QUICK=1` opens the quick prompt, and `TH_DEMO_LOGIN=1` starts without the window, as at login. On the iPhone, `TH_DEMO_NOTIFY=1` asks to allow notifications, and then `xcrun simctl push booted dev.tinyharness.ios FILE` shows one, where the file holds `{"aps": {"alert": {"title": "…", "body": "…"}}, "session": "s-flaky"}`. `TH_DEMO_NEW` starts in a new session, in the project whose id it holds; started this way with the simulator set to dark, the bar over it stays light, which a new session reached by a tap does not do.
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
