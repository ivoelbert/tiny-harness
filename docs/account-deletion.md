# Delete an account after a verified request

**Revocation preserves saved work.** Use Invitations to stop access. Use this procedure only when the person asks to permanently delete the account and its contents. It affects every device and sign-in provider.

## Verify the request

1. Start a new email to the exact sign-in address. Ask the requester to reply with a one-time reference and confirm permanent deletion, including projects, messages, files and credentials. A display name or forwarded message is insufficient. Resolve discrepancies before proceeding. Never ask for passwords, tokens or codes from a sign-in flow.
2. Give the person time to push wanted commits, export other files and arrange the transfer of any shared responsibilities. A project they own with other people in it passes to its longest-standing admin, or member if it has no other admin, with its settings, secrets and Slack channels. Sessions, schedules and artifacts they shared are deleted with the account. Confirm which external grants and shared credentials they should revoke or rotate. Do not disconnect teammates or remove a shared repository. If the request concerns the owner, arrange and independently verify a transfer of ownership first.
3. Use a trusted operator terminal with Node 24 or later. Check the origin in [the script](../scripts/delete-account.mjs) against the intended deployment. Use the existing operator credential in `TINY_HARNESS_OPERATOR_KEY`. Keep it off disposable machines and out of chat, command arguments and logs.

## Preview, confirm and verify

Run `node scripts/delete-account.mjs` and enter the verified address. The first request only previews the account. Check the exact address and immutable ID against the private request record. For a session supplied by the requester, the corresponding operator session metadata must identify the same account. Record the ID privately for retries. An unused invitation has no account ID. Cancel it in Invitations and verify that it disappears.

The preview reports linked identities, sessions, threads, projects, schedules, artifacts, sign-ins, account connections, project secrets and indexed Slack workspaces. Counts can change while work is active. Archived items are included. Project connections and all three provider homes are cleared regardless of the counts.

Press Return to stop after preview. Once verified, type `DELETE`, a space and the exact ID. The Worker checks the address, ID, confirmation and current ownership together. It then performs these steps.

1. Remove the invitation and block sign-in, ownership changes and reinvitation. Invalidate logins, disable schedules, drop unread messages and Slack delivery, and stop turns, cloud Macs, workspace machines and private runners. A failed shutdown prevents the remaining purge.
2. Clear checkout builders, remove only this account’s Slack links, with the bot token if no other account uses it, and erase the Claude, ChatGPT and Gemini homes, including stored keyrings. Delete artifacts with all their versions, which ends their links, then sessions, threads, streams, transcripts, app event logs, files, temporary secrets and fork and snapshot references. Signing out every device also forgets the iPhones that got notifications. Clear project connection stores, then the account registry with its projects, secrets, OAuth grants, schedules, run history, handoffs and profile.
3. Remove linked identities, the account and its invitation history together. Prior actions on other addresses retain their effect with the actor anonymized. A later invitation starts with a new ID. The script checks that the directory no longer finds the address.

The operator routes accept only authenticated POSTs. `/ops/accounts/preview` takes `{email}` and `/ops/accounts/delete` takes `{email, user, confirm}`. Details stay out of the URL. Check that Invitations no longer lists the address, that any previously known session is unavailable, and that the next [snapshot cleanup](snapshot-cleanup.md) completes normally.

## Recover after interruption

On a timeout, 503 or lost reply, run the script again with the same address. A pending deletion keeps access closed. A null inventory means the registry has already been cleared. Cron retries shutdown, and only an explicit confirmation can resume deletion. Check the ID against the **original** case before confirming again. If another attempt is running, let it finish. Resolve any shutdown, Namespace, storage or provider binding failure and repeat. Never remove directory rows manually, bypass an unavailable inventory or force-delete disks.

If the account is absent after a lost response, verify the origin, address and prior session checks before reporting completion. A generic HTTP 404 can mean missing operator credentials. The script distinguishes it from an authenticated account lookup. If the ID has changed, stop. A new account requires a separate request.

## What remains and what to report

- Saved container disks can persist for **30 days from each save**. Normal cleanup can remove obsolete snapshots earlier. It protects shared ancestors. Old checkout caches whose repositories changed before tracking began and which no session references cannot be enumerated from the directory. Their disks expire under the same policy. Stopping a Namespace Mac deletes its disk.
- Cloudflare recovery copies, platform diagnostics, audit logs, email correspondence and external services have separate retention policies. Check current provider settings before promising a date. Aggregate spending and cleanup totals remain. An empty registry marker blocks delayed callbacks into a retired ID.
- Remove Google and GitHub authorizations, Claude Code, Codex and Antigravity access and MCP grants in the issuing services as applicable. Ask the Slack administrator about uninstalling the app. Rotate shared secrets with their owners. Copies in Git, CI, Slack, provider accounts, downloads and other people's workspaces remain under their respective owners' control.
- Reply to the verified address with the UTC completion time, what was removed, any delayed copies and any provider actions still needed. Report a pending step as pending. Retain only the minimum case evidence required and remove temporary identifiers. Keep customer information and credentials out of issues and deployment logs.

## Rehearsal

Run `node --test --test-name-pattern="account deletion" test/session.test.ts` with Node 26. The fixtures use two synthetic accounts and local SQLite. One keeps working through a failed stop, a second interruption after session erasure, a directory restart and a successful retry. The test checks both accounts' data, independent Slack ownership, restored access under a new ID and rejection of the old confirmation. No live credentials or external deletion are needed.
