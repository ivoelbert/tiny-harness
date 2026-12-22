# Shipping a change

Open a PR to `main`. Review the diff, including any changes to deployment, packaging or signing. Enable squash auto-merge. No owner approval is required. GitHub runs the checks in parallel on the proposed merge. New commits cancel obsolete PR checks. **Ready to merge** requires every selected check to pass, even when the others skip. Update the branch if another PR lands first.

| Change | Before merge | After merge |
| --- | --- | --- |
| Web, Worker, container inputs | Type check and Node tests | Deploy to Cloudflare. Rebuild images only if their inputs changed since the live commit. |
| Shared Core or Xcode project file | Core tests and both builds | Mac disk image and TestFlight |
| Shared views | Both builds | Mac disk image and TestFlight |
| Mac frame or packaging | Mac build | Mac disk image |
| Phone frame | Simulator build | TestFlight |
| Tests or fixtures | Corresponding suite | Nothing |
| Documentation | Change detection only | Nothing |

The [selector](../.github/changes.mjs) reads the Phone target's exclusions from Xcode. Workflow edits exercise the relevant checks without publishing an unchanged app. When the release automation changes, the merge also checks access to Cloudflare or App Store Connect through the affected workflow. These read-only checks run on `main` in separate concurrency groups so they cannot displace a pending release. Releases run independently. Each destination finishes its current release before starting another. GitHub can replace a pending run with a newer one that includes the same changes.

## Keep both checks and releases fast

Run only the checks a change needs, in parallel. A web-only PR must never wait for Xcode. Keep packaging, container rollouts and Apple processing after merge. Don't repeat passing PR checks on the same code or make one platform wait for another to ship.

For changes to CI or deployment, report two elapsed times separately: PR open or update to **Ready to merge**, and merge to each affected release going live. Compare like changes across several GitHub Actions runs, including queue time. Separate ordinary Worker deploys from image rebuilds. Fix repeatable slowdowns before merging. If a release can only be measured on `main`, flag that in the PR and verify the next affected release. Fix or revert a regression rather than accepting a slower baseline.

## One-time setup for ivoelbert/tiny-harness

Use a trusted checkout of the setup PR with Node and `gh` signed in as the repository owner. The normal agent connection doesn't need administration or secret permissions. Pause other merges during the switch.

1. Run `node .github/setup.mjs prepare`. It creates `production` and `testflight` and verifies that only the `main` branch can deploy to either. It stops if an existing environment has broader access.
2. In [GitHub Environments](https://github.com/ivoelbert/tiny-harness/settings/environments), add `CLOUDFLARE_API_TOKEN` to `production`. Use the original token or issue a replacement for the account in `deploy.yml`. GitHub cannot display the old value. Keep the old repository secret until the setup PR merges so the old workflow still works.
3. In `testflight`, set `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY` (the complete `.p8` text, including line breaks). Use a dedicated App Store Connect team key with provisioning and distribution access for team `MHPUSV6BZN`. Set `MAC_SIGNING_KEY` as described in [Session links](#session-links). Never put either key in the repository, a PR or a chat. The key connected to Amp is separate.
4. Once the setup PR passes, run `node .github/setup.mjs protect <PR-number>` from that exact revision. It checks the environment restrictions, secret names and green PR run before applying the [Main checks ruleset](https://github.com/ivoelbert/tiny-harness/settings/rules) and enabling auto-merge. Repeating it updates the same ruleset. Squash-merge the setup PR and remove the old **repository** secret `CLOUDFLARE_API_TOKEN`. Revoke the old token if replaced.
5. Confirm that auto-merge waits for **Ready to merge** and no approving reviews are required. Verify the first actual release of each app in Actions. Setup itself doesn't deploy or upload anything.

`Main checks` blocks direct pushes, force pushes and deletion, including for admins. It requires an up-to-date PR and the GitHub Actions check. GitHub treats sessions using the owner's OAuth identity as the owner. Use a separate non-admin identity for untrusted contributors. Protecting secrets on PRs doesn't make untrusted code safe to merge.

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

## If a release fails

Check the failed job under **Check and release**. For a transient error, rerun the failed job. To release the current `main` manually, dispatch just `Deploy`, `Mac app` or `iPhone TestFlight` on `main`. Fix code in a new PR. Never retry uploads in a loop.

Both native apps use the count of commits on `main` for the build number. TestFlight signs at export because the team has no registered development devices. It uses the squash title for What to Test, waits for Apple to process the build and verifies the internal Team group can test it. If Apple is slow, check App Store Connect before rerunning. The job resumes an existing build of that number. If Apple rejects the binary, fix it and merge a new revision.
