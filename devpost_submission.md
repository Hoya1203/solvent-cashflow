# Devpost submission — Solvent

**Hackathon:** SLAY HACKS 2026 (Devpost, student-only, $4,500)
**Deadline:** 2026-12-25 17:00 EST = 2026-12-26 07:00 KST
**Entry:** solo
**Submitted:** 2026-12-08 00:57 KST — Devpost status SUBMITTED (editable until the deadline)

---

## Project name

Solvent

## Elevator pitch (≤200 characters)

Solvent simulates 1,200 versions of your next 60 days, finds the day you run out of money, and prices the cheapest change that prevents it — sometimes a phone call, not a cancellation.

## Tagline

Know your next sixty days before they happen.

---

## About the project

### Inspiration

I am a computer science and finance student in Busan, and most of my friends — including me — do
not get paid on the same day twice. Freelance invoices, part-time shifts, a tutoring gig that pays
when it pays. Every budgeting app I tried answered the wrong question: *what did I spend last
month*. None of them would tell me the thing I actually needed on the 28th of December: **will I
make rent on the 1st, and what is the smallest thing I can change to be sure?**

The finance half of my degree taught me that a number nobody can audit is not a number. The
computer science half taught me that the honest way to answer "will I make rent" is not a line on a
chart but a distribution — one thousand plausible months, and the share of them that go wrong.

Solvent is built for the eight days a year when the calendar and the cash disagree. That is where
the money actually gets lost: not in a latte, but in a $35 overdraft fee because rent left four
days before the invoice arrived.

### What it does

You give it two things: today's balance, and a CSV exported from your bank. It returns:

- **A probability, not a promise.** "In 33 of 100 versions of the next 60 days you go below zero,
  most likely around January 1." The 10th percentile is the plan-able number: four futures out of
  five are better than it.
- **A safe-to-spend figure for the week**, found by bisection: the largest extra daily allowance
  that keeps the chance of dipping below zero at or under 5%.
- **The repeating charges, found by interval analysis** and shown with their own evidence — the
  gaps between charges and the amounts. It flags a subscription that quietly went up $5, a free
  trial that converted, and two cloud storage plans doing the same job.
- **The cheapest fix, priced.** The planner searches every combination of changes it can make —
  cancel a bill, invoice a client earlier, move a due date — re-simulating each combination
  against the same random draws so a before/after difference is the change and not the noise.

For the demo persona, a freelance designer with three clients and fourteen recurring charges, the
answer is deliberately uncomfortable for a subscription-cancelling app:

> 33% chance of going below zero → **three phone calls, no cancellations, 10%**, and the remaining
> 10 points are one client paying late, which needs a buffer of about $1,350 — and the app says so
> instead of pretending the plan fixed everything.

Cancelling is the loudest lever, not the strongest one. Solvent shows what each change does on its
own (cancelling a $55 subscription buys 4 points; moving rent one week buys 18) and never presents
a plan that costs money if a free one works.

### How I built it

**Reading the statement.** Merchant grouping strips card processors, store numbers, dates, phone
numbers and city codes, then keys on the first meaningful tokens. A multinomial logistic regression
over hashed character 3–5 grams and word unigrams assigns one of fifteen categories, so the model
knows what is committed, what is discretionary and what is cancellable. I trained it myself in
NumPy — no scikit-learn, no hosted API — with Adam, label smoothing, and a confidence temperature
fitted on held-out merchants.

**Finding what repeats.** A series is recurring when three or more charges share a merchant, the
median gap matches a weekly, fortnightly, monthly, quarterly or yearly cadence within tolerance,
and at least 55% of the gaps fit it. Month-based rhythms advance on the calendar, so rent on the 1st
stays on the 1st instead of drifting to the 31st. A category decides whether a repeat is a
commitment or a habit: a weekly grocery run is not a subscription, and treating it as one would
both inflate fixed costs and hide the spending from the discretionary pool.

**Simulating.** Each of 1,200 paths walks a day at a time: committed bills land on their next due
date; each invoice stream is due, then arrives after an exponential delay, and with probability
1 − reliability slips a whole cycle, which is what an unpaid invoice actually looks like;
discretionary spending is resampled from the person's own days — the weekday mean, the observed
chance of a zero-spend day, and an empirical multiplier. No normal curve was invented where real
data existed.

**Searching for the fix.** Every scenario reads the same draw bank in the same order (common random
numbers), so a two-point difference is real. The planner walks the levers greedily, and when no
combination reaches the target it bisects for the buffer that would — because sometimes the honest
answer is "this is not a spending problem".

**Shipping it.** Static files on GitHub Pages. No backend, no build step, no framework: the whole
app is ~2,000 lines of vanilla ES modules with hand-drawn SVG charts.

### Challenges

- **Making a simulation trustworthy enough to act on.** A single projection line is easy to draw
  and useless for planning. Moving to a distribution meant every downstream number — safe-to-spend,
  risk, the plan ranking — had to be defined on quantiles instead of values, and safe-to-spend had
  to be solved for rather than read off.
- **Keeping two implementations honest.** The featuriser exists twice, in Python (training) and
  JavaScript (inference). Both test suites pin the same bucket fingerprints, so drift fails a test
  instead of silently changing a category.
- **Resisting a flattering demo.** The first version of the planner "fixed" the shortfall by moving
  invoices earlier — and quietly invented an extra payday, because a shifted schedule produced one
  more occurrence inside the window. The numbers looked great and were wrong. Shifting now skips
  occurrences dated before today, because that money is already in the opening balance.
- **Not over-claiming the model.** Bare brand names it has never seen are classified correctly only
  about half the time. Rather than tune the demo until that disappeared, the app publishes the
  number, shows "not sure" below a confidence floor, and makes every category one tap from being
  corrected — and a category never moves money on its own, only separates committed from
  discretionary spending.

### Accomplishments I am proud of

- A 3-minute demo where every number is produced live by the engine in the repository — no mocked
  screens, no hard-coded results.
- 21 Python tests and 28 in-browser engine tests, including invariants rather than snapshots:
  p10 ≤ p50 ≤ p90 every day, determinism under a seed, cancellations can never raise risk, an
  income shock can never lower it.
- A model card with real held-out numbers: **93.9%** accuracy on unseen merchants with a
  descriptive word, **51.2%** on bare brand names, calibration error **0.013**.
- A "why this number" panel that shows the arithmetic behind every risk figure, and an evidence
  drawer behind every recurring bill.
- Everything runs on-device: no account, no upload, no analytics, no cookie. A pasted statement is
  gone when the tab closes.

### What I learned

That the interesting part of a finance app is not the forecast, it is the decision. And that the
most useful thing an AI feature can do here is be honest about its confidence — the moment the
classifier said "not sure", the interface had to be designed around correction rather than
certainty, and that made the whole product more trustworthy than a percentage point of accuracy
would have.

### What's next

- Model irregular income as a renewal process rather than a fixed cadence with slip probability,
  so a client who pays on a 25–40 day rhythm is modelled as such.
- Let the person pin a bill to a category once, and feed that correction back into a small local
  preference model.
- A weekly check-in that only speaks when a number changes: "your January moved from 12% to 31%".

---

## Built with

javascript, python, numpy, html, css, svg, monte-carlo-simulation, logistic-regression,
on-device-ml, github-pages, csv

## Links

- Live: https://hoya1203.github.io/solvent-cashflow/
- Source: https://github.com/Hoya1203/solvent-cashflow
- Video (unlisted): https://youtu.be/DNo7TNuRx3k
- Devpost entry: https://devpost.com/software/solvent-vkwgnf

## Screenshots to upload

1. `demo_assets/overview.png` — the 60-day distribution, risk, safe-to-spend, what is coming
2. `demo_assets/bills.png` — recurring charges with evidence, price rise, duplicate storage
3. `demo_assets/plan.png` — ranked plans, each change measured on its own, the buffer the app admits it cannot fix
4. `demo_assets/checks.png` — 28/28 engine tests running in the tab
