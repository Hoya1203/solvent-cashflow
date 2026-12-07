"""Tests for the classifier pipeline and the exported model.

Run from the repository root:

    python3 -m pytest ml/tests -q
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ml"))

from corpus import CATEGORIES, SEEN, UNSEEN, build_split  # noqa: E402
from features import CHAR_DIM, DIM, WORD_DIM, vectorize  # noqa: E402
from train import evaluate, predict, to_matrix  # noqa: E402

MODEL_PATH = ROOT / "docs/data/classifier.json"

# Pinned in ml/features.py and docs/engine/features.js: if either side drifts,
# this hash changes and the cross-language contract fails loudly.
PINNED = {
    "SQ *BLUE BOTTLE COFFEE 12/03": "3851c0349243c39348c74187fd59b742586c18dea313d4b04b66b68ecc2b8248",
    "OVERDRAFT FEE": "6518335aac4499b5577b4446e3897fec9ed5e908f82e954a598ded0c8fd27528",
    "WHOLEFDS MKT #10234 SEATTLE WA": "7f46dac2868db001dc44f254aa3729d296b1224ff71845b94f6dd061d0c58a77",
}


def fingerprint(text: str) -> str:
    vec = vectorize(text)
    payload = "|".join(f"{b}:{round(v, 6):.6f}" for b, v in sorted(vec.items()))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


class TestFeaturiser:
    @pytest.mark.parametrize("text,digest", PINNED.items())
    def test_pinned_vectors(self, text: str, digest: str) -> None:
        assert fingerprint(text) == digest

    def test_buckets_are_in_range(self) -> None:
        for bucket in vectorize("PAYPAL *ADOBE CREATIVE CLOUD 408-536-6000").keys():
            assert 0 <= bucket < DIM

    def test_char_and_word_spaces_do_not_overlap(self) -> None:
        assert CHAR_DIM + WORD_DIM == DIM

    def test_vector_is_l2_normalised(self) -> None:
        vec = vectorize("STARBUCKS #2231 SEATTLE WA")
        norm = sum(v * v for v in vec.values()) ** 0.5
        assert abs(norm - 1.0) < 1e-9

    def test_noise_does_not_change_the_meaningful_grams(self) -> None:
        a = set(vectorize("ADOBE CREATIVE CLOUD").keys())
        b = set(vectorize("ADOBE CREATIVE CLOUD 800-833-6687 12/03").keys())
        # at least 80% of the clean line's buckets survive the noise
        assert len(a & b) / len(a) > 0.8

    def test_empty_and_symbol_only_inputs(self) -> None:
        assert vectorize("") == {}
        assert vectorize("###  ///") == {}


class TestCorpus:
    def test_deterministic(self) -> None:
        a, b = build_split(seed=11), build_split(seed=11)
        assert [s.text for s in a["train"]] == [s.text for s in b["train"]]

    def test_seed_changes_order(self) -> None:
        a, b = build_split(seed=11), build_split(seed=12)
        assert [s.text for s in a["train"]] != [s.text for s in b["train"]]

    def test_every_category_represented(self) -> None:
        splits = build_split()
        for name in ("train", "val", "test_desc", "test_bare"):
            labels = {s.label for s in splits[name]}
            assert labels == set(CATEGORIES), name

    def test_test_brands_are_unseen_during_training(self) -> None:
        seen = {b for brands in SEEN.values() for b in brands}
        splits = build_split()
        for row in splits["test_bare"]:
            assert not any(row.text.startswith(brand) for brand in seen), row.text

    def test_unseen_pool_does_not_overlap_seen_pool(self) -> None:
        seen = {b for brands in SEEN.values() for b in brands}
        unseen = {b for brands in UNSEEN.values() for b in brands}
        assert seen.isdisjoint(unseen)


class TestExportedModel:
    @pytest.fixture(scope="class")
    def model(self) -> dict:
        if not MODEL_PATH.exists():
            pytest.skip("run `python3 ml/train.py` first")
        return json.loads(MODEL_PATH.read_text(encoding="utf-8"))

    def test_shape(self, model: dict) -> None:
        assert model["dim"] == DIM
        assert model["classes"] == CATEGORIES
        assert len(model["weights"]) == len(CATEGORIES)
        assert all(len(row) == DIM for row in model["weights"])
        assert len(model["bias"]) == len(CATEGORIES)

    def test_weights_are_finite_and_small(self, model: dict) -> None:
        w = np.array(model["weights"], dtype=np.float64)
        assert np.isfinite(w).all()
        assert np.abs(w).max() < 5

    def test_published_accuracy_descriptive(self, model: dict) -> None:
        assert model["metrics"]["test_accuracy_descriptive"] >= 0.90

    def test_published_accuracy_bare_is_honest(self, model: dict) -> None:
        # The model is allowed to be bad on bare brand names; it is not allowed
        # to claim otherwise. This test pins the disclosure, not a target.
        assert 0.30 <= model["metrics"]["test_accuracy_bare"] <= 0.70

    def test_calibration_is_reported(self, model: dict) -> None:
        assert model["metrics"]["test_ece"] <= 0.06
        assert model["temperature"] > 0

    def test_model_card_exists(self, model: dict) -> None:
        card = model["card"]
        assert card["known_limits"] and card["purpose"] and card["trained_on"]

    def test_inference_matches_reference(self, model: dict) -> None:
        """Re-run inference from the exported JSON, not the in-memory model."""
        w = np.array(model["weights"], dtype=np.float64)
        b = np.array(model["bias"], dtype=np.float64)
        rows = [
            ("SQ *BLUE BOTTLE COFFEE 12/03", "dining"),
            ("ADOBE CREATIVE CLOUD 800-833-6687", "subscription"),
            ("RENT HARBORVIEW APTS #12", "housing"),
            ("OVERDRAFT FEE", "fees"),
            ("UPWORK PAYOUT 12/01", "income"),
        ]
        for text, expected in rows:
            vec = vectorize(text)
            x = np.zeros((1, DIM))
            for bucket, value in vec.items():
                x[0, bucket] = value
            prob = predict(x, w, b, model["temperature"])[0]
            got = CATEGORIES[int(prob.argmax())]
            assert got == expected, f"{text} -> {got}"


class TestTrainingPipeline:
    def test_gradient_training_beats_chance(self) -> None:
        splits = build_split(seed=5)
        xtr, ytr = to_matrix(splits["train"])
        xde, yde = to_matrix(splits["test_desc"])
        from train import train

        w, b = train(xtr, ytr, epochs=6)
        metrics = evaluate(xde, yde, w, b)
        assert metrics["accuracy"] > 0.5
