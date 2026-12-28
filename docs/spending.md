# Shared Cloudflare spending limit

The owner sets one USD limit for the whole deployment. The limit uses the Workers Paid subscription price plus Cloudflare’s [reported billable usage](https://developers.cloudflare.com/billing/manage/billable-usage/) across the account. Other products on the account can contribute to usage. The subscription supplies the reset time. Clients show that time locally and preserve the usage dates Cloudflare reports in UTC.

Cloudflare reports with a delay. Work can continue until a report reaches the limit, and the invoice can include later adjustments, taxes and costs incurred during shutdown. Leave room for those charges. Check cloud Mac charges separately in Namespace. Neither Mac charges nor model subscriptions count toward this limit.

## Setup and upgrades

1. Deploy the Worker with its SQLite-backed `SPENDING` binding and keep the object named `main`. A fresh installation has no limit. On upgrade the object removes the old estimates and retains the existing USD limit and last Cloudflare report. A pause caused by estimates alone can lift immediately.
2. Configure reporting as described in [Shared spending limit](../README.md#shared-spending-limit-optional). Only the owner can view spending and change the limit.
3. Open **Spending** and compare the plan and usage with Cloudflare. Check the usage date as well as the last successful refresh under **Cloudflare details**. Until Cloudflare reports usage, the total is pending and the details show the plan alone.
4. Choose **Save limit** to apply a limit to everyone. Zero pauses paid work. **Remove limit** turns off enforcement. Removing the billing credentials leaves a saved limit in force and hides its controls. Restore the credentials to manage the limit again.

## Namespace Mac usage

With Cloudflare reporting enabled, the owner can also see [Namespace usage](https://namespace.so/docs/reference/typescript-sdk/compute/usage) in Spending. The section shows elapsed Mac runtime and compute unit minutes for all `macos/arm64` instances in the selected Namespace workspace. These are separate metrics. Namespace reports them for the current calendar month through today (UTC). The dates can differ from the Cloudflare billing cycle. The timestamp shows when the Worker fetched the report.

Set the optional Cloudflare Worker secret `NAMESPACE_USAGE_TOKEN` to a Namespace API token for the workspace that runs the Macs. Grant only [`tenant/usage`](https://namespace.so/docs/security/permissions#tenantusage) with resource ID `*` and action `get`. Keep the Mac control credential `NAMESPACE_TOKEN` separate. Replace the secret when the token expires.

Compare the report with [Usage Explorer](https://cloud.namespace.so/workspace/usage/explore) for the same dates and platform. Open [Namespace billing](https://cloud.namespace.so/workspace/settings/billing) for charges. A Namespace outage leaves Cloudflare reporting and limit controls available.

## Enforcement

- Active work under a limit refreshes Cloudflare data every five minutes at most. Opening Spending or saving a limit requests a fresh reading. A failed refresh leaves the last reading visible, and work continues on it for up to an hour. Automatic retries back off for one minute. The Worker logs each failure as `refresh failed` with its cause.
- With a limit set, missing, incomplete, expired or non-USD reports pause paid work once the last good reading is an hour old. A reading that has reached the limit pauses it at once. Cloudflare can correct a total downwards. If it reports no Workers Paid plan, the pause says so. The latest usage date must be less than three days old. A new cycle needs a current subscription and a usage report, which can include a zero-cost day. An unreachable spending service always blocks new paid work, and stops running work after an hour.
- Sessions, private runners, project builders and Mac commands check the same limit. A pause stops jobs and queued continuations, saves work and shuts down compute. Normal alarms retry failed cleanup. Saved conversations, owner controls and stop actions remain available. Retry interrupted work manually after the pause lifts.

## API

Call `checkSpending(env)` before paid work and `checkRunning(env)` during long runs. Each returns a refusal message or `undefined`. Cleanup must remain available during a pause.

`GET /api/billing/cloudflare` and `PUT /api/billing/cloudflare` require owner access. Both return Cloudflare line items and a `total` in the reported currency, or `null` while usage is pending. The `spending` object contains nullable `limitCents`, `resetAt` and `checkedAt` in epoch milliseconds, and an optional `pause` message. Send an integer USD cent amount or `null` as `limitCents` to change or remove the limit.

Older clients calling `/api/billing` receive an update message (HTTP 409) before any change to the limit. Reload the web app or install an updated native build to manage Cloudflare spending.

When `namespaceUsage` is true in the Cloudflare response, the owner can call `GET /api/billing/namespace` for the UTC date range, check time, runtime and compute unit minutes. The Worker never returns the token to the client.
