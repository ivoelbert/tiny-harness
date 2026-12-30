# Velocity

Velocity is what we value most in how we work here. The number to lower is the time from someone's request to the change being live in their hands. A bad version that is live for a minute and rolled back costs less than making every change wait.

- **Ship by default.** A request to fix, change or build something is also the request to ship it. Do it, merge it, then show what changed, with pictures if it can be seen. Don't stop to ask whether to ship. If the person says "undo", merge a revert. A question gets an answer, not a PR.
- **Ask first only when a mistake can't be undone**: a change that deletes or rewrites people's data, touches billing, or widens who has access to what. Also ask when the request leaves a real product choice open and guessing wrong would waste the work.
- **Don't write tests by default.** Most changes here need none, and a PR without tests is normal. Write one only for money, access, secrets, account deletion or stored data, where a mistake is expensive and nobody would see it. One test that fails for the mistake you fear is enough. Never add tests for wording, layout, markup, what the types already guarantee, or a bug only because you just fixed it.
- **Delete tests that slow us down.** A flaky test now rolls back good code: fix its cause in minutes or delete it. When a correct change breaks a test outside that short list, delete it unless the repair is a line or two.
- **Look once, then ship.** Open what you changed on the web and in one native app. The Mac and iPhone share almost all their views, so look at both only when the change is in one app's frame or depends on the size of the screen. When it works, stop checking.
- **Add no gates.** No required checks, reviews, approvals or checklists before a merge. When something slips through, make it quicker to notice or undo. If a rule in these files slows work more than it helps, remove it in your PR and say so.

This is about waiting and ceremony. It doesn't lower the bar for what people see, which the Design section sets. Ship the good version now and the next improvement in its own PR.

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

Look at the state you changed. Check the other theme only for color changes and a narrow width only for layout changes.

The Mac and iPhone apps share views in `macos/`. See `macos/AGENTS.md` for the native development loop and `docs/mac-app.md` for their design.

# Development

- Exercise the feature while you build it, with the smallest check that would catch a mistake in what you changed. For example, `node --test test/schedules.test.ts` checks scheduling in a second. You don't need to run the full suite: GitHub does after the merge.
- `npm run demo` serves the web page with saved sessions, no sign-in and no network. It runs the real Worker, so don't write a stand-in server. It prints an address for each person: one with everything, a coworker in the same project, a new account, and signed out. Messages with "slow", "fail" and "long reply" show those states. Open it with Playwright. The Mac and iPhone apps have their own demo (`macos/AGENTS.md`).
- No test launches an app or a browser. Benchmarks run only after a merge that changed how the transcript draws or scrolls.
- Fix failures caused by your change. Report unrelated problems separately rather than turning the task into a second investigation.

# Shipping

- Commit on a feature branch, push it, open a PR to `main`, read the diff once and merge right away with `gh pr merge --squash --match-head-commit "$(git rev-parse HEAD)"`. Nothing runs on the PR and nobody has to approve it. It is there as the record of the change and the way to undo it. Never push to `main`.
- GitHub releases every affected surface on merge. A web release first checks for a few seconds that the code compiles, starts and keeps stored data. The full tests run once it is live, and if they fail GitHub puts the previous version back and opens a revert PR. Mac and iPhone releases can't be rolled back, only followed by a new build. See `docs/releases.md`.
- After merging, start one job with `.github/released.sh COMMIT` (the squash commit), wake on it and end your turn. It ends when the web and Mac releases do, and fails if one failed. Say “merged” until then and “live” only after it succeeds. Never wait for the iPhone: Apple can take half an hour. Say it’s on its way there and finish. Tiny posts each release, the iPhone’s included, and each problem to #topic-tiny. Docs and test-only changes need no release.
- If the run fails because of your change, merge a fix if it takes minutes, and close the revert PR. Otherwise merge the revert. Don't leave `main` broken: the next release ships everything on it.
- Never run `wrangler deploy` or upload a build from a session to ship a PR.
- Worker secrets are separate from code and safe to change from any checkout: `npm run sign-in`, `npm run oauth-app`, `npx wrangler secret put`.

# Inspecting sessions

A link to a session, `https://tiny-harness.ivo-elbert1.workers.dev/s/<id>`, is enough to find out what happened in it. For one of the user's own sessions, start with `tiny sessions history <id>`, which has the messages without tool logs. For tool logs, machine state or another account's session, use the operator API with the key in `$TINY_HARNESS_OPERATOR_KEY`, sent as `Authorization: Bearer`:

- `GET /ops/sessions`: every account's sessions, the most recently used first.
- `GET /ops/sessions/<id>`: its account, title, turn, machine, saved snapshot, and the problems its Durable Object hit since it last started.
- `GET /ops/sessions/<id>/events?after=<seq>&limit=<n>`: its stored log, exactly what the page replays, up to 1000 events per request.
- `POST /ops/sessions/<id>/shell` with `{"command", "timeoutMs"}`: runs a command as root in `/workspace` of its machine. Private CLI homes and logins are separate from this workspace. A stopped machine starts from its snapshot, and is stopped again unsaved after 10 minutes unless a turn runs, so reading changes nothing. Change files there only when the user asks you to.

The README lists [every operator route](README.md#operator-api), including those that change access or delete accounts. Use those only when the user asks.

The Worker's logs are in Workers Observability. Query them through the project's Cloudflare connection: `tiny mcp call cloudflare execute`, with a `POST` to `/accounts/${accountId}/workers/observability/telemetry/query`.
