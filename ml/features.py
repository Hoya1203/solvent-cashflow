"""Text features for the on-device merchant classifier.

This module is the *reference implementation* of the featuriser. The browser
copy lives in ``docs/engine/features.js`` and must produce identical buckets;
``ml/tests/test_features.py`` pins the contract with fixed vectors so the two
cannot drift apart silently.

Design notes
------------
* Character 3-5 grams catch the noise every statement line carries: store
  numbers, city codes, phone numbers, payment-processor prefixes. They also
  survive typos and truncation, which word tokens do not.
* Word unigrams carry the meaning that *does* transfer to a merchant the model
  has never read ("COFFEE", "PHARMACY", "INVOICE", "FEE").
* Two disjoint hash spaces keep the two views from colliding with each other.
* Sub-linear term frequency, then L2 normalisation, so a long description
  cannot outvote a short one.
"""

from __future__ import annotations

import math
import re

CHAR_DIM = 1152
WORD_DIM = 384
DIM = CHAR_DIM + WORD_DIM
NGRAM_SIZES = (3, 4, 5)
FNV_OFFSET = 0x811C9DC5
FNV_PRIME = 0x01000193

_NON_ALNUM = re.compile(r"[^a-z0-9]+")
_SPACES = re.compile(r"\s+")


def normalize_text(raw: str) -> str:
    """Lowercase, collapse every run of non-alphanumerics to one space."""
    return _SPACES.sub(" ", _NON_ALNUM.sub(" ", raw.lower())).strip()


def fnv1a(text: str) -> int:
    """32-bit FNV-1a, masked to match JavaScript's ``>>> 0`` arithmetic."""
    h = FNV_OFFSET
    for byte in text.encode("utf-8"):
        h ^= byte
        h = (h * FNV_PRIME) & 0xFFFFFFFF
    return h


def features(raw: str) -> list[tuple[str, int]]:
    """Return ``(feature_name, bucket)`` pairs for one merchant string."""
    text = " " + normalize_text(raw) + " "
    out: list[tuple[str, int]] = []
    for n in NGRAM_SIZES:
        for i in range(0, max(0, len(text) - n + 1)):
            gram = text[i : i + n]
            out.append((gram, fnv1a(f"{gram}|{n}") % CHAR_DIM))
    for word in text.split():
        out.append((word, CHAR_DIM + fnv1a(f"{word}|w") % WORD_DIM))
    return out


def vectorize(raw: str) -> dict[int, float]:
    """Hash counts, sub-linear tf, L2 normalised, as a sparse bucket map."""
    counts: dict[int, int] = {}
    for _name, bucket in features(raw):
        counts[bucket] = counts.get(bucket, 0) + 1
    if not counts:
        return {}
    sparse = {b: 1.0 + math.log(c) for b, c in counts.items()}
    norm = math.sqrt(sum(v * v for v in sparse.values()))
    return {b: v / norm for b, v in sparse.items()}


def feature_names(raw: str) -> dict[int, str]:
    """Bucket -> a readable feature name, for the 'why this category' panel."""
    names: dict[int, str] = {}
    for name, bucket in features(raw):
        names.setdefault(bucket, name)
    return names
