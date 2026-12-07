/**
 * Ledger analysis: merchant grouping, recurring-payment detection, income
 * modelling and the discretionary spend profile that the forecaster resamples.
 *
 * The algorithms are deliberately simple enough to explain on screen — the app
 * shows the intervals and amounts behind every "recurring" claim, because a
 * wrong recurring bill is a wrong forecast, and the person must be able to see
 * why the app believes it.
 */

import { median, mad, toDay, fromDay, mean, clamp, addDays, addMonths } from './util.js';

const PROCESSOR_TOKENS = new Set([
  'sq', 'tst', 'pos', 'paypal', 'sp', 'dd', 'pp', 'pmt', 'payment', 'purchase',
  'debit', 'card', 'visa', 'mastercard', 'ach', 'eft', 'online', 'web', 'ref',
  'inc', 'llc',
]);

const CADENCES = [
  { name: 'weekly', days: 7, tol: 1.4 },
  { name: 'biweekly', days: 14, tol: 2.0 },
  { name: 'monthly', days: 30.44, tol: 4.0 },
  { name: 'quarterly', days: 91.3, tol: 9.0 },
  { name: 'yearly', days: 365.25, tol: 20.0 },
];

/** Coarse grouping key: the first meaningful tokens of a statement line. */
export function merchantKey(desc) {
  const tokens = String(desc)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((t) => t && !/^\d+$/.test(t) && t.length > 1 && !PROCESSOR_TOKENS.has(t));
  return tokens.slice(0, 3).join(' ') || 'unknown';
}

export function displayName(desc) {
  const cleaned = String(desc)
    .replace(/\s+/g, ' ')
    .replace(/^(SQ|TST|POS|PAYPAL|SP|DD)\s*\*\s*/i, '')
    .trim();
  return cleaned.length > 42 ? `${cleaned.slice(0, 39)}…` : cleaned;
}

/**
 * Score how well a series of day-gaps matches a cadence.
 * Returns {cadence, regularity, medianInterval} or null.
 */
export function matchCadence(intervals) {
  if (intervals.length < 2) return null;
  const med = median(intervals);
  let best = null;
  for (const cadence of CADENCES) {
    if (Math.abs(med - cadence.days) > cadence.tol) continue;
    const within = intervals.filter((i) => Math.abs(i - cadence.days) <= cadence.tol + 1).length;
    const regularity = within / intervals.length;
    if (!best || regularity > best.regularity) {
      best = { cadence, regularity, medianInterval: med };
    }
  }
  if (!best || best.regularity < 0.55) return null;
  return best;
}

/**
 * Advance a date by one cadence, on the calendar for month-based rhythms.
 * Rent on the 1st stays on the 1st; adding 30 days drifts it to the 31st.
 */
export function advanceBy(iso, cadence) {
  switch (cadence) {
    case 'weekly':
      return addDays(iso, 7);
    case 'biweekly':
      return addDays(iso, 14);
    case 'monthly':
      return addMonths(iso, 1);
    case 'quarterly':
      return addMonths(iso, 3);
    case 'yearly':
      return addMonths(iso, 12);
    default:
      return addDays(iso, 30);
  }
}

function nextDueAfter(lastDate, cadence, todayDay) {
  let iso = advanceBy(lastDate, cadence);
  let guard = 0;
  while (toDay(iso) < todayDay && guard < 60) {
    iso = advanceBy(iso, cadence);
    guard += 1;
  }
  return iso;
}

/** Every occurrence of a series inside [start, start+horizon). */
export function nextOccurrences(series, startIso, horizonDays) {
  const start = toDay(startIso);
  const out = [];
  let iso = series.nextDueDate;
  let guard = 0;
  while (toDay(iso) < start && guard < 60) {
    iso = advanceBy(iso, series.cadence);
    guard += 1;
  }
  guard = 0;
  while (toDay(iso) < start + horizonDays && guard < 200) {
    out.push(toDay(iso));
    iso = advanceBy(iso, series.cadence);
    guard += 1;
  }
  return out;
}

// A category decides whether a repeating charge is a commitment or a habit.
// Groceries arrive roughly monthly at the same store; that does not make them a
// bill, and treating them as one would both inflate fixed costs and remove them
// from the discretionary pool the forecaster samples.
const COMMITTED_CATEGORIES = new Set([
  'housing', 'utilities', 'subscription', 'health', 'education', 'transfer', 'debt', 'income',
]);

const JOB_KEYWORDS = [
  ['storage', ['dropbox', 'icloud', 'google one', 'onedrive', 'box', 'mega']],
  ['notes', ['notion', 'evernote', 'craft', 'obsidian']],
  ['streaming', ['streamflix', 'hulu', 'netflix', 'disney', 'hbo', 'prime video', 'apple tv']],
  ['music', ['spotify', 'apple music', 'tidal', 'deezer', 'youtube premium']],
  ['fitness', ['gym', 'fitness', 'peloton', 'classpass']],
  ['cloud ai', ['openai', 'chatgpt', 'claude', 'anthropic', 'perplexity']],
];

export function jobOf(name) {
  const lowered = String(name).toLowerCase();
  for (const [job, words] of JOB_KEYWORDS) {
    if (words.some((w) => lowered.includes(w))) return job;
  }
  return null;
}

/**
 * Detect repeating debits/credits and describe each one.
 * @param {Array} transactions enriched transactions
 * @param {number} todayDay
 */
export function detectRecurring(transactions, todayDay) {
  const groups = new Map();
  for (const tx of transactions) {
    const sign = tx.amount > 0 ? '+' : '-';
    const id = `${tx.key}${sign}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(tx);
  }

  const series = [];
  for (const [id, rows] of groups) {
    if (rows.length < 3) continue;
    rows.sort((a, b) => a.day - b.day);
    const intervals = [];
    for (let i = 1; i < rows.length; i += 1) intervals.push(rows[i].day - rows[i - 1].day);
    const match = matchCadence(intervals);
    if (!match) continue;

    const amounts = rows.map((r) => Math.abs(r.amount));
    const medAmount = median(amounts);
    const spread = medAmount === 0 ? 0 : mad(amounts) / medAmount;
    const last = rows[rows.length - 1];
    const priorAmounts = amounts.slice(0, -1);
    const priorMedian = priorAmounts.length ? median(priorAmounts) : medAmount;

    const priceHike =
      last.amount < 0 &&
      last.category === 'subscription' &&
      amounts.length >= 3 &&
      amounts[amounts.length - 1] > priorMedian * 1.045;
    const trial = amounts.length >= 2 && amounts[0] <= medAmount * 0.25 && medAmount > 3;
    const varies = spread > 0.08;

    const countFactor = Math.min(1, rows.length / 6);
    const amountStability = 1 - Math.min(1, spread / 0.15);
    const confidence = clamp(
      0.5 * match.regularity + 0.3 * countFactor + 0.2 * amountStability,
      0,
      0.99,
    );

    const dayOfMonth = Number(last.date.slice(8, 10));
    series.push({
      id,
      key: last.key,
      name: displayName(last.desc),
      category: last.category,
      sign: last.amount > 0 ? 'in' : 'out',
      cadence: match.cadence.name,
      intervalDays: match.medianInterval,
      amounts,
      amount: medAmount,
      latestAmount: amounts[amounts.length - 1],
      dayOfMonth,
      firstDay: rows[0].day,
      lastDay: last.day,
      lastDate: last.date,
      nextDueDate: nextDueAfter(last.date, match.cadence.name, todayDay),
      nextDueDay: toDay(nextDueAfter(last.date, match.cadence.name, todayDay)),
      occurrences: rows.length,
      confidence,
      committed: COMMITTED_CATEGORIES.has(last.category),
      flags: {
        priceHike,
        priceHikeAmount: priceHike ? amounts[amounts.length - 1] - priorMedian : 0,
        trial,
        varies,
        duplicateOf: null,
      },
      evidence: {
        intervals,
        regularity: match.regularity,
        spread,
      },
      transactions: rows.map((r) => r.id),
    });
  }

  // Two bills doing the same job is money the person can usually get back.
  const activeSubs = series.filter((s) => s.sign === 'out' && s.committed);
  for (const s of activeSubs) {
    const job = jobOf(s.name);
    if (!job) continue;
    const twin = activeSubs.find(
      (o) => o !== s && jobOf(o.name) === job && o.cadence === s.cadence,
    );
    if (twin) {
      const cheaper = s.amount <= twin.amount ? s : twin;
      const pricier = cheaper === s ? twin : s;
      if (!pricier.flags.duplicateOf && !cheaper.flags.duplicateOf) {
        pricier.flags.duplicateOf = cheaper.name;
        pricier.flags.job = job;
      }
    }
  }

  series.sort((a, b) => b.amount - a.amount);
  return series;
}

/**
 * Income model: scheduled streams plus a background trickle of one-off credits.
 */
export function modelIncome(transactions, recurring, spanDays, todayDay) {
  const credits = transactions.filter((t) => t.amount > 0);
  const scheduledIds = new Set(
    recurring.filter((s) => s.sign === 'in').flatMap((s) => s.transactions),
  );
  const streams = recurring
    .filter((s) => s.sign === 'in')
    .map((s) => {
      const amounts = s.amounts;
      const spread = amounts.length > 1 ? (Math.max(...amounts) - Math.min(...amounts)) / median(amounts) : 0;
      return {
        name: s.name,
        amount: s.amount,
        latestAmount: s.latestAmount,
        jitter: spread,
        nextDueDay: s.nextDueDay,
        intervalDays: Math.round(s.intervalDays),
        cadence: s.cadence,
        variability: clamp(spread, 0, 0.5),
      };
    });

  const background = credits.filter((t) => !scheduledIds.has(t.id));
  const backgroundTotal = background.reduce((a, t) => a + t.amount, 0);
  const months = Math.max(1, spanDays / 30.44);

  return {
    streams,
    background: {
      dailyRate: backgroundTotal / Math.max(1, spanDays),
      amounts: background.map((t) => t.amount),
      monthlyAverage: backgroundTotal / months,
      count: background.length,
    },
    monthlyAverage:
      streams.reduce((a, s) => a + (s.amount * 30.44) / s.intervalDays, 0) + backgroundTotal / months,
  };
}

/**
 * Discretionary spend profile: per-weekday mean, probability of a zero day,
 * and the empirical multipliers used to resample each simulated day.
 *
 * Recurring bills, income, transfers and fees are excluded — they are modelled
 * explicitly, and counting them twice would double the forecast.
 */
export function buildSpendProfile(transactions, recurring, spanDays) {
  const exclude = new Set(recurring.flatMap((s) => s.transactions));
  const daily = new Map();
  for (const tx of transactions) {
    if (exclude.has(tx.id)) continue;
    if (tx.amount >= 0) continue;
    if (tx.category === 'transfer') continue;
    const current = daily.get(tx.day) || 0;
    daily.set(tx.day, current + Math.abs(tx.amount));
  }

  const byWeekday = Array.from({ length: 7 }, () => []);
  for (const [day, value] of daily) {
    const weekday = new Date(day * 86400000).getUTCDay();
    byWeekday[weekday].push(value);
  }

  const all = [...daily.values()];
  const overall = all.length ? mean(all) : 0;
  const days = Math.max(7, Math.round(spanDays));
  const zeroDays = days - daily.size;
  const zeroShare = clamp(zeroDays / days, 0, 0.85);

  const weekdayMean = byWeekday.map((values) => (values.length ? mean(values) : overall));
  const weekdayZero = byWeekday.map((values) => clamp(1 - values.length / Math.max(1, Math.round(days / 7)), 0, 0.85));

  const multipliers = all
    .filter((v) => v > 0)
    .map((v) => v / Math.max(1, overall))
    .map((m) => clamp(m, 0.25, 3.5))
    .sort((a, b) => a - b);

  return {
    weekdayMean,
    weekdayZero,
    overallDaily: overall,
    zeroShare,
    multipliers: multipliers.length ? multipliers : [0.6, 0.9, 1.2, 1.6],
    observedDays: daily.size,
    totalObserved: all.reduce((a, b) => a + b, 0),
  };
}

/** Enrich raw transactions once; everything downstream reads this shape. */
export function buildLedger(rawTransactions, classify, todayIso) {
  const todayDay = toDay(todayIso);
  const transactions = rawTransactions.map((raw, index) => {
    const day = toDay(raw.date);
    const result = classify(raw.description);
    const isDebit = raw.amount < 0;
    let category = raw.category || result.category;
    // A debit the text model reads as "income" is a payment to a lender or a
    // client refund, not a payday. Say so instead of letting it count as cash in.
    if (isDebit && category === 'income') category = 'debt';
    return {
      id: raw.id || `t${index}`,
      date: raw.date,
      day,
      desc: raw.description,
      display: displayName(raw.description),
      amount: Math.round(raw.amount * 100) / 100,
      key: merchantKey(raw.description),
      category,
      confidence: result.confidence,
      unsure: result.confidence < 0.72,
      evidence: result.evidence,
      userSet: Boolean(raw.category),
    };
  });
  transactions.sort((a, b) => a.day - b.day || a.id.localeCompare(b.id));

  const firstDay = transactions.length ? transactions[0].day : todayDay - 90;
  const spanDays = todayDay - firstDay;
  const allSeries = detectRecurring(transactions, todayDay);

  // Bills are the committed repeats; habits are repeats that belong in the
  // discretionary pool (a weekly shop is not a subscription).
  const bills = allSeries.filter((s) => s.sign === 'out' && s.committed);
  const habits = allSeries.filter((s) => s.sign === 'out' && !s.committed);
  const recurring = [...bills, ...allSeries.filter((s) => s.sign === 'in')];

  const income = modelIncome(transactions, recurring, spanDays, todayDay);
  const spend = buildSpendProfile(transactions, bills, spanDays);

  return {
    today: todayIso,
    todayDay,
    spanDays,
    from: fromDay(firstDay),
    transactions,
    recurring,
    bills,
    habits,
    income,
    spend,
    totals: {
      income: transactions.filter((t) => t.amount > 0).reduce((a, t) => a + t.amount, 0),
      spend: transactions.filter((t) => t.amount < 0).reduce((a, t) => a + t.amount, 0),
    },
  };
}
