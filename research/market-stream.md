# Experimental browser-independent market stream (market-stream-v1)

The runner is separate from the frozen decision platform and existing Supabase pilot. It uses public, read-only market endpoints, starts no scheduler and cannot place trades. It writes a new private gzip-compressed NDJSON archive (0600) outside the source tree, with a hard runtime/raw-volume cap. A run requires a live Node 22+ process; it does not require a browser or the owner's device.

```sh
node --test research/market-stream.test.mjs
node research/market-stream-runner.mjs --out /tmp/btc-stream-unique.ndjson.gz --seconds 180
# Verification only: force a two-second disconnect at 20 seconds.
node research/market-stream-runner.mjs --out /tmp/btc-stream-reconnect.ndjson.gz --seconds 160 --verify-reconnect 20
```

## Data and integrity

- Coinbase Exchange WebSocket `matches` provides the executed quantity and maker side; the collector inverts maker side to report the aggressor. `heartbeat` provides a sequence anchor and watermark. A historical `last_match` is not counted as a newly executed trade. Each accepted trade preserves provider exchange time and first local receipt, numeric ID, exact price/quantity strings, side and ingress (live or REST recovery).
- Duplicate/conflicting IDs, reorder, session transitions, stale heartbeats and unresolved IDs prevent an unverified interval from being silently scored. Recovery pages through a bounded recent REST range, stamps recovered trades at recovery **receipt**, and never makes them available at earlier decision times. A long or unrecoverable gap resets coverage, censors affected periods and starts a new heartbeat anchor. Successful recovery reconstructs historical OHLCV but does not retrospectively turn a previously interrupted state into an observed live signal.
- Closed 1m/5m/15m bars use UTC buckets and exact eight-decimal volume arithmetic. Only publish a complete bar when the whole bucket is inside a verified interval through the post-boundary heartbeat. Warm-up periods, stale data, and gap windows are explicit. One-second state records also include trailing 60-second signed executed flow and trailing 15-minute cumulative delta. Closed-bar verification is not equivalent to capturing a chart's intrabar observations.
- Kalshi discovery uses exact active `KXBTC15M` window boundaries, reported floor strike, and official close time. A quote from a prior contract is never carried into a new one. Public orderbook samples are taken about every five seconds while the contract is available; complementary YES/NO bids produce corresponding asks and available size. This is **quote polling**, not continuous Kalshi book capture. Receipt time is not exchange book time. Missing, crossed, locked and stale books are not fill evidence. Quotes do not imply execution. The runner separately queries finalized official results for exact contracts observed during the run; it does not synthesize the CF Benchmarks result from Coinbase spot.
- The raw archive contains receipt-ordered trades, heartbeat and health events, spot/flow/candle states, contract metadata, quote snapshots and official settlement labels received before stop. State records are market inputs, not strategy-engine decisions. No synthetic outcomes, model win rate, or dollar returns are inferred. Finished files report integrity/latency/counts; keep archives out of this public repository.

## Hosting and retention limits

The existing production site is static GitHub Pages, which cannot host a background socket. Supabase Free Edge Function workers are [bounded to 150 seconds and 2 seconds of CPU](https://supabase.com/docs/guides/functions/limits), so an individual Edge Function cannot provide an unbroken multi-day connection. An overlapping or independently hosted service needs separate verification of handoff continuity, runtime availability, rate limits, anonymous access controls and storage. The bounded runner does not assume the Dot cloud process will stay alive across turns. Retaining all prior probe raw rows at their observed rate would exceed the [500 MB project database limit](https://supabase.com/docs/guides/platform/billing-on-supabase) in seven days. This runner's local compressed file is separately bounded; it is not ingested into that database. Keep the existing pilot running; do not present the runner or intermittent REST as seven-day continuous capture.

