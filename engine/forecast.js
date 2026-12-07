/**
 * Monte Carlo cash-flow forecast.
 *
 * Why simulate instead of a single projection line: irregular income means the
 * question is never "what will my balance be" but "how often does this plan run
 * out". One thousand paths, each a plausible month, answer that directly, and
 * the 10th percentile is the number a person can actually plan a life around.
 *
 * Common random numbers: every scenario (before a fix, after a fix, a stress
 * test) reads the *same* draw bank in the same order. The difference between
 * two scenarios is then the effect of the change, not the effect of noise —
 * variance reduction that matters because the differences we report are a few
 * percentage points.
 */

import { fromDay, toDay, rng, quantile, clamp } from './util.js';
import { nextOccurrences } from './ledger.js';

const DEFAULT_PATHS = 1200;
const DEFAULT_HORIZON = 60;

/** Deterministic noise bank: paths x days x channels, generated once. */
export function makeDrawBank({ paths, days, channels, seed = 20261208 }) {
  const random = rng(seed);
  const bank = new Float32Array(paths * days * channels);
  for (let i = 0; i < bank.length; i += 1) bank[i] = random();
  return { bank, paths, days, channels };
}

function buildBillSchedule(recurring, startDay, days, actions, billShifts) {
  const schedule = Array.from({ length: days }, () => []);
  const cancelled = actions?.cancelled || new Set();
  const reduced = actions?.reduced || new Map();
  const shifts = billShifts || {};
  for (const bill of recurring) {
    if (bill.sign !== 'out') continue;
    if (cancelled.has(bill.id)) continue;
    const factor = reduced.get(bill.id) ?? 1;
    const amount = bill.amount * factor;
    const shift = shifts[bill.id] || 0;
    for (const due of nextOccurrences(bill, fromDay(startDay), days)) {
      const index = due + shift - startDay;
      if (index >= 0 && index < days) schedule[index].push({ id: bill.id, amount });
    }
  }
  return schedule;
}

/**
 * @param {object} ledger
 * @param {object} config
 * @returns {object} forecast
 */
export function simulate(ledger, config = {}) {
  const paths = config.paths || DEFAULT_PATHS;
  const horizon = config.horizonDays || DEFAULT_HORIZON;
  const startDay = config.startDay ?? ledger.todayDay;
  const seed = config.seed ?? 20261208;
  const balance0 = config.startBalance ?? 0;
  const dailyExtra = config.dailyExtra || 0;
  const reliability = config.incomeReliability ?? 0.88;
  const delayMean = config.incomeDelayMean ?? 3.2;
  const actions = config.actions || {};
  const stress = config.stress || {};
  const incomeShock = stress.incomeShock ?? 1;
  const extraExpense = stress.extraExpense || 0;
  const extraExpenseDay = startDay + Math.round(horizon * 0.45);
  const draws = config.draws || makeDrawBank({ paths, days: horizon, channels: 2 + ledger.income.streams.length * 4, seed });

  const shifts = config.incomeShifts || {};
  const streams = ledger.income.streams.map((s, index) => ({
    ...s,
    amount: s.amount * incomeShock,
    nextDueDay: s.nextDueDay + (shifts[index] || 0),
  }));
  const bills = buildBillSchedule(ledger.recurring, startDay, horizon, actions, config.billShifts);

  const { weekdayMean, weekdayZero, multipliers } = ledger.spend;
  const zeroFloor = ledger.spend.overallDaily > 0 ? 0 : 1;

  const balances = [];
  for (let p = 0; p < paths; p += 1) {
    let balance = balance0;
    // One pending arrival and one next-due date per stream, per path: an invoice
    // stream pays repeatedly, not once.
    const pending = new Array(streams.length).fill(-1);
    const due = streams.map((stream) => stream.nextDueDay);
    const backgroundDaily = ledger.income.background.dailyRate || 0;
    const row = new Float32Array(horizon);
    let cursor = p * draws.days * draws.channels;

    for (let d = 0; d < horizon; d += 1) {
      const weekday = new Date((startDay + d) * 86400000).getUTCDay();

      // 1. Committed bills.
      for (const bill of bills[d]) balance -= bill.amount;

      // 2. Income: decide lateness on the due day, credit on the arrival day,
      //    then schedule the next invoice in the stream.
      for (let s = 0; s < streams.length; s += 1) {
        const stream = streams[s];
        const uDelay = draws.bank[cursor];
        const uOnTime = draws.bank[cursor + 1];
        const uAmount = draws.bank[cursor + 2];
        const uAmount2 = draws.bank[cursor + 3];
        cursor += 4;
        if (pending[s] === -1 && due[s] <= startDay + d) {
          const exponential = -Math.log(clamp(uDelay, 0.0001, 0.9999)) * delayMean;
          let delay = Math.round(exponential);
          if (uOnTime > reliability) delay += stream.intervalDays;
          const arrival = due[s] + delay;
          due[s] += Math.round(stream.intervalDays);
          // A payment dated before today is already inside the opening balance.
          // Moving a schedule earlier must not invent an extra payday.
          if (arrival >= startDay) pending[s] = arrival;
        }
        if (pending[s] === startDay + d) {
          const noise = (uAmount + uAmount2 - 1) * 2; // ~[-1, 1]
          const amount = Math.max(0, stream.amount * (1 + noise * stream.variability * 0.8));
          balance += amount;
          pending[s] = -1;
        }
      }

      // Small one-off payouts that never formed a stream are carried at their
      // observed daily average rather than at zero.
      if (backgroundDaily) balance += backgroundDaily;

      // 3. Discretionary spending, bootstrapped from the person's own days.
      const uZero = draws.bank[cursor];
      const uMult = draws.bank[cursor + 1];
      cursor += 2;
      const zeroChance = clamp(weekdayZero[weekday] + zeroFloor, 0, 0.9);
      if (uZero > zeroChance) {
        const mult = multipliers[Math.floor(uMult * multipliers.length) % multipliers.length];
        const expected = weekdayMean[weekday] / Math.max(0.15, 1 - zeroChance);
        balance -= Math.max(0, expected * mult + dailyExtra);
      }

      if (startDay + d === extraExpenseDay) balance -= extraExpense;

      row[d] = balance;
    }
    balances.push(row);
  }

  // Day-by-day quantiles and risk.
  const days = [];
  const riskByDay = [];
  let firstRiskIndex = -1;
  for (let d = 0; d < horizon; d += 1) {
    const column = new Float64Array(paths);
    let below = 0;
    for (let p = 0; p < paths; p += 1) {
      const value = balances[p][d];
      column[p] = value;
      if (value < 0) below += 1;
    }
    column.sort();
    const risk = below / paths;
    riskByDay.push(risk);
    if (risk >= 0.1 && firstRiskIndex === -1) firstRiskIndex = d;
    days.push({
      date: fromDay(startDay + d),
      day: startDay + d,
      p10: quantile(column, 0.1),
      p25: quantile(column, 0.25),
      p50: quantile(column, 0.5),
      p75: quantile(column, 0.75),
      p90: quantile(column, 0.9),
      risk,
    });
  }

  let probNegative = 0;
  let worstP10 = Infinity;
  for (let p = 0; p < paths; p += 1) {
    let min = Infinity;
    for (let d = 0; d < horizon; d += 1) min = Math.min(min, balances[p][d]);
    if (min < 0) probNegative += 1;
    worstP10 = Math.min(worstP10, min);
  }
  probNegative /= paths;

  return {
    config: { startBalance: balance0, horizonDays: horizon, paths, seed, dailyExtra, reliability, stress },
    days,
    riskByDay,
    stats: {
      probNegative,
      firstRiskDate: firstRiskIndex >= 0 ? days[firstRiskIndex].date : null,
      firstRiskIndex,
      minP10: Math.min(...days.map((d) => d.p10)),
      endP10: days[days.length - 1].p10,
      endP50: days[days.length - 1].p50,
      worstPathMin: worstP10,
    },
    bills,
  };
}

/**
 * Largest extra daily allowance that keeps the chance of a negative balance at
 * or below the target. Bisection, so it is exact to a cent-ish for the model.
 */
export function safeToSpend(ledger, config = {}, target = 0.05) {
  const paths = config.paths || 400;
  const horizon = config.horizonDays || DEFAULT_HORIZON;
  const draws = makeDrawBank({
    paths,
    days: horizon,
    channels: 2 + ledger.income.streams.length * 4,
    seed: (config.seed ?? 20261208) + 1,
  });
  let lo = 0;
  let hi = Math.max(20, config.startBalance ?? 0);
  const base = { ...config, paths, horizonDays: horizon, draws, dailyExtra: 0 };
  if (simulate(ledger, base).stats.probNegative > target) return 0;
  for (let i = 0; i < 11; i += 1) {
    const mid = (lo + hi) / 2;
    const result = simulate(ledger, { ...base, dailyExtra: mid });
    if (result.stats.probNegative <= target) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 100) / 100;
}

/** Cost of one extra day of delay on every income stream, in percentages. */
export function incomeSensitivity(ledger, config = {}) {
  const base = simulate(ledger, config).stats.probNegative;
  const late = simulate(ledger, { ...config, incomeDelayMean: (config.incomeDelayMean ?? 3.2) + 7 });
  const rel90 = simulate(ledger, { ...config, incomeReliability: 0.75 });
  return {
    base,
    oneWeekLater: late.stats.probNegative,
    reliability75: rel90.stats.probNegative,
  };
}
