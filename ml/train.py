"""Train the merchant classifier and export it for the browser.

    python3 ml/train.py --out docs/data/classifier.json

The model is a multinomial logistic regression over hashed character 3-5 grams.
It is deliberately small (14 x 1024 + 14 parameters, ~120 KB of JSON) so the
whole thing ships to the browser and runs in a few milliseconds per line with
no network call, no API key and no data leaving the device.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from corpus import CATEGORIES, Sample, build_split
from features import DIM, vectorize

ROOT = Path(__file__).resolve().parents[1]


def to_matrix(rows: list[Sample]) -> tuple[np.ndarray, np.ndarray]:
    x = np.zeros((len(rows), DIM), dtype=np.float32)
    y = np.zeros(len(rows), dtype=np.int64)
    index = {c: i for i, c in enumerate(CATEGORIES)}
    for i, row in enumerate(rows):
        for bucket, value in vectorize(row.text).items():
            x[i, bucket] = value
        y[i] = index[row.label]
    return x, y


def train(
    x: np.ndarray,
    y: np.ndarray,
    *,
    epochs: int = 42,
    lr: float = 0.05,
    l2: float = 2e-4,
    seed: int = 7,
    smooth: float = 0.04,
) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    n, dim = x.shape
    classes = len(CATEGORIES)
    w = rng.normal(0.0, 0.001, size=(classes, dim)).astype(np.float32)
    b = np.zeros(classes, dtype=np.float32)
    # Label smoothing keeps the model from saturating to 1.0 on a handful of
    # brand tokens; that is what makes the confidence number actionable.
    onehot = np.full((n, classes), smooth / classes, dtype=np.float32)
    onehot[np.arange(n), y] += 1.0 - smooth

    m_w, v_w = np.zeros_like(w), np.zeros_like(w)
    m_b, v_b = np.zeros_like(b), np.zeros_like(b)
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step = 0
    batch = 256

    for epoch in range(epochs):
        order = rng.permutation(n)
        for start in range(0, n, batch):
            idx = order[start : start + batch]
            xb, yb = x[idx], onehot[idx]
            logits = xb @ w.T + b
            logits -= logits.max(axis=1, keepdims=True)
            exp = np.exp(logits)
            prob = exp / exp.sum(axis=1, keepdims=True)
            grad = (prob - yb) / len(idx)
            grad_w = grad.T @ xb + l2 * w
            grad_b = grad.sum(axis=0)

            step += 1
            m_w = beta1 * m_w + (1 - beta1) * grad_w
            v_w = beta2 * v_w + (1 - beta2) * grad_w * grad_w
            m_b = beta1 * m_b + (1 - beta1) * grad_b
            v_b = beta2 * v_b + (1 - beta2) * grad_b * grad_b
            mhat_w = m_w / (1 - beta1**step)
            vhat_w = v_w / (1 - beta2**step)
            mhat_b = m_b / (1 - beta1**step)
            vhat_b = v_b / (1 - beta2**step)
            w -= lr * mhat_w / (np.sqrt(vhat_w) + eps)
            b -= lr * mhat_b / (np.sqrt(vhat_b) + eps)
    return w, b


def _softmax(logits: np.ndarray, temperature: float = 1.0) -> np.ndarray:
    logits = logits / temperature
    logits -= logits.max(axis=1, keepdims=True)
    exp = np.exp(logits)
    return exp / exp.sum(axis=1, keepdims=True)


def predict(
    x: np.ndarray, w: np.ndarray, b: np.ndarray, temperature: float = 1.0
) -> np.ndarray:
    return _softmax(x @ w.T + b, temperature)


def fit_temperature(x: np.ndarray, y: np.ndarray, w: np.ndarray, b: np.ndarray) -> float:
    """Pick the temperature that minimises validation NLL.

    Training accuracy on seen merchants is ~1.0, so raw softmax scores are
    overconfident by construction. Calibrating on held-out data lets the app
    say "unsure" for real instead of pretending.
    """
    logits = x @ w.T + b
    best_t, best_nll = 1.0, float("inf")
    for t in np.arange(0.2, 4.01, 0.05):
        prob = _softmax(logits, float(t))
        nll = float(-np.log(np.maximum(prob[np.arange(len(y)), y], 1e-9)).mean())
        if nll < best_nll:
            best_t, best_nll = float(t), nll
    return round(best_t, 2)


def expected_calibration_error(prob: np.ndarray, y: np.ndarray, bins: int = 10) -> float:
    conf = prob.max(axis=1)
    pred = prob.argmax(axis=1)
    correct = (pred == y).astype(float)
    ece = 0.0
    for i in range(bins):
        lo, hi = i / bins, (i + 1) / bins
        mask = (conf >= lo) & (conf < hi if i < bins - 1 else conf <= hi)
        if mask.any():
            ece += (mask.mean()) * abs(correct[mask].mean() - conf[mask].mean())
    return float(ece)


def evaluate(
    x: np.ndarray,
    y: np.ndarray,
    w: np.ndarray,
    b: np.ndarray,
    temperature: float = 1.0,
) -> dict:
    prob = predict(x, w, b, temperature)
    pred = prob.argmax(axis=1)
    acc = float((pred == y).mean())
    recalls = {}
    for i, name in enumerate(CATEGORIES):
        mask = y == i
        if mask.any():
            recalls[name] = float((pred[mask] == i).mean())
    confusion = np.zeros((len(CATEGORIES), len(CATEGORIES)), dtype=int)
    for truth, got in zip(y, pred):
        confusion[truth, got] += 1
    calibrated = float(np.mean(prob.max(axis=1)))
    return {
        "accuracy": round(acc, 4),
        "mean_confidence": round(calibrated, 4),
        "ece": round(expected_calibration_error(prob, y), 4),
        "recall": {k: round(v, 3) for k, v in recalls.items()},
        "confusion": confusion.tolist(),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "docs/data/classifier.json"))
    parser.add_argument("--seed", type=int, default=20261208)
    args = parser.parse_args()

    started = time.time()
    splits = build_split(seed=args.seed)
    xtr, ytr = to_matrix(splits["train"])
    xva, yva = to_matrix(splits["val"])
    xde, yde = to_matrix(splits["test_desc"])
    xba, yba = to_matrix(splits["test_bare"])

    w, b = train(xtr, ytr)
    temperature = fit_temperature(xva, yva, w, b)
    val = evaluate(xva, yva, w, b, temperature)
    test_desc = evaluate(xde, yde, w, b, temperature)
    test_bare = evaluate(xba, yba, w, b, temperature)
    train_metrics = evaluate(xtr[:2000], ytr[:2000], w, b, temperature)

    payload = {
        "version": "1.0.0",
        "kind": "hashed-char-ngram-logreg",
        "dim": DIM,
        "ngram_sizes": [3, 4, 5],
        "classes": CATEGORIES,
        "bias": [round(float(v), 4) for v in b],
        "temperature": temperature,
        "weights": [[round(float(v), 4) for v in row] for row in w],
        "metrics": {
            "train_size": len(splits["train"]),
            "val_size": len(splits["val"]),
            "test_size_descriptive": len(splits["test_desc"]),
            "test_size_bare": len(splits["test_bare"]),
            "train_sample_accuracy": train_metrics["accuracy"],
            "val_accuracy": val["accuracy"],
            "test_accuracy_descriptive": test_desc["accuracy"],
            "test_accuracy_bare": test_bare["accuracy"],
            "test_accuracy_unseen": round(
                (test_desc["accuracy"] * len(splits["test_desc"])
                 + test_bare["accuracy"] * len(splits["test_bare"]))
                / (len(splits["test_desc"]) + len(splits["test_bare"])),
                4,
            ),
            "test_mean_confidence": test_desc["mean_confidence"],
            "test_bare_mean_confidence": test_bare["mean_confidence"],
            "test_ece": test_desc["ece"],
            "temperature": temperature,
            "test_recall": test_desc["recall"],
            "test_confusion": test_desc["confusion"],
            "train_seconds": round(time.time() - started, 1),
        },
        "card": {
            "trained_on": "synthetic statement lines (invented merchants, no real accounts)",
            "purpose": "route a statement line to a spend category so the cash model knows what is fixed, what is discretionary and what is cancellable",
            "known_limits": [
                "Merchant names in languages other than English are out of distribution.",
                "A line with almost no letters (for example a bare card number) falls back to 'other'.",
                "Categories describe intent, not necessity: a gym is a subscription until the person marks it as kept.",
            ],
        },
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KB)")
    print("val accuracy      ", val["accuracy"])
    print("test descriptive  ", test_desc["accuracy"], "(unseen brands + category word)")
    print("test bare         ", test_bare["accuracy"], "(unseen brand, no category word)")
    print("mean confidence   ", test_desc["mean_confidence"], "ece", test_desc["ece"], "T", temperature)
    print("weakest recalls   ", sorted(test_desc["recall"].items(), key=lambda kv: kv[1])[:4])


if __name__ == "__main__":
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    main()
