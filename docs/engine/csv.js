/**
 * Bank CSV reader.
 *
 * Every bank exports a slightly different table, so this reads the header row
 * and adapts instead of demanding one layout. Whatever it cannot read, it says
 * out loud: the app shows the count of parsed rows and the rows it skipped,
 * because a silently dropped transaction is a silently wrong forecast.
 */

const DATE_HEADERS = ['date', 'transaction date', 'posting date', 'posted date', 'trans date', '거래일', '거래일자', '날짜'];
const DESC_HEADERS = ['description', 'memo', 'payee', 'details', 'narrative', 'transaction', 'name', '적요', '내용', '거래내용'];
const AMOUNT_HEADERS = ['amount', 'value', 'transaction amount', '금액', '거래금액'];
const DEBIT_HEADERS = ['debit', 'withdrawal', 'money out', '출금', '지출'];
const CREDIT_HEADERS = ['credit', 'deposit', 'money in', '입금'];

export function parseAmount(raw) {
  if (raw == null) return NaN;
  let text = String(raw).trim();
  if (!text) return NaN;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/^-/.test(text)) {
    negative = true;
    text = text.slice(1);
  }
  if (/-$/.test(text)) {
    negative = true;
    text = text.slice(0, -1);
  }
  text = text.replace(/[₩$€£,\s]/g, '').replace(/[A-Za-z]/g, '');
  const value = Number.parseFloat(text);
  if (!Number.isFinite(value)) return NaN;
  return negative ? -value : value;
}

export function parseDate(raw) {
  const text = String(raw).trim().replace(/\./g, '-').replace(/\//g, '-');
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = text.match(/^(\d{1,2})-(\d{1,2})-(\d{2,4})$/);
  if (m) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    let year = normalizeYear(Number(m[3]));
    // Prefer month-first (US exports) unless the first part cannot be a month.
    if (a > 12 && b <= 12) [a, b] = [b, a];
    return iso(year, a, b);
  }
  m = text.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return iso(Number(m[1]), Number(m[2]), 1);
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  return null;
}

function normalizeYear(year) {
  if (year > 999) return year;
  return year > 70 ? 1900 + year : 2000 + year;
}

function iso(y, m, d) {
  if (!y || !m || !d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function splitLine(line, delimiter) {
  const out = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      out.push(field);
      field = '';
    } else field += char;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

function detectDelimiter(sample) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  for (const char of sample) if (char in counts) counts[char] += 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i += 1) {
    const cells = rows[i].map((c) => c.toLowerCase().trim());
    const hasDate = cells.some((c) => DATE_HEADERS.includes(c));
    const hasDesc = cells.some((c) => DESC_HEADERS.includes(c));
    if (hasDate && hasDesc) return i;
  }
  return 0;
}

function columnIndex(headers, candidates) {
  for (const candidate of candidates) {
    const index = headers.findIndex((h) => h === candidate);
    if (index >= 0) return index;
  }
  return -1;
}

/**
 * @param {string} text raw CSV text
 * @param {object} options {currency, invertSign}
 * @returns {{transactions: Array, issues: string[], skipped: number, columns: object}}
 */
export function parseCSV(text, options = {}) {
  const clean = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n').filter((line) => line.trim().length > 0);
  const issues = [];
  if (lines.length < 2) {
    return { transactions: [], issues: ['The file has no data rows.'], skipped: 0, columns: {} };
  }
  const delimiter = detectDelimiter(lines.slice(0, 5).join('\n'));
  const rows = lines.map((line) => splitLine(line, delimiter));
  const headerIndex = findHeader(rows);
  const headers = rows[headerIndex].map((h) => h.toLowerCase().trim());

  const dateCol = columnIndex(headers, DATE_HEADERS);
  const descCol = columnIndex(headers, DESC_HEADERS);
  let amountCol = columnIndex(headers, AMOUNT_HEADERS);
  const debitCol = columnIndex(headers, DEBIT_HEADERS);
  const creditCol = columnIndex(headers, CREDIT_HEADERS);

  if (dateCol === -1 || descCol === -1 || (amountCol === -1 && debitCol === -1 && creditCol === -1)) {
    issues.push('Could not find date, description and amount columns. Expected a header row like: Date, Description, Amount.');
    return { transactions: [], issues, skipped: 0, columns: { headers } };
  }

  const invert = Boolean(options.invertSign);
  const transactions = [];
  let skipped = 0;
  let rowNo = 0;

  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row[dateCol] && !row[descCol]) continue;
    rowNo += 1;
    const date = parseDate(row[dateCol]);
    const description = (row[descCol] || '').replace(/\s+/g, ' ').trim();
    let amount;
    let balance = null;

    if (amountCol !== -1) {
      amount = parseAmount(row[amountCol]);
      const balanceHeader = headers.findIndex((h) => h === 'balance' || h === '잔액');
      if (balanceHeader >= 0) balance = parseAmount(row[balanceHeader]);
      if (!Number.isFinite(amount) && balance === null) {
        skipped += 1;
        continue;
      }
      if (!Number.isFinite(amount) && balance !== null) {
        const previous = transactions.length ? transactions[transactions.length - 1].balance : null;
        if (previous !== null && Number.isFinite(previous)) amount = balance - previous;
      }
    } else {
      const debit = debitCol >= 0 ? parseAmount(row[debitCol]) : NaN;
      const credit = creditCol >= 0 ? parseAmount(row[creditCol]) : NaN;
      if (Number.isFinite(debit) && Math.abs(debit) > 0) amount = -Math.abs(debit);
      else if (Number.isFinite(credit) && Math.abs(credit) > 0) amount = Math.abs(credit);
      else {
        skipped += 1;
        continue;
      }
    }

    if (!date || !Number.isFinite(amount) || amount === 0) {
      skipped += 1;
      continue;
    }
    transactions.push({
      id: `csv${rowNo}`,
      date,
      description: description || '(no description)',
      amount: invert ? -amount : amount,
      balance,
    });
  }

  if (skipped > 0) {
    issues.push(`${skipped} row${skipped > 1 ? 's' : ''} skipped: no readable date or amount.`);
  }
  if (!transactions.length) issues.push('No usable transactions found.');

  return { transactions, issues, skipped, columns: { headers, dateCol, descCol, amountCol, debitCol, creditCol } };
}

export function toCSV(transactions) {
  const header = 'Date,Description,Amount';
  const rows = transactions.map((t) => `${t.date},"${String(t.description).replace(/"/g, '""')}",${t.amount.toFixed(2)}`);
  return [header, ...rows].join('\n');
}
