/**
 * Engine self-tests. Run from the Self-check tab, or headlessly in CI.
 *
 * They are deliberately about invariants rather than snapshots of output: the
 * vector buckets are pinned (so the JS featuriser cannot drift from the Python
 * one), while the forecast tests assert properties a correct forecast must have
 * — p10 <= p50 <= p90, determinism, and that removing a bill cannot make the
 * future worse under common random numbers.
 */

import { normalizeText, vectorize, CHAR_DIM, DIM } from './features.js';
import { parseCSV, parseAmount, parseDate } from './csv.js';
import { merchantKey, buildLedger, detectRecurring, matchCadence } from './ledger.js';
import { simulate, safeToSpend, makeDrawBank } from './forecast.js';
import { optimize } from './plan.js';
import { toDay, fromDay, quantile, money, median } from './util.js';

/* A small, hand-written statement: 110 days, one rent, one repeating bill that
   went up, two storage subscriptions, irregular invoices and everyday spend. */
function fixture() {
  const rows = [];
  const add = (date, description, amount) => rows.push({ date, description, amount });
  const rent = ['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'];
  rent.forEach((d) => add(d, 'RENT HARBORVIEW APTS #4B', -1800));
  const adobe = [['2026-08-14', -54.99], ['2026-09-14', -54.99], ['2026-10-14', -59.99], ['2026-11-14', -59.99]];
  adobe.forEach(([d, amount]) => add(d, 'ADOBE CREATIVE CLOUD', amount));
  ['2026-08-19', '2026-09-19', '2026-10-19', '2026-11-19'].forEach((d) => add(d, 'DROPBOX PLUS', -11.99));
  ['2026-08-27', '2026-09-27', '2026-10-27', '2026-11-27'].forEach((d) => add(d, 'GOOGLE ONE STORAGE', -9.99));
  ['2026-08-14', '2026-09-15', '2026-10-15', '2026-11-13'].forEach((d) => add(d, 'NORTHWIND STUDIO INVOICE', 3000));
  ['2026-08-05', '2026-09-05', '2026-10-05', '2026-11-04'].forEach((d) => add(d, 'ELM AND CO INVOICE', 1200));
  const groceries = ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31',
    '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12',
    '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23',
    '2026-11-30', '2026-12-07'];
  groceries.forEach((d, i) => add(d, i % 2 ? 'TRADER JOES #552' : 'WHOLE FOODS MKT #10234', -(60 + (i % 5) * 9)));
  for (let i = 0; i < 30; i += 1) {
    const day = fromDay(toDay('2026-08-02') + i * 3);
    add(day, i % 2 ? 'BLUE BOTTLE COFFEE' : 'CHIPOTLE', -(6 + (i % 4) * 3));
  }
  return rows;
}

function makeFixtureLedger(classifier) {
  return buildLedger(fixture(), classifier, '2026-12-08');
}

const results = [];
function test(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail: detail || '' });
  } catch (error) {
    results.push({ name, ok: false, detail: String(error.message || error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function close(a, b, tol = 1e-9) {
  return Math.abs(a - b) <= tol;
}

/* --------------------------------------------------------------- suite */

export function runSelfTests({ model, classifier } = {}) {
  results.length = 0;

  test('featuriser: pinned buckets for "OVERDRAFT FEE"', () => {
    const vec = vectorize('OVERDRAFT FEE');
    assert(vec.size === 38, `expected 38 buckets, got ${vec.size}`);
    for (const [bucket, value] of [[51, 0.162221], [102, 0.162221], [287, 0.162221]]) {
      assert(close(vec.get(bucket), value, 1e-6), `bucket ${bucket} = ${vec.get(bucket)}`);
    }
    return '3 buckets match Python';
  });

  test('featuriser: pinned buckets for a noisy line', () => {
    const vec = vectorize('SQ *BLUE BOTTLE COFFEE 12/03');
    assert(vec.size === 83, `expected 83 buckets, got ${vec.size}`);
    assert(close(vec.get(79), 0.183792, 1e-6), `bucket 79 = ${vec.get(79)}`);
    return '83 buckets, values match';
  });

  test('featuriser: vector is unit length and sparse', () => {
    const vec = vectorize('ADOBE CREATIVE CLOUD 800-833-6687');
    let norm = 0;
    for (const v of vec.values()) norm += v * v;
    assert(close(Math.sqrt(norm), 1, 1e-9), `norm ${Math.sqrt(norm)}`);
    assert(vec.size < 300, 'vector unexpectedly dense');
    return `${vec.size} live buckets`;
  });

  test('featuriser: normalisation strips punctuation and case', () => {
    assert(normalizeText('  SQ *BLUE   BOTTLE!! ') === 'sq blue bottle', normalizeText('  SQ *BLUE   BOTTLE!! '));
    return 'ok';
  });

  test('featuriser: char and word hash spaces are disjoint', () => {
    assert(DIM === CHAR_DIM + 384, 'dimension mismatch');
    return `${CHAR_DIM} + 384`;
  });

  test('csv: reads date,description,amount', () => {
    const parsed = parseCSV('Date,Description,Amount\n2026-11-02,BLUE BOTTLE COFFEE,-6.50\n2026-11-03,INVOICE PAYMENT,"1,200.00"');
    assert(parsed.transactions.length === 2, 'row count');
    assert(parsed.transactions[0].amount === -6.5, 'negative amount');
    assert(parsed.transactions[1].amount === 1200, 'quoted thousands');
    return '2 rows';
  });

  test('csv: reads debit and credit columns', () => {
    const parsed = parseCSV('Transaction Date,Description,Debit,Credit\n11/02/2026,COFFEE,6.50,\n11/03/2026,PAYOUT,,900.00');
    assert(parsed.transactions.length === 2, 'row count');
    assert(parsed.transactions[0].amount === -6.5, 'debit is negative');
    assert(parsed.transactions[1].amount === 900, 'credit is positive');
    return 'debit/credit mapped';
  });

  test('csv: parenthesised amounts are negative', () => {
    assert(parseAmount('(45.00)') === -45, 'parentheses');
    assert(parseAmount('45.00-') === -45, 'trailing minus');
    assert(parseAmount('$1,234.56') === 1234.56, 'currency symbol');
    return 'ok';
  });

  test('csv: dates in three common formats', () => {
    assert(parseDate('2026-11-02') === '2026-11-02', 'iso');
    assert(parseDate('11/02/2026') === '2026-11-02', 'us');
    assert(parseDate('02/11/2026') === '2026-02-11', 'ambiguous defaults to month-first');
    return 'ok';
  });

  test('csv: unreadable rows are counted, not dropped silently', () => {
    const parsed = parseCSV('Date,Description,Amount\n2026-11-02,COFFEE,-6.50\nnot-a-date,BROKEN,xx');
    assert(parsed.transactions.length === 1, 'kept the good row');
    assert(parsed.skipped === 1, 'counted the bad row');
    assert(parsed.issues.length === 1, 'reported the problem');
    return '1 skipped, reported';
  });

  test('ledger: merchant keys survive store numbers and dates', () => {
    const a = merchantKey('SQ *BLUE BOTTLE COFFEE 12/03');
    const b = merchantKey('BLUE BOTTLE COFFEE #221 11/19 SEATTLE WA');
    assert(a === b, `${a} !== ${b}`);
    return a;
  });

  test('ledger: cadence matching accepts monthly and rejects noise', () => {
    const monthly = matchCadence([30, 31, 30, 29]);
    assert(monthly && monthly.cadence.name === 'monthly', 'monthly not matched');
    const noise = matchCadence([3, 17, 44, 2]);
    assert(noise === null, 'noise matched a cadence');
    return 'monthly ok, noise rejected';
  });

  test('ledger: finds rent as monthly and reads its confidence', () => {
    const ledger = makeFixtureLedger(classifier);
    const rent = ledger.recurring.find((s) => /RENT/i.test(s.name));
    assert(rent, 'rent not detected');
    assert(rent.cadence === 'monthly', rent.cadence);
    assert(rent.amount === 1800, String(rent.amount));
    assert(rent.confidence > 0.7, `confidence ${rent.confidence}`);
    return `monthly, ${rent.occurrences} charges, confidence ${rent.confidence.toFixed(2)}`;
  });

  test('ledger: flags the price rise on a subscription', () => {
    const ledger = makeFixtureLedger(classifier);
    const adobe = ledger.recurring.find((s) => /ADOBE/i.test(s.name));
    assert(adobe, 'adobe not detected');
    assert(adobe.flags.priceHike, 'price hike missed');
    assert(adobe.latestAmount === 59.99, String(adobe.latestAmount));
    return `+${adobe.flags.priceHikeAmount.toFixed(2)}`;
  });

  test('ledger: notices two storage subscriptions doing one job', () => {
    const ledger = makeFixtureLedger(classifier);
    const duplicated = ledger.recurring.filter((s) => s.flags.duplicateOf);
    assert(duplicated.length === 1, `expected 1 duplicate, got ${duplicated.length}`);
    assert(/DROPBOX|GOOGLE/i.test(duplicated[0].name), duplicated[0].name);
    return duplicated[0].name;
  });

  test('ledger: income streams keep their variability', () => {
    const ledger = makeFixtureLedger(classifier);
    assert(ledger.income.streams.length >= 2, `streams ${ledger.income.streams.length}`);
    const northwind = ledger.income.streams.find((s) => /NORTHWIND/i.test(s.name));
    assert(northwind, 'northwind missing');
    assert(northwind.amount > 2500, String(northwind.amount));
    return `${ledger.income.streams.length} streams`;
  });

  test('classifier: known merchants land in the right category', () => {
    if (!classifier) return 'skipped (no model)';
    const cases = [
      ['ADOBE CREATIVE CLOUD 800-833-6687', 'subscription'],
      ['RENT HARBORVIEW APTS #4B', 'housing'],
      ['UPWORK PAYOUT', 'income'],
      ['STARBUCKS #08812', 'dining'],
      ['OVERDRAFT FEE', 'fees'],
    ];
    const wrong = cases.filter(([text, expected]) => classifier(text).category !== expected);
    assert(wrong.length === 0, wrong.map(([t, e]) => `${t} -> ${classifier(t).category} (want ${e})`).join('; '));
    return `${cases.length}/${cases.length} correct`;
  });

  test('classifier: confidence stays in [0,1] and evidence cites letters', () => {
    if (!classifier) return 'skipped (no model)';
    const result = classifier('SQ *BLUE BOTTLE COFFEE 12/03');
    assert(result.confidence > 0 && result.confidence <= 1, String(result.confidence));
    assert(result.evidence.length > 0, 'no evidence returned');
    assert(result.evidence.every((e) => /[a-z]/i.test(e.token)), 'evidence has no letters');
    return `${result.category} ${(result.confidence * 100).toFixed(0)}%`;
  });

  test('forecast: p10 <= p50 <= p90 every day', () => {
    const ledger = makeFixtureLedger(classifier);
    const forecast = simulate(ledger, { startBalance: 1500, horizonDays: 45, paths: 300, seed: 5 });
    for (const day of forecast.days) {
      assert(day.p10 <= day.p50 + 1e-6, `${day.date} p10>p50`);
      assert(day.p50 <= day.p90 + 1e-6, `${day.date} p50>p90`);
    }
    return `${forecast.days.length} days ordered`;
  });

  test('forecast: same seed, same answer', () => {
    const ledger = makeFixtureLedger(classifier);
    const config = { startBalance: 1500, horizonDays: 40, paths: 400, seed: 77 };
    const a = simulate(ledger, config);
    const b = simulate(ledger, config);
    assert(a.stats.probNegative === b.stats.probNegative, 'risk differs between runs');
    assert(a.stats.minP10 === b.stats.minP10, 'p10 differs between runs');
    return `risk ${(a.stats.probNegative * 100).toFixed(1)}% stable`;
  });

  test('forecast: more starting balance never increases risk', () => {
    const ledger = makeFixtureLedger(classifier);
    const draws = makeDrawBank({ paths: 500, days: 50, channels: 2 + ledger.income.streams.length * 4, seed: 9 });
    const low = simulate(ledger, { startBalance: 300, horizonDays: 50, paths: 500, draws });
    const high = simulate(ledger, { startBalance: 3000, horizonDays: 50, paths: 500, draws });
    assert(high.stats.probNegative <= low.stats.probNegative, 'more money made risk worse');
    return `${(low.stats.probNegative * 100).toFixed(0)}% -> ${(high.stats.probNegative * 100).toFixed(0)}%`;
  });

  test('forecast: cancelling a bill cannot raise the risk', () => {
    const ledger = makeFixtureLedger(classifier);
    const draws = makeDrawBank({ paths: 600, days: 50, channels: 2 + ledger.income.streams.length * 4, seed: 11 });
    const config = { startBalance: 900, horizonDays: 50, paths: 600, draws };
    const before = simulate(ledger, config);
    const adobe = ledger.recurring.find((s) => /ADOBE/i.test(s.name));
    const after = simulate(ledger, { ...config, actions: { cancelled: new Set([adobe.id]) } });
    assert(after.stats.probNegative <= before.stats.probNegative + 1e-9, 'cancelling increased risk');
    return `${(before.stats.probNegative * 100).toFixed(0)}% -> ${(after.stats.probNegative * 100).toFixed(0)}%`;
  });

  test('forecast: an income shock raises the risk', () => {
    const ledger = makeFixtureLedger(classifier);
    const draws = makeDrawBank({ paths: 500, days: 50, channels: 2 + ledger.income.streams.length * 4, seed: 13 });
    const config = { startBalance: 900, horizonDays: 50, paths: 500, draws };
    const normal = simulate(ledger, config);
    const shocked = simulate(ledger, { ...config, stress: { incomeShock: 0.7 } });
    assert(shocked.stats.probNegative >= normal.stats.probNegative, 'a 30% income cut lowered risk');
    return `${(normal.stats.probNegative * 100).toFixed(0)}% -> ${(shocked.stats.probNegative * 100).toFixed(0)}%`;
  });

  test('forecast: safe-to-spend is zero when already short', () => {
    const ledger = makeFixtureLedger(classifier);
    const allowance = safeToSpend(ledger, { startBalance: -100, horizonDays: 40, seed: 3 }, 0.05);
    assert(allowance === 0, String(allowance));
    return '0';
  });

  test('forecast: a bigger buffer buys a bigger allowance', () => {
    const ledger = makeFixtureLedger(classifier);
    const small = safeToSpend(ledger, { startBalance: 1200, horizonDays: 40, seed: 3 }, 0.05);
    const large = safeToSpend(ledger, { startBalance: 4000, horizonDays: 40, seed: 3 }, 0.05);
    assert(large >= small, `${large} < ${small}`);
    return `${small.toFixed(2)} -> ${large.toFixed(2)} per day`;
  });

  test('planner: every step lowers risk and reports its cost', () => {
    const ledger = makeFixtureLedger(classifier);
    const plan = optimize(ledger, { startBalance: 900, horizonDays: 50, paths: 500, seed: 21 }, { target: 0.05, maxSteps: 3 });
    assert(plan.plans.length > 0 || plan.baseRisk <= 0.05, 'no plan produced');
    let previous = plan.baseRisk;
    for (const step of plan.plans) {
      assert(step.risk <= previous + 1e-9, 'plan step raised risk');
      assert(step.monthlySaving >= 0, 'negative saving');
      previous = step.risk;
    }
    return `${plan.plans.length} steps, ${plan.considered} scenarios`;
  });

  test('planner: the cheapest plan is the cheapest one that reaches target', () => {
    const ledger = makeFixtureLedger(classifier);
    const plan = optimize(ledger, { startBalance: 600, horizonDays: 50, paths: 400, seed: 23 }, { target: 0.1, maxSteps: 3 });
    if (!plan.cheapest) return 'target not reachable in this fixture';
    const cheaper = plan.plans.filter((p) => p.reachesTarget && p.monthlySaving < plan.cheapest.monthlySaving);
    assert(cheaper.length === 0, 'a cheaper plan also reaches target');
    return `${plan.cheapest.monthlySaving.toFixed(2)}/mo`;
  });

  test('util: day round-trip and money formatting', () => {
    assert(fromDay(toDay('2026-03-01')) === '2026-03-01', 'round trip');
    assert(money(-1234.5, 'USD', { digits: 2 }) === '-$1,234.50', money(-1234.5, 'USD', { digits: 2 }));
    assert(quantile([1, 2, 3, 4, 5], 0.5) === 3, 'median');
    assert(median([4, 1, 3]) === 3, 'median unsorted');
    return 'ok';
  });

  return results;
}

export function summary() {
  const passed = results.filter((r) => r.ok).length;
  return { passed, total: results.length };
}
