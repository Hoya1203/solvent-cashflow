/**
 * The planner: search the small space of "bills I could actually cancel" and
 * report what each combination does to the probability of running out.
 *
 * Two deliberate rules keep this honest:
 *  1. A locked bill (the person pressed "keep") is never proposed.
 *  2. Every plan reports the dollars it costs *and* the risk it removes, so the
 *     app can rank by "cheapest thing that gets you safe", not by "biggest
 *     saving" — a plan that saves $200 by cancelling something you need is not
 *     advice, it is arithmetic.
 */

import { simulate } from './forecast.js';
import { fmtDate, money, median } from './util.js';

const CANCELLABLE = new Set(['subscription', 'entertainment']);

export function candidatesFor(ledger, locks = new Set()) {
  return ledger.recurring
    .filter((s) => s.sign === 'out')
    .filter((s) => CANCELLABLE.has(s.category) || s.flags.duplicateOf)
    .filter((s) => !locks.has(s.id))
    .filter((s) => s.amount >= 3)
    .filter((s) => s.cadence !== 'weekly')
    .map((s) => ({
      id: s.id,
      name: s.name,
      amount: s.amount,
      cadence: s.cadence,
      monthly: (s.amount * 30.44) / s.intervalDays,
      category: s.category,
      duplicateOf: s.flags.duplicateOf,
      priceHike: s.flags.priceHike,
      trial: s.flags.trial,
    }))
    .sort((a, b) => b.monthly - a.monthly);
}

function combinations(items, size) {
  const out = [];
  const walk = (start, picked) => {
    if (picked.length === size) {
      out.push([...picked]);
      return;
    }
    for (let i = start; i < items.length; i += 1) {
      picked.push(items[i]);
      walk(i + 1, picked);
      picked.pop();
    }
  };
  walk(0, []);
  return out;
}

export function monthlySaving(list) {
  return list.reduce((acc, item) => acc + item.monthly, 0);
}

/**
 * Evaluate one combination of cancelled bills.
 */
export function evaluatePlan(ledger, baseConfig, list) {
  const cancelled = new Set(list.map((item) => item.id));
  const forecast = simulate(ledger, {
    ...baseConfig,
    actions: { ...(baseConfig.actions || {}), cancelled },
  });
  return {
    actions: list,
    cancelled,
    risk: forecast.stats.probNegative,
    firstRiskDate: forecast.stats.firstRiskDate,
    minP10: forecast.stats.minP10,
    monthlySaving: monthlySaving(list),
    forecast,
  };
}

/** Actions a person can actually take, ranked by what they cost. */
export function leversFor(ledger, locks = new Set()) {
  const cancels = candidatesFor(ledger, locks).map((c) => ({
    type: 'cancel',
    key: `cancel:${c.id}`,
    id: c.id,
    name: c.name,
    monthly: c.monthly,
    amount: c.amount,
    cadence: c.cadence,
    duplicateOf: c.duplicateOf,
    priceHike: c.priceHike,
    trial: c.trial,
    label: `Cancel ${c.name}`,
  }));
  const shifts = ledger.income.streams
    .filter((s) => s.cadence === 'monthly' || s.cadence === 'biweekly')
    .map((s, index) => ({
      type: 'shift',
      key: `shift:${index}`,
      index,
      name: s.name,
      days: -10,
      amount: s.amount,
      monthly: 0,
      label: `Invoice ${s.name} 10 days earlier`,
    }));
  // Moving a due date is free and often more powerful than cancelling: rent
  // landing four days before an invoice is a timing problem, not a spending one.
  const billShifts = [...ledger.recurring]
    .filter((s) => s.sign === 'out' && s.intervalDays >= 25)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 2)
    .map((s) => ({
      type: 'billShift',
      key: `bill:${s.id}`,
      id: s.id,
      name: s.name,
      days: 7,
      amount: s.amount,
      monthly: 0,
      label: `Move ${s.name} one week later`,
    }));
  return [...cancels, ...shifts, ...billShifts];
}

function applyLever(state, lever) {
  if (lever.type === 'cancel') {
    const cancelled = new Set(state.cancelled);
    cancelled.add(lever.id);
    return { ...state, cancelled, chosen: [...state.chosen, lever] };
  }
  if (lever.type === 'billShift') {
    const billShifts = { ...state.billShifts, [lever.id]: lever.days };
    return { ...state, billShifts, chosen: [...state.chosen, lever] };
  }
  const shifts = { ...state.shifts, [lever.index]: lever.days };
  return { ...state, shifts, chosen: [...state.chosen, lever] };
}

function stateToConfig(baseConfig, state) {
  return {
    ...baseConfig,
    actions: { ...(baseConfig.actions || {}), cancelled: state.cancelled },
    incomeShifts: state.shifts,
    billShifts: state.billShifts,
  };
}

/**
 * Greedy search over the levers, re-simulating at every step.
 *
 * Greedy rather than exhaustive for two reasons: the space of 3-of-9 actions is
 * still 129 combinations at ~40 ms each, and a plan with four changes is not a
 * plan anyone will do. Each step is scored by the risk it actually removes,
 * measured against the same random draws as the step before it.
 */
export function optimize(ledger, baseConfig, options = {}) {
  const target = options.target ?? 0.05;
  const locks = options.locks || new Set();
  const maxSteps = options.maxSteps || 4;
  const minDrop = options.minDrop ?? 0.01;

  const baseline = simulate(ledger, baseConfig);
  const baseRisk = baseline.stats.probNegative;
  const levers = leversFor(ledger, locks);

  // What each change does on its own, before any combination. This is what
  // makes the advice legible: "cancelling Adobe buys you 2 points, moving rent
  // buys you 20".
  const single = levers.map((lever) => {
    const forecast = simulate(ledger, stateToConfig(baseConfig, applyLever(
      { cancelled: new Set(), shifts: {}, billShifts: {}, chosen: [] },
      lever,
    )));
    return { lever, risk: forecast.stats.probNegative, drop: baseRisk - forecast.stats.probNegative };
  }).sort((a, b) => b.drop - a.drop);

  let state = { cancelled: new Set(), shifts: {}, billShifts: {}, chosen: [] };
  let currentRisk = baseRisk;
  const plans = [];
  const evaluated = [];

  if (baseRisk > target) {
    for (let step = 0; step < maxSteps; step += 1) {
      const remaining = levers.filter((lever) => !state.chosen.some((c) => c.key === lever.key));
      let best = null;
      for (const lever of remaining) {
        const nextState = applyLever(state, lever);
        const forecast = simulate(ledger, stateToConfig(baseConfig, nextState));
        const risk = forecast.stats.probNegative;
        const drop = currentRisk - risk;
        evaluated.push({ lever: lever.key, risk, drop });
        if (!best || risk < best.risk) {
          best = { lever, nextState, forecast, risk, drop };
        }
      }
      // The first step is accepted for any measurable gain, so the screen
      // never says "nothing to do" while risk is still above target.
      if (!best || best.drop < (plans.length === 0 ? 0.001 : minDrop)) break;

      state = best.nextState;
      currentRisk = best.risk;
      const monthlySaving = state.chosen
        .filter((l) => l.type === 'cancel')
        .reduce((acc, l) => acc + l.monthly, 0);
      plans.push({
        steps: [...state.chosen],
        risk: currentRisk,
        drop: baseRisk - currentRisk,
        monthlySaving,
        minP10: best.forecast.stats.minP10,
        firstRiskDate: best.forecast.stats.firstRiskDate,
        forecast: best.forecast,
        reachesTarget: currentRisk <= target,
      });
      if (currentRisk <= target) break;
    }
  }

  const cheapest = plans.find((p) => p.reachesTarget) || null;

  // When no combination of levers reaches the target, the remaining risk is the
  // invoice itself: no cancellation saves you from a client paying a month
  // late. The honest answer is a number, so find the buffer that would.
  let bufferNeeded = null;
  let bufferRisk = null;
  if (!cheapest && baseRisk > target) {
    const lastState = state;
    const config = stateToConfig(baseConfig, lastState);
    let lo = 0;
    let hi = Math.max(1500, (baseConfig.startBalance || 0) * 2, ledger.income.monthlyAverage || 2000);
    const atHi = simulate(ledger, { ...config, startBalance: (baseConfig.startBalance || 0) + hi });
    if (atHi.stats.probNegative <= target) {
      for (let i = 0; i < 9; i += 1) {
        const mid = (lo + hi) / 2;
        const probe = simulate(ledger, { ...config, startBalance: (baseConfig.startBalance || 0) + mid });
        if (probe.stats.probNegative <= target) hi = mid;
        else lo = mid;
      }
      bufferNeeded = Math.ceil(hi / 50) * 50;
      bufferRisk = simulate(ledger, { ...config, startBalance: (baseConfig.startBalance || 0) + bufferNeeded }).stats.probNegative;
    }
  }

  return {
    baseRisk,
    baseStats: baseline.stats,
    target,
    levers,
    single,
    plans,
    cheapest,
    bufferNeeded,
    bufferRisk,
    solved: Boolean(cheapest),
    considered: evaluated.length,
    reachable: plans.length ? plans[plans.length - 1].risk : baseRisk,
  };
}

/**
 * Deterministic explanation of *why* the risk exists, with the numbers that
 * produce it. This is the sentence the person can check by hand.
 */
export function narrate(ledger, forecast, startBalance, currency = 'USD') {
  const moneyFmt = (v) => money(v, currency, { digits: currency === 'KRW' ? 0 : 0 });
  const riskDay = forecast.stats.firstRiskDate
    ? forecast.days[forecast.stats.firstRiskIndex]
    : null;
  const upcoming = [];
  for (const bill of ledger.recurring.filter((s) => s.sign === 'out')) {
    if (bill.nextDueDay <= ledger.todayDay + forecast.config.horizonDays) {
      upcoming.push(bill);
    }
  }
  upcoming.sort((a, b) => a.nextDueDay - b.nextDueDay);

  const drivers = [];
  if (!riskDay) {
    // No risk day: show what the next three weeks actually cost.
    for (const bill of upcoming.slice(0, 3)) {
      drivers.push({
        label: bill.name,
        amount: -bill.amount,
        date: new Date(bill.nextDueDay * 86400000).toISOString().slice(0, 10),
        kind: 'bill',
      });
    }
  }
  if (riskDay) {
    const windowStart = riskDay.day - 12;
    const near = upcoming.filter((b) => b.nextDueDay >= windowStart && b.nextDueDay <= riskDay.day + 3);
    for (const bill of near.slice(0, 3)) {
      drivers.push({
        label: bill.name,
        amount: -bill.amount,
        date: bill.nextDueDay ? new Date(bill.nextDueDay * 86400000).toISOString().slice(0, 10) : riskDay.date,
        kind: 'bill',
      });
    }
  }

  const incomeStreams = ledger.income.streams
    .map((s) => ({ ...s, date: new Date(s.nextDueDay * 86400000).toISOString().slice(0, 10) }))
    .sort((a, b) => a.nextDueDay - b.nextDueDay);
  if (incomeStreams.length) {
    const first = incomeStreams[0];
    drivers.push({
      label: `${first.name} invoice`,
      amount: first.amount,
      date: first.date,
      kind: 'income',
    });
  }

  const fixedMonthly = upcoming
    .filter((b) => b.cadence === 'monthly')
    .reduce((a, b) => a + b.amount, 0);

  let headline;
  if (forecast.stats.probNegative < 0.02) {
    headline = `Your next ${forecast.config.horizonDays} days are covered. The lowest 10% case ends at ${moneyFmt(forecast.stats.endP10)}.`;
  } else if (riskDay) {
    const p = Math.round(forecast.stats.probNegative * 100);
    headline = `In ${p} of 100 versions of the next ${forecast.config.horizonDays} days you go below zero — most likely around ${fmtDate(riskDay.date)}.`;
  } else {
    headline = `You hold a ${Math.round(forecast.stats.probNegative * 100)}% chance of dipping below zero somewhere in the next ${forecast.config.horizonDays} days.`;
  }

  const startText = `Starting from ${moneyFmt(startBalance)} today, about ${moneyFmt(fixedMonthly)}/month of it is already spoken for by recurring bills${
    incomeStreams.length ? `, against ${incomeStreams.length} expected invoice${incomeStreams.length > 1 ? 's' : ''}` : ''
  }.`;

  return {
    headline,
    startText,
    drivers,
    medianEnd: forecast.stats.endP50,
    p10End: forecast.stats.endP10,
    lowestP10: forecast.stats.minP10,
  };
}

/** Monthly fixed cost, used in the summary cards. */
export function fixedMonthly(ledger) {
  return ledger.recurring
    .filter((s) => s.sign === 'out')
    .reduce((acc, s) => acc + (s.amount * 30.44) / s.intervalDays, 0);
}

export function typicalMonthlyVariable(ledger) {
  return ledger.spend.overallDaily * 30.44;
}

export { median };
