# Cloud Macs for sessions

The working copy and the agent stay on Cloudflare. For Xcode, Simulator and other Apple work, the session starts a disposable [Namespace Mac](https://namespace.so/docs/platform/instances/quickstart). Your own computer can stay off.

## Enable cloud Macs for invited accounts

Setting `NAMESPACE_TOKEN` makes Macs available with Claude, ChatGPT and Gemini on the web, Mac and iPhone. Each account chooses which projects can use them. On upgrade, the old `MAC_USER_ID` setting no longer limits availability. Review invitations, the [shared spending limit](spending.md), [Namespace terms](https://namespace.so/terms) and Apple licensing before rollout.

1. Use a dedicated Namespace workspace. The Worker can run commands on every machine in it. Sign in with [`nsc`](https://namespace.so/docs/reference/cli/installation) and check `nsc workspace concurrency` for a macOS slot with 6 vCPUs and 14 GiB in the US region. The image selector is `macos.version=26.x`. The two-account pilot needs two simultaneous slots.
2. Give the Worker a scoped token. From the repository root, with `jq` installed:

   ```sh
   nsc token create --name "tiny-harness-$(date +%s)" --expires_in 720h --output token \
     --grant '{"resource_type":"instance","resource_id":"*","actions":["create","destroy","exec","get","refresh","wait"]}' \
     --grant '{"resource_type":"ingress","resource_id":"*","actions":["access"]}' \
     | jq -er '.bearer_token' | npx wrangler secret put NAMESPACE_TOKEN
   ```

   Rotate before 30 days by repeating the command, then revoke the previous token in Namespace. The separate `ingress` grant lets the Worker connect to the desktop. No workspace listing, SSH or registry access is needed.
3. Ask the agent to check the Xcode version in a project session. Choose **Enable and continue** on the Mac access card. You can also enable **Allow a cloud Mac** in project settings ahead of time. Open **Mac** in the session toolbar to use the desktop. Closing the viewer disconnects it. **Stop Mac** destroys the machine, including anything you saved only there.

Once you enable access, interactive sessions, scheduled runs and their threads can each start a separate Mac in their original project. Each Mac uses a Namespace concurrency slot and is billed separately. Open the thread to view or stop its Mac. Stopping the parent’s Mac leaves the threads’ Macs running.

Only an interactive parent session can request access. Scheduled runs and threads can use a Mac only if the project already allows it. Slack sessions, their threads and history readers cannot use one. Turning off project access blocks new commands and stops each running Mac on its next session alarm. Stop running Macs before removing the Namespace token.

## What the agent can do

- `tiny mac request` asks for access without uploading files or starting a Mac. A blocked `tiny mac run` also shows the card. Only a signed-in admin of the named project can approve it, so a developer’s agent gets no card and says to ask an admin. **Dismiss** keeps access off and suppresses further requests that turn.
- `tiny mac run 'command'` starts the Mac on demand. Before each command, it mirrors `/workspace` to `~/workspace` and runs zsh there in the logged-in user's desktop session. XCTest needs that session to reach the test manager. Edit files on Linux. A file deleted on Linux goes from the mirror at the next sync, and a changed one is replaced. What the Mac made there stays until it stops (`UNPACK` in `src/mac.ts`), so installed packages, Pods and a development server that reads them outlast the next command. Keep derived data and build outputs in `/tmp`.
- Sync includes tracked files and nonignored new files, up to 32 MiB compressed. It skips symlinks, Git metadata, `.amp`, `.env`, `.env.*` and `node_modules`. Namespace receives those project files and commands. Keep credentials out of them. This integration does not install signing material or forward provider or project environment variables.
- One command runs at a time. For long builds use `tiny job start` and `tiny job wait` from Linux. A command can take up to 30 minutes. It returns the last 100,000 bytes of each output stream and the exit status. If it takes longer, it is stopped and exits with 124, and the Mac stays.
- The command runs on the Mac by itself while `tiny` asks for its result, in requests of about 20 seconds, because Namespace drops a request that takes about two minutes. A failed upload, a lost answer or a deploy doesn't stop the Mac or its builds. If `tiny` is killed, the command keeps running, and the next one is refused until it ends or you run `tiny mac stop`.
- `tiny mac get /tmp/shot.png shot.png` copies a file up to 4 MiB back to Linux without another sync. Omit the destination to write the bytes to stdout.
- `tiny mac preview PATH` installs, launches and shows an app that was built on the Mac. `tiny mac preview --app 'NAME'` shows a Mac app that is already running, and `tiny mac preview` alone the booted simulator. The next section says how they work.
- `tiny mac stop` ends the Mac immediately. A later `tiny mac run` starts fresh.

## Live previews

This is for iPhone and Mac apps. A web app opens the same way [from the workspace](web-preview.md), without a Mac.

The agent builds an app with `tiny mac run`, then runs `tiny mac preview PATH`. Once there is a picture, a card appears in the conversation (`harness.preview`), and where there is room the app opens beside it. A session shows one app at a time, and only its owner can open it.

- **Any framework works, because each ends in an `.app`.** `PATH` is that bundle, a folder that holds one, or the program a Swift package builds, which gets a bundle of its own so that it has menus and a keyboard. `OPEN` in `src/macPreview.ts` runs on the Mac as an ordinary command. It reads the bundle to tell an iPhone app from a Mac app, and says so when the build is for a real iPhone. How to build stays the agent's work: `tiny mac --help` has the lines for the usual tools.
- **The simulator** is one that is already on, or else the first iPhone with the system the app was built for, or the nearest one that meets its minimum. An app for the iPad alone gets an iPad. `--device` takes a name or UDID. When an app moves to another simulator, the one it leaves is turned off once the new preview starts.
- **After an edit** the same two commands launch the new build in the preview that is open. An app that quits within five seconds is reported with what it printed instead of being shown.
- **When the Mac stops**, builds and preview go with it. The same two commands bring both back.
- **Hot reload** needs the framework's development server running on the Mac in the background. `tiny mac run true` then sends an edit.
- **The Mac dials out.** A small program there (`src/macPreview.ts`) connects to `/preview/<session>` on the harness with a random key that is good for that preview only. Nothing on the Mac listens beyond its own loopback, and the Namespace token needs no new grant. The session's object passes pictures one way and input the other (`Relay` in `src/preview.ts`) and stores neither.
- **An iPhone app** is streamed and touched through [serve-sim](https://github.com/EvanBacon/serve-sim), installed from npm at a fixed version without its install scripts. iOS 27 ignores the keys a Mac sends to a simulator, so typing goes through a virtual keyboard inside it. Xcode 27's Device Hub takes a simulator's input for itself. If it was open, the command closes it. With a path it then launches the app, and without one it asks the agent to do that.
- **A Mac app** is its largest window with the menus and sheets over it, captured by a small Swift program compiled on the Mac. It moves the window to the right edge of the screen, so that menus open over it, and hides the Dock. What reaches past the window's left or bottom edge is cut off; the whole desktop shows it.
- **The pictures are H.264**, decoded by the browser or the app's web view (`public/preview.js`). A viewer whose connection can't keep up skips pictures until the next whole one, so what it sees is never old. The stream rests while nobody watches.
- **Someone who watches keeps the Mac awake** as long as they used the preview in the last 15 minutes. After that the usual five idle minutes apply.
- A simulator can't be turned to landscape from the preview.

Use Xcode 26 or 27. It was built on Xcode 27.3 with iOS 27.3.

## Ownership and cleanup

`MacEgress` routes `tiny mac` commands to the calling session. The Worker fixes the machine shape, API hosts, deadline and [workload permissions](https://namespace.so/docs/platform/instances/permissions). An empty permissions list would grant defaults including the ability to create instances. Instead, the Worker requests only `get` on a fresh unused instance ID, verifies that exact grant with `DescribeInstance`, and destroys the machine on mismatch before uploading files.

The Session stores the lease separately from the Linux snapshot. It reports startup, readiness and shutdown on the event stream. The desktop uses the same authenticated viewer on all three clients. It gets temporary VNC credentials for that Mac only. The Worker supplies the Namespace token upstream when opening the WebSocket. The session relays the desktop traffic and closes both connections on stop or revocation, even when Namespace needs another attempt to destroy the Mac. `npm ci` bundles noVNC locally.

Namespace bills separately from Cloudflare. A running command or a visible, connected desktop keeps the Mac awake. The Session stops it after five idle minutes or on archive, and retries failed stops. Namespace also enforces a one-hour deadline that the Session renews while needed. If a Worker loses the creation response before saving an instance ID, cleanup stays pending until that deadline. Check Mac charges in the Namespace workspace. The shared limit counts only Cloudflare charges. A spending pause stops Mac work along with other paid work. Stop and cleanup remain available at the limit.

## Live pilot check

Sign in to two invited accounts and enable a project in each. Run both Macs at once, sync distinct test files and fetch a different screenshot from each. Compare the desktops, then stop one Mac and check the other still responds. Restart the first Mac and revoke that account during active work. Confirm the desktop disconnects, Namespace releases its slot and the other account can still run commands. Repeat with a thread and an idle session. Stop the remaining Macs and check usage in Namespace. Record results without credentials, screenshots or project data.
