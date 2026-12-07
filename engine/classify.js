/**
 * Merchant classifier: thin inference wrapper over the JSON exported by
 * ml/train.py, plus a transparent keyword fallback for when the model cannot
 * load. Nothing here talks to a network.
 */

import { vectorize, featureNames, DIM, CHAR_DIM } from './features.js';

const FALLBACK_RULES = [
  [/invoice|payout|retainer|payroll|salary|refund/i, 'income'],
  [/rent|lease|apartment|residence/i, 'housing'],
  [/power|energy|water|internet|wireless|utility|gas bill/i, 'utilities'],
  [/market|grocery|supermarket|foods|aldi|lidl/i, 'groceries'],
  [/coffee|cafe|restaurant|pizza|sushi|grill|bar\b|deli|bakery/i, 'dining'],
  [/transit|metro|uber|lyft|fuel|shell|parking|petrol|rail/i, 'transport'],
  [/subscription|membership|plan|premium|cloud|storage|stream/i, 'subscription'],
  [/pharmacy|clinic|dental|optical|health|therapy/i, 'health'],
  [/tuition|course|bookstore|class|school/i, 'education'],
  [/airlines|flight|hotel|airbnb|booking|rental car/i, 'travel'],
  [/transfer|zelle|venmo|cashout|deposit|withdrawal/i, 'transfer'],
  [/fee|charge|penalty|interest/i, 'fees'],
  [/cinema|theatre|ticket|arcade|games/i, 'entertainment'],
];

export function loadModel(json) {
  const classes = json.classes;
  const weights = json.weights.map((row) => Float32Array.from(row));
  const bias = Float32Array.from(json.bias);
  return {
    classes,
    weights,
    bias,
    temperature: json.temperature ?? 1,
    dim: json.dim ?? DIM,
    metrics: json.metrics || {},
    card: json.card || {},
    version: json.version,
  };
}

/**
 * @returns {(description: string) => {category: string, confidence: number,
 *   evidence: Array<{token: string, weight: number}>, source: string}}
 */
export function makeClassifier(model) {
  return function classify(description) {
    if (!model) return fallback(description);
    const vec = vectorize(description);
    if (vec.size === 0) return { category: 'other', confidence: 0, evidence: [], source: 'empty' };

    const scores = model.classes.map((_, c) => {
      let score = model.bias[c];
      const w = model.weights[c];
      for (const [bucket, x] of vec) score += w[bucket] * x;
      return score / model.temperature;
    });
    const max = Math.max(...scores);
    const exps = scores.map((s) => Math.exp(s - max));
    const total = exps.reduce((a, b) => a + b, 0);
    const probs = exps.map((e) => e / total);
    let best = 0;
    for (let i = 1; i < probs.length; i += 1) if (probs[i] > probs[best]) best = i;

    const names = featureNames(description);
    const words = [];
    const grams = [];
    const w = model.weights[best];
    for (const [bucket, x] of vec) {
      const weight = w[bucket] * x;
      if (weight <= 0) continue;
      const token = names.get(bucket) || `#${bucket}`;
      // Word-level features are readable; character fragments are shown
      // trimmed, and only after the words.
      if (bucket >= CHAR_DIM) words.push({ token, weight });
      else grams.push({ token: token.trim(), weight });
    }
    words.sort((a, b) => b.weight - a.weight);
    grams.sort((a, b) => b.weight - a.weight);
    const seen = new Set();
    const evidence = [];
    for (const item of [...words, ...grams]) {
      if (!item.token || seen.has(item.token)) continue;
      seen.add(item.token);
      evidence.push({ token: item.token, weight: Math.round(item.weight * 1000) / 1000 });
      if (evidence.length === 4) break;
    }

    return {
      category: model.classes[best],
      confidence: probs[best],
      evidence,
      source: 'model',
    };
  };
}

function fallback(description) {
  for (const [pattern, category] of FALLBACK_RULES) {
    if (pattern.test(description)) return { category, confidence: 0.42, evidence: [], source: 'rules' };
  }
  return { category: 'other', confidence: 0.2, evidence: [], source: 'rules' };
}
