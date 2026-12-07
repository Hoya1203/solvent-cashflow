/**
 * Browser port of ml/features.py.
 *
 * The two must stay identical: ml/tests/test_ml.py pins the vector fingerprints
 * and docs/engine/selftest.js asserts the same hashes in JavaScript. If they
 * disagree, the tests fail before anyone sees a wrong category in the app.
 */

export const CHAR_DIM = 1152;
export const WORD_DIM = 384;
export const DIM = CHAR_DIM + WORD_DIM;
export const NGRAM_SIZES = [3, 4, 5];

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function normalizeText(raw) {
  return String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fnv1a(text) {
  let h = FNV_OFFSET;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i) & 0xff;
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h >>> 0;
}

/** Returns [featureName, bucket] pairs — the same order as the Python side. */
export function features(raw) {
  const text = ` ${normalizeText(raw)} `;
  const out = [];
  for (const n of NGRAM_SIZES) {
    for (let i = 0; i <= text.length - n; i += 1) {
      const gram = text.slice(i, i + n);
      out.push([gram, fnv1a(`${gram}|${n}`) % CHAR_DIM]);
    }
  }
  for (const word of text.split(' ')) {
    if (!word) continue;
    out.push([word, CHAR_DIM + (fnv1a(`${word}|w`) % WORD_DIM)]);
  }
  return out;
}

/** Sparse L2-normalised vector: Map bucket -> weight. */
export function vectorize(raw) {
  const counts = new Map();
  for (const [, bucket] of features(raw)) {
    counts.set(bucket, (counts.get(bucket) || 0) + 1);
  }
  const vec = new Map();
  let norm = 0;
  for (const [bucket, count] of counts) {
    const value = 1 + Math.log(count);
    vec.set(bucket, value);
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  for (const [bucket, value] of vec) vec.set(bucket, value / norm);
  return vec;
}

export function featureNames(raw) {
  const names = new Map();
  for (const [name, bucket] of features(raw)) {
    if (!names.has(bucket)) names.set(bucket, name);
  }
  return names;
}
