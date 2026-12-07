#!/usr/bin/env python3
"""Build the demo persona that ships with the app.

    python3 ml/generate_persona.py --out docs/data/demo.json

Maya R. is invented. The point of the persona is that it is *hard*: a freelance
designer whose biggest invoice has no fixed date, who pays rent eleven days
before that invoice usually lands, and who has quietly accumulated four
subscriptions for two jobs she actually has.
"""

from __future__ import annotations

import argparse
import json
import random
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

TODAY = date(2026, 12, 8)
START = date(2026, 8, 10)


def d(month: int, day: int, year: int = 2026) -> str:
    return date(year, month, day).isoformat()


def build() -> dict:
    rng = random.Random(20261208)
    rows: list[tuple[str, str, float]] = []

    def add(day: str, description: str, amount: float) -> None:
        rows.append((day, description, round(amount, 2)))

    # ---- committed costs -------------------------------------------------
    for month, day in [(9, 1), (10, 1), (11, 1), (12, 1)]:
        add(d(month, day), "RENT — HARBORVIEW APTS #4B", -2350.00)
    for month, day, amount in [(9, 8, -71.40), (10, 7, -84.20), (11, 6, -79.55), (12, 5, -92.10)]:
        add(d(month, day), "CITY LIGHT & POWER", amount)
    for month, day in [(9, 12), (10, 12), (11, 12), (12, 11)]:
        add(d(month, day), "FIBERLINK INTERNET", -65.00)
    for month in (9, 10, 11, 12):
        add(d(month, 18), "MOBILE ONE WIRELESS", -45.00)
    for month in (9, 10, 11, 12):
        add(d(month, 3), "IRONHOUSE GYM MEMBERSHIP", -39.00)
    for month in (9, 10, 11, 12):
        add(d(month, 20), "AFFIRM LOAN PAYMENT", -92.10)
    add(d(9, 2), "RENTER INSURANCE — ANNUAL", -212.40)
    for month in (9, 10, 11):
        add(d(month, 25), "STUDENT LOAN SERVICER", -310.00)
    for month in (9, 10, 11):
        add(d(month, 16), "TRANSFER TO SAVINGS TAX RESERVE", -400.00)

    # ---- subscriptions (two jobs, four bills) ---------------------------
    add(d(9, 14), "ADOBE CREATIVE CLOUD 800-833-6687", -54.99)
    add(d(10, 14), "ADOBE CREATIVE CLOUD 800-833-6687", -54.99)
    add(d(11, 14), "ADOBE CREATIVE CLOUD 800-833-6687", -59.99)
    for month in (9, 10, 11):
        add(d(month, 22), "FIGMA PROFESSIONAL", -15.00)
    for month in (9, 10, 11):
        add(d(month, 9), "NOTION PLUS", -10.00)
    for month in (9, 10, 11):
        add(d(month, 19), "DROPBOX PLUS 12GB", -11.99)
    for month in (9, 10, 11):
        add(d(month, 27), "GOOGLE ONE STORAGE", -9.99)
    for month in (9, 10, 11):
        add(d(month, 6), "STREAMFLIX", -17.99)

    # ---- income ----------------------------------------------------------
    add(d(8, 17), "NORTHWIND STUDIO — INVOICE 0981", 3150.00)
    add(d(9, 14), "NORTHWIND STUDIO — INVOICE 1042", 3200.00)
    add(d(10, 15), "NORTHWIND STUDIO — INVOICE 1097", 2950.00)
    add(d(11, 13), "NORTHWIND STUDIO — INVOICE 1153", 3400.00)
    for month, day in [(9, 5), (10, 5), (11, 4), (12, 3)]:
        add(d(month, day), "ELM & CO — INVOICE 118", 1450.00)
    for day, amount in [
        (d(8, 21), 420.00),
        (d(9, 8), 180.00),
        (d(9, 29), 640.00),
        (d(10, 12), 210.00),
        (d(11, 6), 380.00),
        (d(11, 24), 260.00),
    ]:
        add(day, "UPWORK PAYOUT", amount)

    # ---- everyday spending ----------------------------------------------
    groceries = [
        ("WHOLE FOODS MKT #10234", 88.40),
        ("TRADER JOES #552", 62.10),
        ("SAFEWAY #2210", 104.70),
        ("CORNER GROCERY", 41.20),
        ("WHOLE FOODS MKT #10234", 73.20),
        ("TRADER JOES #552", 58.90),
        ("SAFEWAY #2210", 96.50),
        ("FARMERS MARKET SATURDAY", 34.80),
        ("WHOLE FOODS MKT #10234", 84.60),
        ("TRADER JOES #552", 69.80),
        ("SAFEWAY #2210", 92.40),
        ("CORNER GROCERY", 38.70),
        ("WHOLE FOODS MKT #10234", 77.50),
        ("TRADER JOES #552", 64.30),
        ("SAFEWAY #2210", 98.70),
        ("FARMERS MARKET SATURDAY", 29.40),
        ("WHOLE FOODS MKT #10234", 81.90),
        ("TRADER JOES #552", 66.80),
        ("SAFEWAY #2210", 105.60),
        ("CORNER GROCERY", 44.10),
    ]
    cursor = START + timedelta(days=2)
    for name, amount in groceries:
        add(cursor.isoformat(), name, -amount)
        cursor += timedelta(days=7 + rng.choice([-1, 0, 0, 1]))

    cafes = ["BLUE BOTTLE COFFEE", "STARBUCKS #08812", "CAFE GRUMPY", "ROASTERY NINE"]
    cursor = START + timedelta(days=1)
    while cursor < TODAY:
        add(cursor.isoformat(), rng.choice(cafes), -round(rng.uniform(4.25, 7.75), 2))
        cursor += timedelta(days=rng.choice([1, 2, 2, 3, 3, 4]))

    lunches = [
        "SUSHI KAI",
        "ROMANOS PIZZA",
        "TAQUERIA EL SOL",
        "NOODLE BAR HAO",
        "DOORDASH",
        "CHIPOTLE",
    ]
    cursor = START + timedelta(days=3)
    while cursor < TODAY:
        add(cursor.isoformat(), rng.choice(lunches), -round(rng.uniform(13.5, 38.0), 2))
        cursor += timedelta(days=rng.choice([3, 4, 4, 5, 5, 6]))

    cursor = START + timedelta(days=4)
    while cursor < TODAY:
        add(cursor.isoformat(), rng.choice(["METRO TRANSIT", "METRO TRANSIT", "LYFT RIDE"]),
            -round(rng.uniform(2.75, 3.25) if rng.random() < 0.65 else rng.uniform(11.0, 27.0), 2))
        cursor += timedelta(days=rng.choice([2, 3, 3, 4]))

    for day, amount, name in [
        (d(8, 27), -18.45, "AMAZON MKTPLACE PMTS"),
        (d(9, 11), -42.10, "AMAZON MKTPLACE PMTS"),
        (d(9, 23), -96.30, "TARGET STORE #2210"),
        (d(10, 2), -49.90, "UNIQLO #221"),
        (d(10, 19), -31.25, "AMAZON MKTPLACE PMTS"),
        (d(11, 3), -64.80, "IKEA PORTLAND"),
        (d(11, 21), -26.40, "AMAZON MKTPLACE PMTS"),
        (d(9, 27), -32.50, "AMC THEATRES"),
        (d(10, 24), -48.00, "AMTRAK"),
        (d(10, 9), -85.00, "DENTAL ARTS CLINIC"),
        (d(9, 3), -127.50, "UNIVERSITY BOOKSTORE"),
        (d(11, 2), -19.99, "STEAM GAMES"),
        (d(9, 30), -35.00, "OVERDRAFT FEE"),
        (d(10, 29), -35.00, "OVERDRAFT FEE"),
    ]:
        add(day, name, amount)

    rows = [row for row in rows if row[0] <= TODAY.isoformat()]
    rows.sort(key=lambda r: r[0])
    transactions = [
        {"date": day, "description": description, "amount": amount}
        for day, description, amount in rows
    ]

    return {
        "meta": {
            "name": "Maya R.",
            "role": "Freelance brand designer · Seattle",
            "currency": "USD",
            "today": TODAY.isoformat(),
            "horizonDays": 60,
            "startBalance": 1180.00,
            "incomeReliability": 0.95,
            "source": "synthetic",
            "note": "Invented persona used for the demo. No real account data.",
        },
        "transactions": transactions,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "docs/data/demo.json"))
    args = parser.parse_args()
    payload = build()
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=1), encoding="utf-8")
    rows = payload["transactions"]
    income = sum(r["amount"] for r in rows if r["amount"] > 0)
    spend = sum(r["amount"] for r in rows if r["amount"] < 0)
    print(f"wrote {out} — {len(rows)} transactions, income {income:,.2f}, spend {spend:,.2f}")


if __name__ == "__main__":
    main()
