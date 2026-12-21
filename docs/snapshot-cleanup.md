# Verify scheduled snapshot cleanup

Cloudflare keeps each saved disk for up to **30 days**. Every 30 minutes the Worker can remove obsolete saves early. Commit and push work you need to keep. Export files outside Git separately. Disabling cleanup does not extend the lifetime of any disk.

## Read-only check

1. In the Cloudflare account hosting the production Worker, confirm its Cron Trigger is `*/30 * * * *` and Workers Logs are enabled. Under Variables and Secrets check for both `SNAPSHOT_ACCOUNT_ID` and `SNAPSHOT_API_TOKEN` by name only.
2. In the operator's existing secure shell, use the verified production origin and the existing operator credential. This route reads the latest aggregate report. It never schedules work or lists individual disks.

   ```sh
   node --input-type=module <<'JS'
   const key = process.env.TINY_HARNESS_OPERATOR_KEY;
   if (!key) throw new Error("Operator access is required");
   const response = await fetch("https://tiny-harness.ivo-elbert1.workers.dev/ops/snapshot-cleanup", {
     headers: { authorization: "Bearer " + key }, redirect: "error"
   });
   if (!response.ok) throw new Error("Operator check returned HTTP " + response.status);
   console.log(await response.json());
   JS
   ```

3. In Workers Logs filter the deployed service to scheduled events whose message starts with `snapshot cleanup`. Look back 24 hours for 48 half-hour slots. Check for gaps and repeated errors. Compare the latest entry with `last` in the response. Its `startedAt` is Unix milliseconds. The Worker retains one report, so use logs for earlier runs.
4. Find a run with `deleted > 0`. In that account's audit log match the time and count to successful HTTP 200 or 204 DELETE operations under the account's container snapshots path. Confirm the targets are absent from a subsequent complete snapshot listing. For the API, GET `/accounts/{account_id}/containers/snapshots?per_page=1000`, then follow each `result_info.next_page_token` as `page_token` until absent. Keep comparisons inside the authorized environment. Verify the audit actor's token policy with its owner. Require **only Account → Containers → Edit**, limited to the Worker's account. Successful listing and deletion establish effective access but cannot exclude wider grants.
5. Record only the UTC window, counts, listed bytes, audit confirmation and policy check outcome. Omit identifiers, paths, account information, raw logs and credentials. If nothing qualifies, wait for natural churn. With separate authorization, a disposable test account can replace a synthetic provider home save with a newer independent save in the same application. Wait at least 15 minutes and allow normal cron runs. A parent still in use remains protected. Never force deletion or alter timestamps to produce evidence.

## Interpret the result and recover

| Status | Next step |
| --- | --- |
| `disabled` | One or both secrets are absent. If cleanup is intended, have the deployment owner verify the account and token policy and use the [setup procedure](../README.md#deleting-old-snapshots-once-per-deployment) with approval. |
| `stale` | Configured, with no enabled report yet or none in the last hour. After deployment or re-enabling, wait for the next tick. Check Cron Triggers, invocation errors, runtime limits and report storage if it stays stale. A 404 can mean missing operator access or a version without this route. Check deployment history and logs. |
| `failed` | Inspect `last.stage` and optional `httpStatus`. For `list`, check API availability and pagination. For `inventory`, verify all account, registry, session, home and project reads and snapshot ancestry. A concurrent save can miss the first listing. Let the next run retry. Both stages stop before any deletion. For `delete`, prior successful counts remain valid and processing stops on the error. Check account and permission scope for 401/403 and provider health for 429/5xx. |
| `ok` | The inventory and run completed. `eligible: 0` means nothing qualified. At most 200 candidates are attempted per run. Check the next report for any backlog. |

`deleted` counts completed deletions and `freedBytes` sums their listed blob sizes. Actual billed savings can differ. `pending` counts asynchronous acceptances (202), `waiting` counts busy disks or dependencies (409), and `missing` counts already absent disks (404). None contribute to reclaimed bytes. `failed` counts failed delete requests. Always check the status too.

If results remain inconsistent, pause early deletion with owner approval using `npm run snapshot-cleanup remove`. Investigate missing inventory before restoring configuration. Never skip an account or manually clear references to unblock cleanup. Verify two fresh reports after recovery and repeat the audit check on the next deletion.

## Safety checks

Run `node --test test/snapshots.test.ts test/session.test.ts` with Node 26. Synthetic tests exercise the scheduled handler across two accounts, including unavailable inventory. Cleanup reads all pages before all accounts, retains current workspaces, active project bases, provider homes regardless of plan availability, unexpired fork points and saves younger than 15 minutes, and follows every protected ancestor. Only applications identified by a listed reference qualify. A missing live reference stops the run. Known expired references may be absent and remain protected if listed.

## Production observation before this change

In the 24 hours ending **2026-12-21 13:40 UTC**, the deployed half-hour trigger produced 48 reports. Both secret names were present and observability was enabled. Fourteen runs reported deletions, totaling **95 snapshots and 2,765,355,404 listed bytes**, with zero waiting, failed or error reports. The 13:00 UTC run reported two deletions and 25,728,696 bytes. The 13:30 run reported zero.

Account audit records confirmed 95 distinct successful HTTP 200 snapshot deletions on the Worker's account. All 95 were absent in a subsequent complete listing. This also rules out asynchronous acceptance for those deletions under the earlier reporting format. Token policy inspection returned HTTP 403. The owner still needs to verify the exact grant and account restriction. After release, compare the new operator response with two scheduled reports.

## Production verification after release

On 2026-12-21 the half-hour trigger was installed and both secret names were present. Four consecutive scheduled reports from the deployed Worker matched the corresponding successful audit events on the same Cloudflare account.

| UTC | Completed deletions | Listed bytes | HTTP 200 deletes |
| --- | ---: | ---: | ---: |
| 14:30 | 13 | 258,430,743 | 13 |
| 15:00 | 5 | 28,744,574 | 5 |
| 15:30 | 29 | 1,473,063,162 | 29 |
| 16:00 | 6 | 828,135,885 | 6 |

All four reported success with zero pending, waiting, missing or failed operations. All **53 distinct snapshots** were absent from a subsequent complete listing. They totaled **2,588,374,364 listed bytes**. The actor's token policy still returned HTTP 403. The remaining permission check requires the token owner to confirm the exact single-account grant in the [Cloudflare dashboard](https://dash.cloudflare.com/profile/api-tokens). No production configuration changed during verification.
