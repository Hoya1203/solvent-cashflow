/**
 * Solvent — application shell.
 *
 * Holds one piece of state (the ledger, the current scenario and the settings),
 * recomputes the forecast when any of them change, and paints four views from
 * it. No framework, no build step: the whole app is static files, which is also
 * why the privacy claim on the Method tab is easy to keep.
 */

import { loadModel, makeClassifier } from './engine/classify.js';
import { buildLedger, nextOccurrences } from './engine/ledger.js';
import { simulate, safeToSpend, makeDrawBank } from './engine/forecast.js';
import { optimize, narrate, fixedMonthly } from './engine/plan.js';
import { parseCSV } from './engine/csv.js';
import { money, pct, fmtDate, toDay, fromDay, addDays, clamp } from './engine/util.js';
import { runSelfTests } from './engine/selftest.js';

const PATHS = 1200;
const SEED = 20261208;

const state = {
  model: null,
  classifier: null,
  meta: null,
  ledger: null,
  draws: null,
  forecast: null,
  baseline: null,
  safeDaily: 0,
  plan: null,
  planBusy: false,
  locks: new Set(),
  scenario: { cancelled: new Set(), shifts: {}, billShifts: {} },
  settings: {
    currency: 'USD',
    balance: 0,
    horizon: 60,
    reliability: 0.88,
    target: 0.05,
    shock: 1,
    extra: 0,
  },
  dataset: 'demo',
  view: 'overview',
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function cur() {
  return state.settings.currency;
}
function m(value, digits) {
  return money(value, cur(), { digits: digits ?? (cur() === 'KRW' ? 0 : 0) });
}
function m2(value) {
  return money(value, cur(), { digits: cur() === 'KRW' ? 0 : 2 });
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  const [modelJson, demo] = await Promise.all([
    fetch('data/classifier.json').then((r) => r.json()),
    fetch('data/demo.json').then((r) => r.json()),
  ]);
  state.model = loadModel(modelJson);
  state.classifier = makeClassifier(state.model);
  loadPayload(demo, 'demo');
  bindEvents();
  renderMethod();
  const initial = window.location.hash.replace('#', '');
  if (initial && document.getElementById(`view-${initial}`)) {
    setView(initial);
    if (initial === 'plan') runPlans();
  }
  window.__solvent = { state, runPlans, setView };
}

function loadPayload(payload, dataset) {
  state.meta = payload.meta;
  state.dataset = dataset;
  state.settings.currency = payload.meta.currency || 'USD';
  state.settings.balance = Number(payload.meta.startBalance ?? 0);
  state.settings.reliability = payload.meta.incomeReliability ?? 0.88;
  state.settings.horizon = payload.meta.horizonDays || 60;
  state.settings.shock = 1;
  state.settings.extra = 0;
  state.locks = new Set();
  state.scenario = { cancelled: new Set(), shifts: {}, billShifts: {} };
  state.plan = null;
  state.ledger = buildLedger(payload.transactions, state.classifier, payload.meta.today);
  state.draws = makeDrawBank({
    paths: PATHS,
    days: state.settings.horizon,
    channels: 2 + state.ledger.income.streams.length * 4,
    seed: SEED,
  });
  recompute();
  renderAll();
}

function baseConfig() {
  return {
    startBalance: state.settings.balance,
    horizonDays: state.settings.horizon,
    paths: PATHS,
    draws: state.draws,
    seed: SEED,
    incomeReliability: state.settings.reliability,
    stress: { incomeShock: state.settings.shock, extraExpense: state.settings.extra },
  };
}

function scenarioConfig() {
  const config = baseConfig();
  return {
    ...config,
    actions: { cancelled: state.scenario.cancelled },
    incomeShifts: state.scenario.shifts,
    billShifts: state.scenario.billShifts,
  };
}

function recompute() {
  state.baseline = simulate(state.ledger, baseConfig());
  state.forecast = simulate(state.ledger, scenarioConfig());
  state.safeDaily = safeToSpend(state.ledger, scenarioConfig(), 0.05);
}

function hasScenario() {
  return (
    state.scenario.cancelled.size > 0 ||
    Object.keys(state.scenario.shifts).length > 0 ||
    Object.keys(state.scenario.billShifts || {}).length > 0
  );
}

/* --------------------------------------------------------------- render */

function renderAll() {
  renderHeader();
  renderOverview();
  renderBills();
  renderPlan();
  renderChecksIfRun();
}

function renderHeader() {
  const chip = $('#dataset-chip');
  chip.textContent = state.dataset === 'demo' ? 'synthetic demo' : 'your statement';
  chip.className = 'chip plain';
  $('#balance-input').value = Math.round(state.settings.balance);
  const reliability = Math.round(state.settings.reliability * 100);
  if ($('#reliability')) {
    $('#reliability').value = reliability;
    $('#reliability-value').textContent = `${reliability}%`;
  }
  $$('nav.tabs button, .mobile-tabs button').forEach((b) => {
    const on = b.dataset.view === state.view;
    b.setAttribute('aria-current', on ? 'true' : 'false');
  });
}

function renderOverview() {
  const { meta, ledger, forecast, baseline } = state;
  const risk = forecast.stats.probNegative;
  $('#subtitle').textContent =
    `${meta.name} · ${meta.role} — ${ledger.transactions.length} statement lines read in this browser.`;

  $('#safe-number').innerHTML = `${m(state.safeDaily * 7)}`;
  $('#safe-note').textContent =
    state.safeDaily > 0
      ? `≈ ${m2(state.safeDaily)} a day on top of your usual spending, at a 5% chance of going below zero`
      : 'No discretionary room this week: committed bills and usual spending already fill the next 60 days. The Fix it tab is where that changes.';

  $('#stat-low').textContent = m(forecast.stats.minP10);
  $('#stat-median').textContent = m(forecast.stats.endP50);
  $('#stat-fixed').textContent = m(fixedMonthly(ledger));

  const figure = $('#risk-figure');
  figure.textContent = pct(risk);
  figure.className = `risk-figure ${risk >= 0.25 ? 'high' : risk >= 0.08 ? 'mid' : 'low'}`;
  const fill = $('#risk-fill');
  fill.style.width = `${clamp(risk * 100, 1, 100)}%`;
  fill.className = `fill-${risk >= 0.25 ? 'risk' : 'safe'}`;
  $('#risk-note').textContent = forecast.stats.firstRiskDate
    ? `Most likely to bite around ${fmtDate(forecast.stats.firstRiskDate, { long: true })}. Lowest 10% case: ${m(forecast.stats.minP10)}.`
    : `You stay above zero in ${Math.round((1 - risk) * 100)} of 100 futures. Lowest 10% case: ${m(forecast.stats.minP10)}.`;

  const chipWrap = $('#scenario-chip');
  if (hasScenario()) {
    const parts = [];
    if (state.scenario.cancelled.size) parts.push(`${state.scenario.cancelled.size} cancelled`);
    const shifts = Object.keys(state.scenario.shifts).length;
    const movedBills = Object.keys(state.scenario.billShifts || {}).length;
    if (shifts) parts.push(`${shifts} invoice moved`);
    if (movedBills) parts.push(`${movedBills} due date moved`);
    chipWrap.innerHTML = `<span class="chip safe">scenario · ${parts.join(' · ')}</span>`;
  } else {
    chipWrap.innerHTML = '<span class="chip plain">current plan</span>';
  }

  drawFan();
  drawUpcoming();
  drawNarration();
}

function drawFan() {
  const svg = $('#fan');
  const days = state.forecast.days;
  const base = state.baseline.days;
  const W = 1000;
  const H = 300;
  const padL = 10;
  const padR = 10;
  const padT = 18;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const values = days.flatMap((d) => [d.p10, d.p90]);
  if (hasScenario()) values.push(...base.flatMap((d) => [d.p10, d.p90]));
  let lo = Math.min(...values, 0);
  let hi = Math.max(...values, 1);
  const span = hi - lo;
  lo -= span * 0.08;
  hi += span * 0.08;

  const x = (i) => padL + (i / (days.length - 1)) * innerW;
  const y = (v) => padT + innerH - ((v - lo) / (hi - lo)) * innerH;

  const parts = [];
  parts.push('<g>');

  // horizontal gridlines at rounded values
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    parts.push(`<line class="gridline" x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`);
    parts.push(`<text x="${padL}" y="${(y(v) - 5).toFixed(1)}">${m(v)}</text>`);
  }

  // outer band p10-p90, inner band p25-p75
  const band = (lowKey, highKey, cls) => {
    const up = days.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[highKey]).toFixed(1)}`).join(' ');
    const down = days
      .slice()
      .reverse()
      .map((d, i) => `L${x(days.length - 1 - i).toFixed(1)},${y(d[lowKey]).toFixed(1)}`)
      .join(' ');
    return `<path class="${cls}" d="${up} ${down} Z"/>`;
  };
  parts.push(band('p10', 'p90', 'band-outer'));
  parts.push(band('p25', 'p75', 'band-inner'));

  // zero line
  if (lo < 0) {
    parts.push(`<line class="zero" x1="${padL}" x2="${W - padR}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>`);
  }

  // previous median when a scenario is applied
  if (hasScenario()) {
    const path = base.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d.p50).toFixed(1)}`).join(' ');
    parts.push(`<path class="median-prev" d="${path}"/>`);
  }

  const median = days.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d.p50).toFixed(1)}`).join(' ');
  parts.push(`<path class="median" d="${median}"/>`);

  // month labels
  let lastMonth = '';
  days.forEach((d, i) => {
    const label = fmtDate(d.date);
    const month = label.split(' ')[0];
    if (month !== lastMonth && i % 2 === 0) {
      lastMonth = month;
      parts.push(`<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${label}</text>`);
    }
  });

  // bill and income ticks
  const horizon = state.settings.horizon;
  for (const bill of state.ledger.recurring) {
    if (bill.sign !== 'out') continue;
    for (const day of nextOccurrences(bill, fromDay(state.ledger.todayDay), horizon)) {
      const index = day - state.ledger.todayDay;
      if (index >= 0 && index < days.length) {
        parts.push(`<line class="bill-tick" x1="${x(index).toFixed(1)}" x2="${x(index).toFixed(1)}" y1="${H - padB}" y2="${H - padB + 5}"/>`);
      }
    }
  }
  for (const stream of state.ledger.income.streams) {
    const index = stream.nextDueDay - state.ledger.todayDay;
    if (index >= 0 && index < days.length) {
      parts.push(`<line class="income-tick" x1="${x(index).toFixed(1)}" x2="${x(index).toFixed(1)}" y1="${H - padB}" y2="${H - padB + 6}"/>`);
    }
  }

  // today marker
  parts.push(`<line class="today-line" x1="${padL}" x2="${padL}" y1="${padT}" y2="${H - padB}"/>`);
  parts.push('</g>');

  svg.innerHTML = parts.join('');
  attachChartHover(svg, days, x, y);
}

function attachChartHover(svg, days, x, y) {
  let tip = $('#chart-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'chart-tip';
    tip.className = 'chart-tip hide';
    $('#chart-wrap').appendChild(tip);
  }
  const move = (event) => {
    const rect = svg.getBoundingClientRect();
    const relative = ((event.clientX - rect.left) / rect.width) * 1000;
    const index = clamp(
      Math.round(((relative - 10) / 980) * (days.length - 1)),
      0,
      days.length - 1,
    );
    const d = days[index];
    tip.innerHTML = `<strong>${fmtDate(d.date, { weekday: true })}</strong><br>median ${m(d.p50)}<br>80% range ${m(d.p10)} – ${m(d.p90)}<br>risk ${pct(d.risk)}`;
    tip.style.left = `${(x(index) / 1000) * rect.width}px`;
    tip.style.top = `${(y(d.p90) / 300) * rect.height - 8}px`;
    tip.classList.remove('hide');
  };
  svg.onpointermove = move;
  svg.onpointerleave = () => tip.classList.add('hide');
}

function niceStep(target) {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, target)));
  const candidates = [1, 2, 2.5, 5, 10].map((k) => k * power);
  return candidates.find((c) => c >= target) || power * 10;
}

function drawUpcoming() {
  const rows = [];
  const horizonDay = state.ledger.todayDay + 31;
  for (const bill of state.ledger.recurring) {
    if (bill.sign !== 'out') continue;
    if (bill.nextDueDay > horizonDay) continue;
    rows.push({ day: bill.nextDueDay, name: bill.name, amount: -bill.amount, kind: 'bill', cadence: bill.cadence });
  }
  for (const stream of state.ledger.income.streams) {
    if (stream.nextDueDay > horizonDay) continue;
    rows.push({ day: stream.nextDueDay, name: `${stream.name} invoice`, amount: stream.amount, kind: 'income', cadence: stream.cadence });
  }
  rows.sort((a, b) => a.day - b.day);
  const body = $('#upcoming-table tbody');
  body.innerHTML = rows
    .slice(0, 9)
    .map(
      (row) => `<tr>
        <td class="muted" style="width:78px">${fmtDate(fromDay(row.day))}</td>
        <td>${row.name}${row.kind === 'income' ? ' <span class="chip safe">in</span>' : ''}</td>
        <td class="right ${row.amount < 0 ? '' : 'ink2'}">${row.amount < 0 ? '' : '+'}${m2(row.amount)}</td>
      </tr>`,
    )
    .join('') || '<tr><td class="empty">Nothing scheduled in the next month.</td></tr>';
}

function drawNarration() {
  const narration = narrate(state.ledger, state.forecast, state.settings.balance, cur());
  $('#narration-headline').textContent = narration.headline;
  $('#narration-start').textContent = narration.startText;
  $('#drivers').innerHTML = narration.drivers
    .map(
      (d) => `<div class="row between" style="font-size:13.5px">
        <span>${d.kind === 'income' ? 'Expected in' : 'Due'} ${fmtDate(d.date)} · ${d.label}</span>
        <span class="mono">${d.amount < 0 ? '' : '+'}${m2(d.amount)}</span>
      </div>`,
    )
    .join('');
}

function renderBills() {
  const out = state.ledger.recurring.filter((s) => s.sign === 'out');
  $('#bills-count').textContent = `${out.length} repeating · ${m(fixedMonthly(state.ledger))} / month`;
  $('#bills-grid').innerHTML = out
    .map((bill) => {
      const locked = state.locks.has(bill.id);
      const cancelled = state.scenario.cancelled.has(bill.id);
      const flags = [];
      if (bill.flags.priceHike) flags.push(`<span class="chip warn">price up ${m2(bill.flags.priceHikeAmount)}</span>`);
      if (bill.flags.duplicateOf) flags.push(`<span class="chip warn">same job as ${bill.flags.duplicateOf}</span>`);
      if (bill.flags.trial) flags.push('<span class="chip warn">trial converted</span>');
      if (bill.confidence < 0.7) flags.push(`<span class="chip plain">${Math.round(bill.confidence * 100)}% sure it repeats</span>`);
      return `<div class="bill-card ${locked ? 'locked' : ''} ${cancelled ? 'cancelled' : ''}">
        <div class="bill-top">
          <span class="bill-name">${bill.name}</span>
          <span class="bill-amt mono">${m2(bill.amount)}</span>
        </div>
        <div class="bill-meta">
          <span>${bill.cadence}</span><span>·</span>
          <span>next ${fmtDate(fromDay(bill.nextDueDay))}</span><span>·</span>
          <span>${bill.occurrences} charges</span>
        </div>
        ${flags.length ? `<div class="row" style="gap:6px;flex-wrap:wrap">${flags.join('')}</div>` : ''}
        <div class="bill-actions">
          <button class="btn small ${locked ? 'primary' : ''}" data-act="lock" data-id="${bill.id}">${locked ? 'Kept' : 'Keep'}</button>
          <button class="btn small ${cancelled ? 'primary' : ''}" data-act="cancel" data-id="${bill.id}">${cancelled ? 'Cancelled' : 'Cancel'}</button>
          <button class="btn ghost small" data-act="why" data-id="${bill.id}">evidence</button>
        </div>
      </div>`;
    })
    .join('');

  $('#income-list').innerHTML = state.ledger.income.streams
    .map(
      (s) => `<div class="row between">
        <div>
          <div style="font-weight:600">${s.name}</div>
          <div class="muted" style="font-size:12.5px">${s.cadence} · next around ${fmtDate(fromDay(s.nextDueDay))} · varies ±${Math.round(s.variability * 100)}%</div>
        </div>
        <div class="mono">+${m2(s.amount)}</div>
      </div>`,
    )
    .join('') || '<div class="empty">No repeating income found — every payment in this history arrived once.</div>';

  const samples = [
    'SQ *BLUE BOTTLE COFFEE 12/03',
    'ADOBE CREATIVE CLOUD 800-833-6687',
    'NORTHGAS #4471 12/05',
  ];
  $('#classifier-sample').innerHTML = samples
    .map((text) => {
      const result = state.classifier(text);
      const evidence = result.evidence.slice(0, 3).map((e) => `“${e.token}”`).join(', ');
      return `<div>
        <div class="mono" style="font-size:12px;color:var(--muted)">${text}</div>
        <div class="row" style="gap:8px;margin-top:3px">
          <span class="chip safe">${result.category}</span>
          <span class="muted" style="font-size:12.5px">${Math.round(result.confidence * 100)}% confidence</span>
        </div>
        <div class="muted" style="font-size:12px">signals: ${evidence || '—'}</div>
      </div>`;
    })
    .join('');
}

function renderPlan() {
  const results = $('#plan-results');
  if (!state.plan) {
    results.innerHTML = '';
    return;
  }
  const plan = state.plan;
  const currency = cur();
  const cards = [];

  cards.push(`<div class="card tight">
    <div class="row between">
      <h3>If nothing changes</h3>
      <span class="chip ${plan.baseRisk > 0.25 ? 'risk' : plan.baseRisk > 0.08 ? 'warn' : 'safe'}">${pct(plan.baseRisk)} risk</span>
    </div>
    <p class="muted" style="font-size:13px;margin-top:6px">Lowest 10% case ${m(plan.baseStats.minP10)} · ${plan.baseStats.firstRiskDate ? `first tight day ${fmtDate(plan.baseStats.firstRiskDate)}` : 'no tight day'}</p>
  </div>`);

  if (!plan.plans.length) {
    cards.push(`<div class="card"><p>${plan.baseRisk <= plan.target ? 'You are already inside the target. Nothing to fix today.' : 'No combination of cancellations and invoice timing reaches the target. The stress test is telling you the income itself is the problem — a smaller fixed cost, or a second invoice, is what closes this gap.'}</p></div>`);
  }

  plan.plans.forEach((p, index) => {
    const best = plan.cheapest === p;
    const actions = p.steps
      .map((s) => {
        if (s.type === 'cancel') {
          return `<li><span>Cancel ${s.name}</span><span class="mono">${money(s.monthly, currency, { digits: currency === 'KRW' ? 0 : 2 })}/mo</span></li>`;
        }
        if (s.type === 'billShift') {
          return `<li><span>Move ${s.name} one week later</span><span class="mono">free</span></li>`;
        }
        return `<li><span>Invoice ${s.name} 10 days earlier</span><span class="mono">moves ${money(s.amount, currency, { digits: 0 })}</span></li>`;
      })
      .join('');
    cards.push(`<div class="plan-card ${best ? 'best' : ''}">
      <div class="row between">
        <div>
          <div class="label">${best ? 'cheapest that reaches the target' : `plan ${index + 1}`}</div>
          <h3 style="margin-top:2px">${p.steps.length} change${p.steps.length > 1 ? 's' : ''}</h3>
        </div>
        <span class="chip ${p.risk <= plan.target ? 'safe' : p.risk > 0.25 ? 'risk' : 'warn'}">${pct(p.risk)} risk</span>
      </div>
      <ul class="plan-actions">${actions}</ul>
      <div class="plan-metrics">
        <div><div class="k">risk now → after</div><div class="v">${pct(plan.baseRisk)} → ${pct(p.risk)}</div></div>
        <div><div class="k">monthly cost</div><div class="v">${p.monthlySaving === 0 ? 'nothing' : money(p.monthlySaving, currency, { digits: currency === 'KRW' ? 0 : 2 })}</div></div>
        <div><div class="k">lowest 10% case</div><div class="v">${m(p.minP10)}</div></div>
      </div>
      <button class="btn small primary" data-act="apply-plan" data-index="${index}">Rehearse this plan</button>
    </div>`);
  });

  if (plan.single?.length) {
    const rows = plan.single.slice(0, 6).map((entry) => {
      const label = entry.lever.label;
      const after = pct(entry.risk);
      const dropPoints = Math.round(entry.drop * 100);
      return `<div class="row between" style="font-size:13.5px;padding:6px 0;border-bottom:1px solid var(--line)">
        <span>${label}</span>
        <span class="muted mono">alone: ${after} ${dropPoints > 0 ? `(−${dropPoints}pt)` : ''}</span>
      </div>`;
    }).join('');
    if (plan.bufferNeeded && !plan.solved) {
      cards.push(`<div class="card">
        <div class="row between">
          <h3>The part a phone call cannot fix</h3>
          <span class="chip safe">${pct(plan.bufferRisk)} risk</span>
        </div>
        <p style="margin-top:8px">What is left is one client paying late. Holding <strong>${m(plan.bufferNeeded)}</strong> more in reserve closes the gap — the cheapest lever after that is a buffer, not another cancellation.</p>
      </div>`);
    }

    cards.push(`<div class="card">
      <div class="spread" style="margin-bottom:6px">
        <h3>Each change, on its own</h3>
        <span class="label">measured against ${pct(plan.baseRisk)}</span>
      </div>
      <p class="muted" style="font-size:13px;margin-bottom:8px">Cancelling things is the loudest lever, not usually the strongest one.</p>
      ${rows}
    </div>`);
  }

  cards.push(`<p class="muted" style="font-size:12.5px">${plan.considered} scenarios simulated. Each one uses the same random draws, so the difference you see is the effect of the change.</p>`);
  results.innerHTML = cards.join('');
}

function renderMethod() {
  const metrics = state.model?.metrics || {};
  const rows = [
    ['merchants with a descriptive word', metrics.test_accuracy_descriptive, 'accuracy'],
    ['bare brand names it has never seen', metrics.test_accuracy_bare, 'accuracy'],
    ['confidence calibration error', metrics.test_ece, 'error'],
  ];
  $('#model-card').innerHTML = `
    <div class="kv">
      <dt>Classifier</dt><dd>multinomial logistic regression · ${state.model?.dim} hashed features · ${state.model?.classes.length} categories</dd>
      <dt>Trained on</dt><dd>${state.model?.card?.trained_on || 'synthetic statement lines'}</dd>
      ${rows
        .map(([label, value, kind]) => `<dt>${label}</dt><dd>${value == null ? '—' : `${(value * 100).toFixed(1)}%${kind === 'error' ? '' : ''}`}</dd>`)
        .join('')}
      <dt>Runtime</dt><dd>in this tab, a few milliseconds per line, no network</dd>
    </div>`;
}

function renderChecksIfRun() {
  if (state.testResults) renderChecks(state.testResults);
}

function renderChecks(results) {
  const passed = results.filter((r) => r.ok).length;
  $('#test-summary').textContent = `${passed} / ${results.length} passed`;
  $('#test-list').innerHTML = results
    .map(
      (r) => `<div class="test-row">
        <span class="${r.ok ? 'ok' : 'bad'}">${r.ok ? 'PASS' : 'FAIL'}</span>
        <span class="name">${r.name}</span>
        <span class="detail mono">${r.detail || ''}</span>
      </div>`,
    )
    .join('');
}

/* -------------------------------------------------------------- actions */

function setView(view) {
  state.view = view;
  $$('section.view').forEach((section) => section.classList.toggle('active', section.id === `view-${view}`));
  $$('nav.tabs button, .mobile-tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === view ? 'true' : 'false'));
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  if (view === 'checks' && !state.testResults) runTests();
}

function runPlans() {
  if (state.planBusy) return;
  state.planBusy = true;
  setView('plan');
  const status = $('#plan-status');
  status.innerHTML = '<span class="spinner"></span> Simulating every combination of changes…';
  setTimeout(() => {
    try {
      state.plan = optimize(state.ledger, baseConfig(), {
        target: state.settings.target,
        locks: state.locks,
        maxSteps: 4,
      });
      status.innerHTML = state.plan.solved
        ? (state.plan.cheapest.monthlySaving === 0
          ? `${state.plan.cheapest.steps.length} free phone call${state.plan.cheapest.steps.length > 1 ? 's' : ''} put you inside ${pct(state.plan.target)} — nothing needs cancelling.`
          : `The cheapest way inside ${pct(state.plan.target)} is ${state.plan.cheapest.steps.length} change${state.plan.cheapest.steps.length > 1 ? 's' : ''}, costing ${money(state.plan.cheapest.monthlySaving, cur(), { digits: 0 })} a month.`)
        : state.plan.baseRisk <= state.plan.target
          ? `You are already at ${pctx(state.plan.baseRisk)} risk — inside your ${pct(state.plan.target)} target.`
          : `These levers stop at ${pct(state.plan.plans.at(-1)?.risk ?? state.plan.baseRisk)}. The rest is the invoice itself — a buffer, not a cancellation, is what closes it.`;
      status.className = state.plan.solved || state.plan.baseRisk <= state.plan.target ? 'notice' : 'notice risk';
      renderPlan();
    } finally {
      state.planBusy = false;
    }
  }, 40);
}

function pctx(x) {
  return pct(x);
}

function applyPlan(index) {
  const plan = state.plan;
  if (!plan || !plan.plans[index]) return;
  const chosen = plan.plans[index].steps;
  const cancelled = new Set();
  const shifts = {};
  const billShifts = {};
  for (const step of chosen) {
    if (step.type === 'cancel') cancelled.add(step.id);
    if (step.type === 'shift') shifts[step.index] = step.days;
    if (step.type === 'billShift') billShifts[step.id] = step.days;
  }
  state.scenario = { cancelled, shifts, billShifts };
  recompute();
  renderAll();
  setView('overview');
}

function clearScenario() {
  state.scenario = { cancelled: new Set(), shifts: {}, billShifts: {} };
  recompute();
  renderAll();
}

function toggleSet(set, value) {
  if (set.has(value)) set.delete(value);
  else set.add(value);
}

function runTests() {
  const results = runSelfTests({ model: state.model, classifier: state.classifier });
  state.testResults = results;
  renderChecks(results);
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-act]');
    if (!target) return;
    const act = target.dataset.act;
    if (act === 'view') {
      event.preventDefault();
      setView(target.dataset.view);
    } else if (act === 'run-plan-top') {
      runPlans();
    } else if (act === 'lock') {
      toggleSet(state.locks, target.dataset.id);
      renderBills();
    } else if (act === 'cancel') {
      toggleSet(state.scenario.cancelled, target.dataset.id);
      recompute();
      renderAll();
    } else if (act === 'clear') {
      clearScenario();
    } else if (act === 'target') {
      state.settings.target = Number(target.dataset.value);
      $$('#target-seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.value === target.dataset.value ? 'true' : 'false'));
      if (state.plan) runPlans();
    } else if (act === 'apply-plan') {
      applyPlan(Number(target.dataset.index));
    } else if (act === 'run-tests') {
      runTests();
    } else if (act === 'import') {
      $('#import-dialog').showModal();
    } else if (act === 'load-csv') {
      event.preventDefault();
      loadCsvFromDialog();
    } else if (act === 'why') {
      showEvidence(target.dataset.id);
    }
  });

  $('#balance-input').addEventListener('change', (event) => {
    const value = Number(event.target.value);
    if (Number.isFinite(value)) {
      state.settings.balance = value;
      recompute();
      renderAll();
    }
  });

  $('#reliability').addEventListener('input', (event) => {
    state.settings.reliability = Number(event.target.value) / 100;
    $('#reliability-value').textContent = `${event.target.value}%`;
    recompute();
    renderOverview();
    if (state.plan) renderPlan();
  });

  $('#shock').addEventListener('change', (event) => {
    state.settings.shock = Number(event.target.value);
    recompute();
    renderOverview();
  });

  $('#extra').addEventListener('change', (event) => {
    state.settings.extra = Number(event.target.value) || 0;
    recompute();
    renderOverview();
  });

  const fileInput = $('#csv-file');
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    $('#csv-text').value = await file.text();
    $('#import-status').textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB loaded into this dialog only.`;
  });

  const zone = $('#dropzone');
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.style.borderColor = 'var(--accent)';
  });
  zone.addEventListener('dragleave', () => {
    zone.style.borderColor = '';
  });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.style.borderColor = '';
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      $('#csv-text').value = await file.text();
      $('#import-status').textContent = `${file.name} loaded into this dialog only.`;
    }
  });

  window.addEventListener('hashchange', () => {
    const view = window.location.hash.replace('#', '') || 'overview';
    if (document.getElementById(`view-${view}`)) setView(view);
  });
}

function showEvidence(id) {
  const bill = state.ledger.recurring.find((s) => s.id === id);
  if (!bill) return;
  const dialog = $('#import-dialog');
  const gaps = bill.evidence.intervals.join(', ');
  dialog.querySelector('.dialog-body').innerHTML = `
    <h2 style="margin-bottom:8px">${bill.name}</h2>
    <p class="muted" style="font-size:13.5px">Why the app treats this as ${bill.cadence}.</p>
    <div class="half" style="margin-top:14px">
      <table class="list">
        <tbody>
          <tr><td>Charges found</td><td class="right mono">${bill.occurrences}</td></tr>
          <tr><td>Gaps between charges (days)</td><td class="right mono">${gaps}</td></tr>
          <tr><td>Median gap</td><td class="right mono">${bill.intervalDays.toFixed(1)}</td></tr>
          <tr><td>Median amount</td><td class="right mono">${m2(bill.amount)}</td></tr>
          <tr><td>Amount spread</td><td class="right mono">${(bill.evidence.spread * 100).toFixed(1)}%</td></tr>
          <tr><td>Confidence</td><td class="right mono">${Math.round(bill.confidence * 100)}%</td></tr>
        </tbody>
      </table>
    </div>
    <p class="muted" style="font-size:12.5px;margin-top:12px">If the gap pattern breaks for two cycles, this card disappears from the forecast.</p>`;
  dialog.querySelector('.dialog-foot').innerHTML = '<button class="btn" value="close">Close</button>';
  dialog.showModal();
}

async function loadCsvFromDialog() {
  const text = $('#csv-text').value.trim();
  const balance = Number($('#csv-balance').value) || 0;
  const currency = $('#csv-currency').value;
  if (!text) {
    $('#import-status').textContent = 'Pick a file or paste the CSV first.';
    return;
  }
  const parsed = parseCSV(text);
  if (!parsed.transactions.length) {
    $('#import-status').textContent = parsed.issues.join(' ') || 'No transactions found.';
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    meta: {
      name: 'Your statement',
      role: 'read in this browser',
      currency,
      today,
      horizonDays: 60,
      startBalance: balance,
      incomeReliability: 0.88,
      source: 'csv',
    },
    transactions: parsed.transactions,
  };
  $('#import-dialog').close();
  loadPayload(payload, 'csv');
  $('#import-status').textContent = '';
}

/* ------------------------------------------------------------------ go */

boot().catch((error) => {
  console.error(error);
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div class="wrap" style="padding-top:20px"><div class="notice risk">The engine failed to start: ${String(error.message || error)}</div></div>`,
  );
});

// ---- capture-only hooks (this file is a throwaway copy, never deployed) ----
const qs = new URLSearchParams(location.search);
if (qs.has('rehearse')) {
  setTimeout(() => {
    runPlans();
    setTimeout(() => applyPlan(Number(qs.get('rehearse'))), 1200);
  }, 700);
}
if (qs.has('evidence')) {
  setTimeout(() => showEvidence(state.ledger.bills[0].id), 800);
}
