/**
 * Small shared utilities: dates as epoch days, seeded randomness, statistics
 * and money formatting. Everything is deterministic given a seed so a scenario
 * can be replayed exactly and the tests can pin numbers.
 */

export const DAY_MS = 86400000;
export const MS_PER_DAY = DAY_MS;

/** 'YYYY-MM-DD' -> integer days since epoch (UTC, no timezone drift). */
export function toDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** integer days since epoch -> 'YYYY-MM-DD' */
export function fromDay(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  return fromDay(toDay(iso) + n);
}

/** Add whole months, clamping the day (Jan 31 + 1 month = Feb 28). */
export function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function fmtDate(iso, opts = {}) {
  const day = toDay(iso);
  const date = new Date(day * DAY_MS);
  const m = MONTHS[date.getUTCMonth()];
  const d = date.getUTCDate();
  if (opts.weekday) return `${WEEKDAYS[date.getUTCDay()]} ${m} ${d}`;
  if (opts.long) return `${m} ${d}, ${date.getUTCFullYear()}`;
  return `${m} ${d}`;
}

export function monthDay(dateLike) {
  const date = new Date(dateLike);
  return date.getUTCDate();
}

export function money(value, currency = 'USD', opts = {}) {
  const digits = opts.digits ?? (currency === 'KRW' ? 0 : 2);
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const nf = new Intl.NumberFormat(currency === 'KRW' ? 'ko-KR' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const symbol = currency === 'KRW' ? '₩' : '$';
  return `${sign}${symbol}${nf.format(abs)}`;
}

export function pct(x, digits = 0) {
  return `${(x * 100).toFixed(digits)}%`;
}

/** mulberry32 — small, fast, good enough, and identical across machines. */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(random) {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function quantile(sortedValues, q) {
  if (!sortedValues.length) return 0;
  const pos = (sortedValues.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedValues[lo];
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (pos - lo);
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Median absolute deviation — outlier-resistant spread. */
export function mad(values) {
  if (!values.length) return 0;
  const m = median(values);
  return median(values.map((v) => Math.abs(v - m)));
}

export function stdev(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((acc, v) => acc + (v - m) ** 2, 0) / (values.length - 1));
}

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

export function sum(values) {
  return values.reduce((a, b) => a + b, 0);
}

/** Interquartile-trimmed mean, used for spend baselines so one big month
 *  does not set the expectation for the next one. */
export function trimmedMean(values, trim = 0.1) {
  if (values.length < 4) return mean(values);
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * trim);
  const kept = sorted.slice(cut, sorted.length - cut);
  return mean(kept);
}
