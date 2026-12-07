# Solvent

**Know your next sixty days before they happen.**

Live demo → **https://hoya1203.github.io/solvent-cashflow/**
Demo video (3 min) → **https://youtu.be/DNo7TNuRx3k**

Solvent is a cash-flow copilot for people whose income does not arrive on a fixed day:
freelancers, shift workers, students with part-time hours. It reads a bank statement in the
browser, works out which charges repeat, simulates a thousand plausible versions of the next
two months, and answers three questions a budgeting app usually avoids:

1. **Which day am I likely to run out?**
2. **How much can I spend this week without changing that?**
3. **What is the cheapest change that fixes it — and is cancelling things even the right answer?**

The third question is the point. Sometimes the honest answer is "ask Northwind to invoice on the
5th instead of the 15th", and no subscription-cancelling app will ever tell you that.

---

## What it actually does

- **Reads a statement** — paste or drop a CSV. Date/description/amount and date/description/
  debit/credit layouts are auto-detected. Rows it cannot read are counted and shown, never
  dropped silently.
- **Classifies every line** on-device with a small logistic-regression model over hashed
  character 3–5 grams and word unigrams (14 categories, 1,536 features, ~160 KB of JSON).
- **Finds what repeats** by interval analysis: weekly, fortnightly, monthly, quarterly, yearly.
  Each claim shows its own evidence — the gaps between charges and the amounts. Price rises,
  converted free trials and two subscriptions doing the same job are flagged.
- **Simulates 1,200 paths** of the next 60 days: bills on their due dates, invoices that arrive
  late, discretionary spending resampled from the person's own observed days.
- **Reports a distribution, not a promise** — p10 / median / p90 per day, probability of touching
  zero, and the first date that becomes likely.
- **Searches for the cheapest fix** over cancelling bills and moving invoice dates, using common
  random numbers so a before/after difference is the change and not the noise.
- **Explains itself** — every risk number has a "why" panel with the bills, dates and amounts
  that produce it, and every recurring bill has an evidence drawer.

## Screens

| Overview | Bills & income |
| --- | --- |
| Safe-to-spend, risk, 60-day fan chart, what is coming, why | Recurring charges with evidence, flags, keep/cancel, income streams |

| Fix it | Method |
| --- | --- |
| Target safety, invoice reliability, stress test, ranked plans, rehearse | Algorithms, model card, privacy, limitations |

## Tech

Everything is static and runs in the browser. There is no backend, no account, no upload.

```
docs/
  index.html            four views, no framework
  app.js                state, rendering, SVG charts, CSV import
  styles.css            visual system
  engine/
    features.js         char 3-5 gram + word hashing (mirror of ml/features.py)
    classify.js         inference over the exported weights
    csv.js              tolerant statement reader
    ledger.js           merchant keys, recurring detection, income + spend models
    forecast.js         Monte Carlo, quantiles, safe-to-spend
    plan.js             lever search, narration
    selftest.js         30 engine tests, runnable in the tab or in CI
ml/
  features.py           reference featuriser (pinned against the JS one)
  corpus.py             synthetic statement-line corpus (seen / unseen brand pools)
  train.py              numpy logistic regression, temperature calibration, export
  generate_persona.py   the demo persona
  tests/                pytest suite
```

### The forecast, in one paragraph

For each path the engine walks a day at a time. Committed bills land on their next due date and
repeat at their measured interval. Each income stream is due on a date, then arrives after an
exponential delay; with probability `1 − reliability` it slips an entire cycle, which is what an
unpaid invoice actually looks like. Discretionary spending is drawn from the person's own history:
the weekday mean, the observed chance of a zero-spend day, and an empirical multiplier. Risk is
the share of paths that touch zero. Safe-to-spend is found by bisection: the largest daily
allowance that keeps risk at or below 5%.

### Model card

| Measure | Value |
| --- | --- |
| Training data | ~4,800 synthetic statement lines, invented merchants |
| Held-out: unseen brand + descriptive word | **93.4%** accuracy |
| Held-out: unseen bare brand name | **50.2%** accuracy |
| Calibration error (ECE) | 0.021 |
| Confidence temperature | 0.25, fitted on held-out merchants |

The second row is published because it is bad. A classifier that is 93% right on lines with a
descriptive word and 50% right on a bare brand name should not be allowed to move money silently,
so it doesn't: the category only separates committed from discretionary spending, low confidence is
shown as "not sure", and every category is one tap from being corrected.

## Run it

Open `docs/index.html` behind any static server:

```bash
cd docs && python3 -m http.server 8000    # then open http://localhost:8000
```

Retrain the classifier and rebuild the demo persona:

```bash
python3 ml/train.py --out docs/data/classifier.json
python3 ml/generate_persona.py
```

## Tests

```bash
python3 -m pytest ml/tests -q        # featuriser contract, corpus, exported model
```

Open the **Self-check** tab for the JavaScript engine suite (30 tests): pinned feature hashes,
CSV parsing, cadence detection, price-rise and duplicate detection, forecast invariants
(`p10 ≤ p50 ≤ p90`, determinism, monotonicity in balance, monotonicity under cancellation),
safe-to-spend edge cases, and planner ordering.

## Privacy

No network calls after the page loads. No cookies, no local storage, no analytics. A pasted
statement is parsed in memory and is gone when the tab closes. The demo persona, "Maya R.", is
invented — no real account was used to train, test or demonstrate anything here.

## Limits

- Income that never appeared in the history cannot be forecast.
- Seasonal spikes show up only as ordinary variance; December is not modelled as December.
- Weekly CSV layouts with unusual column splits may need editing before import.
- It is a planning aid, not financial advice, and it never moves money.

## Built for SLAY HACKS 2026

Student hackathon, online, December 2026. Solo entry.

MIT licensed.
