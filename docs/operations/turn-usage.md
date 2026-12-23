# TURN usage and cost warnings

## Find the active mode

Check the private Render service logs for `turn.config` after startup. The server validates the [ICE settings](../deployment/webrtc-turn.md) first. `cloudflare` means managed credentials are configured, `coturn` means shared-secret TURN URLs, and `none` means no relay is configured. A configured provider can still fail to issue credentials. Confirm that a real offer succeeds and the selected route says **relayed** in a controlled relay test. A successful direct transfer does not test TURN.

Keep access to these logs limited to operators. There is no public metrics API or client billing dashboard. Never paste tokens into a ticket, command history or browser bundle. Rotate any exposed credential in its provider console.

## Enable Cloudflare monitoring

1. In the account that owns the TURN key, create a separate token scoped to that account with **Account Analytics** read access. See the [TURN analytics API](https://developers.cloudflare.com/realtime/turn/analytics/). A TURN key secret issues connections and cannot substitute for this token.
2. Set the following values on the **Render web service only**. Leave them blank for an unmonitored deployment. An incomplete configuration logs `invalid-configuration` and does not start provider queries. Playback and transfer behavior stay unchanged.
3. After a reviewed deployment, check `turn.config` for `analytics: enabled` and look for `turn.usage`. Compare a UTC day of totals with a provider query for the same account and interval. Validate threshold changes with the local tests below before setting a production budget.

| Variable                 | Value                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `TURN_ACCOUNT_ID`        | The Cloudflare account ID, 32 hexadecimal characters                                                                                           |
| `TURN_ANALYTICS_TOKEN`   | The separate read-only token, stored as a secret                                                                                               |
| `TURN_BILLING_DAY`       | UTC day of month from 1 to 31 for the start of the account's usage period. Short months use their last day. Check the provider's actual dates. |
| `TURN_BUDGET_GB`         | Positive monthly egress warning budget in decimal GB. Choose a budget explicitly.                                                              |
| `TURN_ALERT_PERCENTAGES` | Optional four increasing percentages ending in 100. Defaults to `50,75,90,100`.                                                                |

## Read the logs

- **turn.usage** reports account-wide TURN ingress and egress bytes since the configured start, including other TURN keys. The latest five-minute connection average is an indication of activity, not a count of distinct users. The first valid report, new UTC day and freshness transitions also include daily totals for observed days in this cycle. Archive operator logs privately if you need earlier cycles.
- **turn.budget** fires once at the highest newly reached level per poll. The levels are informational, elevated, critical and budget reached. A downward correction does not re-arm an alert. The in-memory alert state resets at the billing boundary or on a server restart. Deduplicate log notifications by period and threshold across restarts if forwarding them.
- **turn.routes** shows successful receiver reports grouped by the route at completion, cumulative since process start. The server checks an active lease and an accepted transfer ID and token on that socket. Reports are voluntary and can be missing, inaccurate or lost across reconnects. Unknown means the selected pair was unavailable. The route can change within a transfer. These counts never enter billing calculations.
- **Freshness** — the server polls on startup and every 15 minutes while running, with a 12-second deadline and no overlapping polls. It suppresses unchanged reports. A newest bucket older than 30 minutes is stale, which can also mean an idle account. Old connection averages are withheld. Missing observations, partial GraphQL responses, rejected credentials and provider failures yield unavailable data or a labelled stale cached reading for the same period. Only a valid zero-byte observation counts as zero. Check token scope, date range, provider limits and account ID before assuming low usage.

A sleeping Render service cannot poll or deliver timely warnings. The monitor never disables credentials or terminates transfers. For coturn, monitor VPS network counters, allocations and bills at the host. The Cloudflare collector remains disabled.

## Estimate exposure and set an independent alert

[Cloudflare's published self-serve pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) lists USD 0.05 per outbound GB, with 1,000 GB shared between Realtime SFU and TURN per month. The monitor multiplies reported TURN egress by the list rate **before credits**. It does not assume any free allowance remains. Check account pricing, other Realtime use, exclusions and billing dates against the [TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/) and actual invoice. File size and browser throughput cannot reconstruct the bill.

On eligible pay-as-you-go accounts, use **Manage Account → Billing → Billable Usage → Create budget alert**. Choose a USD threshold and operator email recipients. [Cloudflare budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/) cover account-wide usage-based spend and continue independently of the app. They provide notification only. The documented [TURN allocation limits](https://developers.cloudflare.com/realtime/turn/) limit traffic rates. No TURN-specific hard monthly spending cap was confirmed. If a warning fires, check provider totals, unexpected keys, other account workloads and relay-only configuration before changing service.

## Local verification

Run `npm run test:integration` for mocked GraphQL responses, stale and empty data, UTC rollover, threshold deduplication, credential redaction, cancellation and Socket.IO report validation. No live account credentials are needed. The [collector](../../apps/server/src/services/turn-usage.ts) and [monitor](../../apps/server/src/services/turn-monitor.ts) run only in the server process.
