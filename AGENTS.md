# Product

- Cloud Sessions must work from a browser or phone without a local checkout, terminal or toolchain. Run setup and verification in the cloud. When a person needs to sign in or approve access, give them a browser or in-app action. Keep credentials out of chat.

- Design for everyday engineering work on private repositories, including production services and credentials. Keep checkout, write access and secret use explicit. When reviewing a risk, describe the actual permissions and propose a control that preserves the workflow. See [Working with private repositories and production services](README.md#working-with-private-repositories-and-production-services).
- Make every feature available on web, Mac, and iPhone with every supported model from Claude, OpenAI, and Gemini. Limit a feature to a surface or model only when the feature itself requires it. Explain the constraint and keep the exception as narrow as possible.
- People sign in with Google or GitHub and connect their own subscription through the provider's stock CLI. Use the plan they chose for the session. Do not replace it with API keys or any other pay-per-token setup. For Claude Pro and Max, follow Anthropic's terms for hosted Claude Code: run the stock CLI, offer no Claude sign-in of our own, and send a plan's token only to Anthropic.

## Upgrades and migrations

- Ship the complete workflow on web, Mac and iPhone. Migrate existing data and settings automatically. People should be able to use the new feature immediately, without an import prompt or a setup step to finish the upgrade.
- Give each setting one source of truth. Preserve existing choices and permissions. Retire the old read and write paths when the migration finishes. Clearing the new list must never reactivate a fallback or restore a removed grant. Older clients must use the same rules.
- Keep deployment commands, environment variable names and recovery procedures in operator documentation. In the app, explain what happened and what the person can do. Ask for a decision only when the outcome genuinely requires their choice.
- Test a fresh install and an upgrade with existing data. Repeat the upgrade after changing or clearing a setting and verify the change survives a restart. Check that an interrupted migration can resume safely.

# Design

tiny-harness has to be a delightful tool. Hold everything a person sees here, the page in `public/` and every word the harness shows them, to the standard of the best software you have used: simple, professional, and immaculate in its use of color, space, density, and motion. Polish is the product here. A change that works but looks or feels rough is not finished.

## What we care about

Function first, and Bauhaus in the details. The page looks at home beside the Mac and iPhone apps: a white or near-black ground, the system's type, rounded corners, hairlines, and soft shadows only under what floats. Jost sets only a few large words. What is ours is the three primaries as three shapes that each mean one thing. The blue circle is the person, the yellow triangle is the agent at work, and the red square acts, stops, or fails. Everything else is black on white, or white on near-black at night. A primary that does not carry its meaning is noise, so decide what a new thing means before you give it a color. It should be slim, charming, and a little playful, and still a dense professional tool. Read `docs/design.md` before you change anything people see: it records the system, its signature moments, and the rules for extending it. Every color, size, shadow, and easing comes from the tokens at the top of `public/style.css`, so the page reads as one hand in light and dark alike.

Space and density. Be generous where people read and tight where they scan. Fold repeated things into one line that opens on demand, the way a run of MCP calls becomes one row. Leave out what everyone already knows, such as keyboard hints, and any label, border, or ornament that does not help someone understand what happened.

Stillness. Once something is on the page, it stays where it is until the person moves it. Nothing pops in piece by piece, jumps, flickers, or plays its entrance twice. Build what is coming out of sight and show it whole. When one thing replaces another, it takes exactly the same space. What the person just did shows at once, without waiting for the server.

Motion. Motion explains a change and then gets out of the way: short, soft, and on the curves the stylesheet already defines. Only new things animate. A loading state appears only when the wait is long enough to notice.

The details. Text that turns into a field keeps its exact place. Focus rings are whole, never clipped. Truncation is deliberate. Empty, loading, failed, long, and narrow states get the same care as the common one. When you notice something slightly off, that is exactly what this project exists to fix.

Look at the states you changed. Check both themes for color changes and narrow widths for layout changes.

The Mac and iPhone apps share views in `macos/`. See `macos/AGENTS.md` for the native development loop and `docs/mac-app.md` for their design.

# Development

- Exercise the feature while you build it. Use the smallest check that would catch a mistake in the changed behavior. For example, `node --test test/schedules.test.ts` checks scheduling without starting a browser or a Mac.
- `npm run demo` serves the web page with saved sessions, no sign-in and no network. It runs the real Worker, so don't write a stand-in server. It prints an address for each person: one with everything, a coworker in the same project, a new account, and signed out. Messages with "slow", "fail" and "long reply" show those states. Open it with Playwright. The Mac and iPhone apps have their own demo (`macos/AGENTS.md`).
- Try UI changes in the app during development. Keep regression tests at the logic layer so the suite runs in seconds. The full test suite is `npm test` and `macos/check.sh`. Benchmarks are for performance investigations only.
- Fix failures caused by your change. Report unrelated problems separately rather than turning the task into a second investigation.

# Shipping

- “Ship it” means take the change through a PR, merge and verify the affected releases. Commit on a feature branch, push it, and open or update a PR to `main`. Review the diff yourself, including release inputs, then use `gh pr merge --auto --squash --match-head-commit "$(git rev-parse HEAD)"`. If the PR falls behind, use `gh pr update-branch` and follow the new checks. Never bypass rules or push to `main`.
- GitHub releases every affected surface on merge. If the user wants only part of a release, split the PR before merging. Never run `wrangler deploy` or upload a build from a session to ship a PR.
- Follow checks on the PR and releases on the squash commit. Say “merged” while a release is pending and “live” only for a successful release job. Fix failures you caused. Docs and test-only changes need no release. See `docs/releases.md` for setup and recovery.
- Shipping speed is a requirement. Changes to CI or deployment must not slow down PR checks or releases. Follow `docs/releases.md` to compare timings and fix regressions without weakening checks or branch protection.
- Worker secrets are separate from code and safe to change from any checkout: `npm run sign-in`, `npm run oauth-app`, `npx wrangler secret put`.

# Inspecting sessions

A link to a session, `https://tiny-harness.ivo-elbert1.workers.dev/s/<id>`, is enough to find out what happened in it. For one of the user's own sessions, start with `tiny sessions history <id>`, which has the messages without tool logs. For tool logs, machine state or another account's session, use the operator API with the key in `$TINY_HARNESS_OPERATOR_KEY`, sent as `Authorization: Bearer`:

- `GET /ops/sessions`: every account's sessions, the most recently used first.
- `GET /ops/sessions/<id>`: its account, title, turn, machine, saved snapshot, and the problems its Durable Object hit since it last started.
- `GET /ops/sessions/<id>/events?after=<seq>&limit=<n>`: its stored log, exactly what the page replays, up to 1000 events per request.
- `POST /ops/sessions/<id>/shell` with `{"command", "timeoutMs"}`: runs a command as root in `/workspace` of its machine. Private CLI homes and logins are separate from this workspace. A stopped machine starts from its snapshot, and is stopped again unsaved after 10 minutes unless a turn runs, so reading changes nothing. Change files there only when the user asks you to.

The README lists [every operator route](README.md#operator-api), including those that change access or delete accounts. Use those only when the user asks.

The Worker's logs are in Workers Observability, which `$HARNESS_CF_API_TOKEN` can query.
