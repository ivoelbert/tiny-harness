# Shipping a change

Open a PR to `main` and squash-merge it right away. Nothing runs on the PR and nobody has to approve it. Everything happens on the merge, in **Release**:

| Change | Released to | Tested meanwhile |
| --- | --- | --- |
| Web, Worker, container inputs | Cloudflare. Images are rebuilt only if their inputs changed since the live commit. | Node tests |
| Shared Core or Xcode project file | Mac disk image and TestFlight | Core tests |
| Shared views | Mac disk image and TestFlight | |
| Mac frame or packaging | Mac disk image | |
| Phone frame | TestFlight | |
| Tests or fixtures | | The tests they belong to |
| Documentation | | |

The [selector](../.github/changes.mjs) reads the Phone target's exclusions from Xcode. When the release automation itself changes, the merge also checks access to Cloudflare or App Store Connect without publishing an unchanged app. Releases run independently. Each destination finishes its current release before starting another, except that iPhone builds only upload one at a time and wait for Apple side by side. GitHub can replace a pending run with a newer one that includes the same changes.

## When a release is bad

**On the web, GitHub undoes it.** One job in [`deploy.yml`](../.github/workflows/deploy.yml) does it all, so merges can't get in each other's way:

1. Before the deploy, `npm run check` and `npm run gate` run side by side, for a few seconds. They check that the code compiles, the server starts and stored data survives an upgrade. The gate picks tests by name: `web demo`, `upgrad`, `legacy`, `migrat`, `old disk` or `delet`. Name a test about stored data that way.
2. The deploy.
3. All Node tests, and a look at the live site.
4. If either fails, it deploys the commit that was live before, and opens a PR that reverts the merge.

Nobody merges the revert PR automatically. Merge it, or merge a fix and close it. Until then `main` holds the bad commit, and the next web release ships, fails and rolls back again.

A rollback deploys the old code again. It can't undo what the bad version wrote to storage. It also fails if the bad commit added or removed a Durable Object class. If the images changed, it takes as long as building them. When a rollback fails, the run says so and production still runs the bad commit: merge a revert or a fix.

**On Mac and iPhone, only a newer build replaces a bad one.** A build that doesn't compile publishes nothing. If the Core tests fail, GitHub opens a revert PR, and merging it releases a new build. The Mac app offers it within half a minute.

To see all of this work, start `Deploy` by hand on `main` with **rehearse**. It pretends the tests failed: production goes back to the commit that was live before, and a revert PR opens. Close that PR, then start `Deploy` again without it. It needs a commit on `main` that isn't live yet, such as a documentation change.

## News in Slack

Tiny posts every release to #topic-tiny once it is live: where it went, the PR and its title, so write titles that tell people what changed. The Mac and iPhone take longer than the web, and are added to the same message as they arrive. Every problem is a message of its own, so it notifies people: what failed, what people are running now, and the revert PR. Merges that release nothing, such as documentation, post nothing unless something fails.

- [`slack.yml`](../.github/workflows/slack.yml) runs beside each release and never delays it. [`slack.mjs`](../.github/slack.mjs) asks GitHub how the release is going and sends what changed to `POST /releases`. Releases started by hand and reruns are covered too.
- **There is no secret.** GitHub signs a token that says which workflow is asking, and [`releases.ts`](../src/releases.ts) accepts only `slack.yml` on `main`. The channel is set there, and Tiny must be in it.
- **A release can break the Worker that posts.** The news then waits for the rollback, which usually takes seconds. If the site is still down 10 minutes after the release ended, the **Slack** run fails, and GitHub emails whoever merged. Don't use Slack's scheduled messages as an alarm for this: Slack posted them even after we cancelled them.

It reports releases, not errors people run into later. Cloudflare groups those under [Issues](https://developers.cloudflare.com/workers/observability/issues/) and calls the workflow “Investigate new errors”, which posts each one in #topic-tiny and has Tiny investigate it in the thread. Two automations in the Cloudflare account call its webhook through the notification “Investigate new errors in Slack”: “New error” the first time an error appears, and “Error is back” when a known one returns after a quiet day. Once an error is fixed, mark it as resolved there. Mark harmless ones as ignored, or better, stop logging them as errors. Nobody hears of an error this way while the Worker itself is down.

## Keep it fast

Two times matter: merge to live on the web, and merge to each app's release. When you change CI or deployment, compare them with earlier runs and fix or revert a slowdown. Put nothing in front of a deploy that takes more than a few seconds, and don't add a check to PRs. Don't make one platform wait for another.

## One-time setup for ivoelbert/tiny-harness

Use a trusted checkout of the setup PR with Node and `gh` signed in as the repository owner. The normal agent connection doesn't need administration or secret permissions. Pause other merges during the switch.

1. Run `node .github/setup.mjs prepare`. It creates `production` and `testflight` and verifies that only the `main` branch can deploy to either. It stops if an existing environment has broader access.
2. In [GitHub Environments](https://github.com/ivoelbert/tiny-harness/settings/environments), add `CLOUDFLARE_API_TOKEN` to `production`. Use the original token or issue a replacement for the account in `deploy.yml`. GitHub cannot display the old value. Keep the old repository secret until the setup PR merges so the old workflow still works.
3. In `testflight`, set `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY` (the complete `.p8` text, including line breaks). Use a dedicated App Store Connect team key with provisioning and distribution access for team `MHPUSV6BZN`. Set `MAC_SIGNING_KEY` as described in [Session links](#session-links). Never put either key in the repository, a PR or a chat. The key connected to Amp is separate.
4. Run `node .github/setup.mjs protect`. It checks the environment restrictions and secret names, applies the [Main checks ruleset](https://github.com/ivoelbert/tiny-harness/settings/rules) and lets Actions open the revert PRs. Repeating it updates the same ruleset. Squash-merge the setup PR and remove the old **repository** secret `CLOUDFLARE_API_TOKEN`. Revoke the old token if replaced.
5. Verify the first actual release of each app in Actions. Setup itself doesn't deploy or upload anything.

`Main checks` blocks direct pushes, force pushes and deletion, including for admins. It requires a PR, so every change has a page and a way back, but no check or review. GitHub treats sessions using the owner's OAuth identity as the owner. Use a separate non-admin identity for untrusted contributors. Anything merged runs in production at once, so never merge untrusted code.

## Release credentials

Keep the credentials in the branch-restricted environments. A [reusable workflow](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) must declare each secret under `workflow_call.secrets`, and its caller in `ci.yml` must pass it by name, even when only the environment defines it. Otherwise the automatic release can receive an empty string while the same workflow succeeds when started manually.

The access checks read the Worker's deployments and the app's builds. They verify authentication without uploading anything. For an Apple 401, check that the issuer UUID, key ID and .p8 file in the [testflight environment](https://github.com/ivoelbert/tiny-harness/settings/environments) match one active App Store Connect **Team Key**. After correcting a credential, rerun the failed access check. A successful read still leaves signing and distribution to the next release.

## Session links

The hosted Worker serves `/.well-known/apple-app-site-association` publicly as JSON. Its app IDs must match the signed apps’ application identifiers. For another deployment, update the domain in both `macos/Mac.entitlements` and `macos/Phone.entitlements`, the app server and the identifiers in the Worker and release checks together.

macOS and iOS hand over HTTPS links only to an app signed by the team, with a profile that includes **Associated Domains**. TestFlight gets both from Apple at export. Ad hoc Mac builds, such as the ones `macos/package.sh` makes without an argument, support only links inside the app and the explicit browser handoff.

Mac releases are signed with a Developer ID Application certificate for team `MHPUSV6BZN`. Its private key is `MAC_SIGNING_KEY` in the `testflight` environment and exists nowhere else. [`mac-signing.mjs`](../.github/mac-signing.mjs) finds the certificate that matches the key in the Apple account, turns on Associated Domains for `dev.tinyharness.mac` and creates or replaces the profile. [`sign-mac.sh`](../.github/sign-mac.sh) signs the archive, checks the team and domain, and opens the app, because macOS closes an app whose profile doesn't cover its entitlements. Any failure stops publication and leaves the previous release in place. Never replace the release signature with an ad hoc one. Don't move signing to Xcode's export: [Apple doesn't let an API key use a cloud-managed Developer ID certificate](https://developer.apple.com/forums/thread/776036).

[`notarize-mac.sh`](../.github/notarize-mac.sh) then sends the signed app to Apple's notary service and staples the ticket to it, so a first download opens without **Open Anyway**. This makes a Mac release wait for Apple, usually a few minutes, and never delays the web or TestFlight. If Apple rejects the build, the job prints the reasons. If the scan takes longer than 20 minutes, check [Apple's system status](https://developer.apple.com/system-status/) and rerun the job. Measure this wait separately when comparing release times.

To replace the certificate, before it expires or if the key is lost, create a new RSA 2048 key and certificate request, save the key as `MAC_SIGNING_KEY`, and delete every other copy. The Account Holder uploads the request under [Certificates](https://developer.apple.com/account/resources/certificates/add) as **Developer ID Application**. The next release finds it.

After deploying, check that the association URL responds with HTTP 200 without a redirect or sign-in. Apple caches it. Install the new apps and paste a session URL into Notes. Control-click on Mac or long-press on iPhone to check both destinations and set the preferred one. Try a Slack link with the app closed and again while another session is open. A browser that handles the tap itself can still use **Open in app**. The handoff sends only the server and session path. Test **Open in Browser** too, which uses the excluded `#no_universal_links` fragment.

## If a release doesn't finish

If the web's tests failed, see [When a release is bad](#when-a-release-is-bad). Otherwise check the failed job under **Release**. For a transient error, rerun the failed job. To release the current `main` manually, dispatch just `Deploy`, `Mac app` or `iPhone TestFlight` on `main`. Fix code in a new PR. Never retry uploads in a loop.

Both native apps use the count of commits on `main` for the build number. TestFlight signs at export because the team has no registered development devices. It uses the squash title for What to Test, waits for Apple to process the build and verifies the internal Team group can test it. If Apple is slow, check App Store Connect before rerunning. Rerunning the failed jobs resumes an existing build of that number, and the log of `release` shows what Apple is doing with it. If Apple rejects the binary, fix it and merge a new revision.
