# Two-account release pilot

Run on the deployed release with two consenting, individually invited testers, A and B, and a separate owner. Agree in advance that B will lose access during the test. Keep owner access, unrelated accounts and the existing [spending limit](spending.md) unchanged. If a provider, the budget or two simultaneous Mac slots are unavailable, mark the affected checks blocked and release idle machines.

## Prepare

- Record the deployed revision and UTC start. Use independent browser profiles or devices. Confirm both testers can sign in with their own verified addresses. Each connects their own Claude, ChatGPT and Gemini plans through the normal app flows. Keep all provider credentials with the testers.
- Give both testers checkout access to a private test repository with a harmless marker file. Create a separate project for each, with different names. Leave write access off unless testing a separately authorized push. Check that each person sees only their own project, sessions and connections. Neither should have owner controls.
- In each project's Secrets form add a different, throwaway non-production value for `PILOT_CHECK`. Use the app's masked form. Never send values in messages or save them to disk.

## Run together

1. In each account start a session on each provider, with at least one pair active simultaneously. Verify the selected provider answers and reads the repository marker. In an interactive project turn run `test -n "$PILOT_CHECK" && echo present`. Expect only `present`. Check that a session outside the project cannot see the variable.
2. Have A create an untracked marker file, wait for the reply to save, then **Fork** the reply. Change that file in the fork. Leave the original idle for over ten minutes. Reply in the original and confirm it resumes its conversation with the original file. Verify the fork still has its own contents.
3. In **Schedules**, have A set a **Once** run for a few minutes ahead. Ask it to check the repository marker and confirm `test -z "$PILOT_CHECK"`. Wait for the scheduled start, then check the recorded outcome and separate run session. Schedule a harmless future run for B after the planned revocation time.
4. Enable Mac access on each test project. In parallel, A runs `tiny mac run 'echo A > /tmp/pilot'` and B runs the same command with B. Both run `tiny mac run 'cat /tmp/pilot'` after both writes. Check each sees its own letter and can open its own desktop. Keep secrets and signing keys off these machines.
5. Start a short, bounded task on both accounts. While both are active and both Macs are open, the owner revokes **B only** in Invitations. Verify B loses access on every signed-in client, the desktop closes, the work stops and the future run never starts. Verify A finishes, sends a follow-up and can still read A's Mac marker. Confirm shutdown completes in Invitations. Follow up on any pending cleanup before calling this a pass.

## Finish and record

Stop the remaining Mac with `tiny mac stop`. Remove A's test secret and schedules. Have both testers revoke disposable external grants as appropriate. If B needs access again, agree with the owner before reinviting. A fresh login is required. Revocation preserves saved work. Use the [deletion procedure](account-deletion.md) only for a separate verified request.

Record revision, UTC window, platforms, pass or fail per provider and step, any blocked checks, and cleanup outcome. Omit addresses, account and session IDs, repo names, screenshots of real accounts, raw logs and credentials. Local SQLite and simulated Mac tests are useful preflight checks. Mark the live pilot complete only after both people have exercised the deployed service.
