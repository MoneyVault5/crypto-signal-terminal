# Experimental BTC confluence and signal accuracy

**Scoring version:** `btc-confluence-2026-12-11a`. **Spot eligibility:** `btc-spot-observation-v1`. **Tracker:** `btc-spot-tracker-v1`. Frozen production strategy remains `decision-validation-2026-12-09a` and is not gated by these grades.

One point per confirmed condition, 0 otherwise. A+ = 11; A = 9–10; A− = 7–8; B = 5–6; C = 3–4; D = 0–2. A denominator of 11 is fixed and explicitly annotated with unavailable count. Both sides are evaluated independently. A low grade with missing inputs is not bearish evidence; grades are not probabilities. Only actual as-of Coinbase evidence supports each rule.

## Exact rules
1. **15m trend** (swing structure). Last two confirmed swing highs and last two confirmed swing lows both rise for LONG or both fall for SHORT. An existing pivot is confirmed only after two subsequent closed bars. Mixed swings do not score.

2. **5m structure** (swing structure). Same two-high/two-low swing test on 5m closes. A shorter structure sample is complementary context, not independent from the 15m trend.

3. **1m entry close** (retest setup). The latest finalized 1m close must occur after the retest and be on the favorable side of the conditional entry edge. The recorded confirmation must be at most 90s old; the latest close at most 85s old. A wick or an invalidating close does not qualify.

4. **Support / resistance** (swing structure). The tracked 1m support (LONG) or resistance (SHORT) must be within max($2, 0.015% of the level) of a same-side pre-existing 5m or 15m pivot displayed at the decision. This tests location, not the retest candle.

5. **60s executed pressure** (executed flow). Over a continuous 60s Coinbase trade window, (aggressive buy BTC minus aggressive sell BTC) divided by total executed BTC must be ≥ +10% for LONG or ≤ −10% for SHORT. Coinbase maker side is inverted.

6. **Earlier 4m CVD** (executed flow). Cumulative aggressive buy minus sell BTC must rise by at least 0.25 BTC for LONG or fall by at least 0.25 BTC for SHORT across the previous 4 minutes, excluding the latest 60s. Same-session receipt samples only; endpoints within 4s, no internal sample gap above 3s, with 1s reserved to avoid partly overlapping samples.

7. **5m structural break** (price action). Latest finalized 5m close exceeds the highest high of the previous six full 5m bars (LONG) or falls below their lowest low (SHORT). The previous close is inside that range, so this is a new break proxy, not a confirmed trend reversal.

8. **1m relative volume** (activity). Latest finalized 1m volume divided by the mean volume of the previous 20 contiguous finalized 1m bars must be at least 1.25×. This is unsigned activity evidence and can confirm for both sides; it gives no directional advantage.

9. **1m directional momentum** (price action). The close change over three minutes immediately before the latest finalized 1m candle must be at least 0.75× the mean high–low range of the preceding 14 1m bars (excluding the latest candle), in the evaluated direction. The trigger candle is not used.

10. **Retest sequence** (retest setup). The same fixed 1m zone was tested, price moved away by two zone half-widths, then returned to it at least two seconds later. A recorded approach/test/departure alone is not enough. This pattern can score before an entry candle closes.

11. **Spot reward / risk** (geometry). Distance from the worse of current spot and conditional entry to the first genuine opposing pivot divided by distance to invalidation must be ≥1.0×. Disqualify the geometry if the target has been passed or spot is at/beyond invalidation. This is not Kalshi pay-off or a fill.


## Dependence and eligibility

These are not 11 independent votes. Price and swing inputs share structure across 15m/5m and local momentum, the retest sequence and its subsequent 1m close share a setup, and the two flow rules share Coinbase activity despite non-overlapping windows. Relative volume is unsigned. The report breaks out rule and combination observations with sample sizes. Do not infer an independent effect from subgroup hit rates or optimize weights on this cohort.

The new BTC spot cohort requires fresh exchange and receipt clocks (≤10s), live 1m/5m/15m structure, a fixed confirmed 1m retest in the current quarter, a close and spot on the favorable side, no opposing 5m/15m trend and at least one aligned, ≥10% signed continuous Coinbase flow, a genuine first target, ≥1× spot reward/risk, and ≥60 seconds remaining. No minimum confluence grade, Kalshi strike, quote, or manual marking is required. In the absence of verified official contract metadata, the next UTC quarter boundary is only a spot observation horizon. The frozen Kalshi-aware panel remains above it; it is not replaced by this BTC-only cohort.

The tracker freezes the actual observed Coinbase entry, conditional trigger, score and rule statuses, targets, invalidation, times, versions, and paired reference directions at entry. It follows accepted Coinbase trades and completed 1m candles. In a minute-close buffer, target observation time and the later time it became scoreable are different. Missing expected closes, sequence breaks, stale trades, or expiry gaps censor the affected observation. The last trustworthy pre-expiry spot (within 10 seconds) is used for directional evaluation; the new contract's spot never closes the old observation. A target touch is not a Kalshi fill. No orders or paid services.

## Performance report and privacy

Use **Signal accuracy report** inside the existing terminal. A tab can score automatically without signing in; for durable history, sign into the existing account and enable private capture. The separate owner-only insert/read table stores sparse OPEN/TARGET/INVALIDATION/FINAL events, not the full public tape; an open observation without a matching final is reported as incomplete/unresolved, not a failure. Reopening a browser does not fill an unobserved interval. This is browser-dependent; it does not replace or alter the original seven-day server pilot. Practice outcomes do not enter the experimental journal.

Report BTC directional sign at the horizon separately from TP-before-invalidation and failure. Compare the matched rows against always-long/short, prior 1m direction, and the frozen decision engine only when each reference gave a causal direction on that same tick. Use exact denominators and separate coverage; no uplift claim can come from small samples. Entry and exit timing use explicitly labeled proxies (pre-TP1 failure within three minutes and post-failure TP1 in a fully observed path). They are descriptive, not proof that an entry or exit was wrong. Kalshi paper-profit evaluation remains separate.
