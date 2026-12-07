"""Synthetic statement-line corpus for training and honestly testing the
merchant classifier.

Two brand pools per category: the ``seen`` pool is what the model trains on,
the ``unseen`` pool is only used for the held-out test split. The test split
comes in two flavours on purpose:

* ``descriptive`` — the line carries a category word the model could have
  learned from other merchants ("... CAFE", "... PHARMACY", "... INVOICE").
* ``bare`` — an unseen brand plus a store number and nothing else.

Validation uses the unseen pool as well, because its only job is fitting the
confidence temperature — a number that has to hold on lines the model has
never read.

Both numbers are published. The gap between them is the honest measure of how
much the classifier is guessing, and it is why the app shows an explicit
"unsure" state below a confidence floor instead of pretending.

Everything here is invented. No real person's statement was used.
"""

from __future__ import annotations

import random
from dataclasses import dataclass

CATEGORIES = [
    "income",
    "housing",
    "utilities",
    "groceries",
    "dining",
    "transport",
    "subscription",
    "shopping",
    "health",
    "education",
    "travel",
    "transfer",
    "fees",
    "entertainment",
    "debt",
]

SEEN: dict[str, list[str]] = {
    "income": [
        "NORTHWIND STUDIO",
        "ELM AND CO",
        "UPWORK",
        "FIVERR",
        "STRIPE",
        "MERIDIAN PARTNERS",
        "DESIGN CONTRACT",
    ],
    "housing": [
        "HARBORVIEW APTS",
        "PROPERTY MGMT",
        "APARTMENT",
        "LANDLORD",
        "HILLSIDE RESIDENCES",
    ],
    "utilities": [
        "CITY LIGHT POWER",
        "FIBERLINK",
        "MOBILE ONE",
        "WATER DISTRICT",
        "NORTHGAS",
        "ELECTRIC BILL",
    ],
    "groceries": [
        "WHOLE FOODS MKT",
        "TRADER JOES",
        "SAFEWAY",
        "KROGER",
        "ALDI",
        "CORNER GROCERY",
        "FARMERS MARKET",
    ],
    "dining": [
        "BLUE BOTTLE",
        "CHIPOTLE",
        "SUSHI KAI",
        "ROMANOS",
        "DOORDASH",
        "STARBUCKS",
        "TAQUERIA EL SOL",
    ],
    "transport": [
        "METRO TRANSIT",
        "LYFT",
        "UBER",
        "SHELL",
        "PARKMOBILE",
        "CITY BIKE",
    ],
    "debt": [
        "AFFIRM LOAN PAYMENT",
        "KLARNA INSTALLMENT",
        "CREDIT CARD PAYMENT",
        "AUTO LOAN",
        "STUDENT LOAN SERVICER",
    ],
    "subscription": [
        "ADOBE",
        "FIGMA",
        "NOTION",
        "STREAMFLIX",
        "SPOTIFY",
        "ICLOUD",
        "DROPBOX PLUS",
        "APPLE MUSIC",
        "GOOGLE ONE STORAGE",
        "NOTION PLUS",
        "FIGMA PROFESSIONAL",
    ],
    "shopping": [
        "AMAZON MKTPLACE",
        "TARGET",
        "UNIQLO",
        "EBAY",
        "IKEA",
        "ETSY",
    ],
    "health": [
        "CVS",
        "WALGREENS",
        "DENTAL ARTS",
        "URGENT CARE",
        "GOODRX",
        "VISION CENTER",
    ],
    "education": [
        "COURSERA",
        "UNIVERSITY BOOKSTORE",
        "UDEMY",
        "EDX",
        "CAMPUS TUITION OFFICE",
    ],
    "travel": [
        "DELTA AIR LINES",
        "AIRBNB",
        "BOOKING COM",
        "AMTRAK",
        "EXPEDIA",
        "HOTEL TAXIL",
    ],
    "transfer": [
        "TRANSFER TO SAVINGS",
        "ZELLE",
        "VENMO",
        "ATM WITHDRAWAL",
        "ONLINE BANK",
    ],
    "fees": [
        "OVERDRAFT FEE",
        "ATM SERVICE FEE",
        "MONTHLY MAINTENANCE FEE",
        "LATE PAYMENT FEE",
        "RETURNED ITEM FEE",
    ],
    "entertainment": [
        "AMC THEATRES",
        "STEAM GAMES",
        "TICKETMASTER",
        "LIVE NATION",
        "BOWLERO",
    ],
}

UNSEEN: dict[str, list[str]] = {
    "income": ["GUMROAD", "PATREON", "ACME FREELANCE", "BRIGHT FIELD", "NORTHSTAR"],
    "housing": ["SKYLINE RESIDENCES", "BAY MGMT", "STUDIO LEASE", "TOWER APARTMENT"],
    "utilities": ["METRO WATER WORKS", "VALLEY GAS ENERGY", "CLEARWAVE", "SOLAR POWER", "WIRELESS PLAN"],
    "groceries": ["LIDL", "SPROUTS FARMERS", "HEB", "WEGMANS", "VEGGIE BOX"],
    "dining": ["PRET A MANGER", "LA TAVERNA", "NOODLE BAR HAO", "PIZZA ROMA", "COFFEE ROASTERS", "GRILL HOUSE"],
    "transport": ["CITY TRANSIT AUTHORITY", "EXXON", "BIRD SCOOTER", "PARKING METER", "TAXI SERVICE", "RAIL TICKET"],
    "subscription": ["CANVA", "HULU", "PASSWORD VAULT", "AUDIBLE", "YOUTUBE PREMIUM", "SOFTWARE LICENSE"],
    "shopping": ["ZARA", "BEST BUY", "WAYFAIR", "SHOE OUTLET", "APPAREL STORE"],
    "health": ["RITE AID", "CITY CLINIC", "LENSCRAFTERS", "PHYSIO THERAPY", "DENTAL CLINIC"],
    "education": ["TUITION OFFICE", "ONLINE COURSE", "STUDY GUIDE", "LANGUAGE CLASS"],
    "travel": ["UNITED AIRLINES", "HOTELS COM", "HERTZ", "RAIL PASS", "FLIGHT BOOKING"],
    "transfer": ["CASH APP", "WISE", "SAVINGS DEPOSIT", "BANK TRANSFER"],
    "fees": ["RETURNED PAYMENT FEE", "FOREIGN TRANSACTION FEE", "EXPEDITED PAYMENT FEE"],
    "debt": ["SOFI LOAN PAYMENT", "MONTHLY INSTALLMENT PLAN", "CARD PAYMENT THANK YOU", "FINANCING PAYMENT"],
    "entertainment": ["REGAL CINEMAS", "EVENTBRITE", "ARCADE CITY", "COMEDY CLUB", "MUSEUM ADMISSION"],
}

# Category words that show up in real statement lines next to the brand.
DESCRIPTORS: dict[str, list[str]] = {
    "income": ["INVOICE PAYMENT", "PAYOUT", "RETAINER PAYMENT", "CONTRACT PAYMENT"],
    "housing": ["RENT PAYMENT", "APARTMENT RENT", "LEASE PAYMENT"],
    "utilities": ["UTILITY BILL", "INTERNET SERVICE", "POWER BILL", "WATER BILL"],
    "groceries": ["SUPERMARKET", "GROCERY STORE", "FOOD MARKET"],
    "dining": ["CAFE", "RESTAURANT", "COFFEE", "PIZZA", "SUSHI BAR", "GRILL", "BAKERY", "DELI", "NOODLE"],
    "transport": ["TRANSIT", "FUEL", "RIDE", "PARKING", "SCOOTER RENTAL", "TAXI"],
    "subscription": ["SUBSCRIPTION", "PRO PLAN", "MEMBERSHIP", "MONTHLY PLAN"],
    "shopping": ["STORE", "ELECTRONICS", "FASHION", "HOME DECOR", "OUTLET"],
    "health": ["PHARMACY", "CLINIC", "OPTICAL", "DENTAL", "THERAPY"],
    "education": ["TUITION", "COURSE", "BOOKSTORE", "CLASS"],
    "travel": ["AIRLINES", "FLIGHT", "HOTEL BOOKING", "CAR RENTAL", "RAIL PASS"],
    "transfer": ["TRANSFER", "CASHOUT", "DEPOSIT"],
    "fees": ["SERVICE FEE", "TRANSACTION FEE"],
    "debt": ["LOAN PAYMENT", "INSTALLMENT PLAN", "FINANCING PAYMENT", "CARD PAYMENT"],
    "entertainment": ["CINEMA", "TICKETS", "ARCADE", "GAMES"],
}

CITIES = [
    ("SEATTLE", "WA"),
    ("PORTLAND", "OR"),
    ("OAKLAND", "CA"),
    ("AUSTIN", "TX"),
    ("CHICAGO", "IL"),
    ("DENVER", "CO"),
    ("BROOKLYN", "NY"),
    ("BUSAN", "KR"),
]

PROCESSORS = ["SQ *", "TST*", "POS ", "PAYPAL *", "SP ", "DD *", ""]


@dataclass(frozen=True)
class Sample:
    text: str
    label: str


def _noise(brand: str, rng: random.Random, bare: bool = False) -> str:
    """Attach the noise a real statement line carries."""
    city, state = rng.choice(CITIES)
    shape = rng.randrange(3) if bare else rng.randrange(10)
    if shape == 0:
        return f"{rng.choice(PROCESSORS)}{brand} #{rng.randrange(1, 99999):05d}"
    if shape == 1:
        return f"{brand} #{rng.randrange(100, 9999)} {city} {state}"
    if shape == 2:
        return f"{brand} {rng.randrange(1, 13):02d}/{rng.randrange(1, 29):02d}"
    if shape == 3:
        return f"{brand} 800-{rng.randrange(200, 999)}-{rng.randrange(1000, 9999)}"
    if shape == 4:
        return f"{brand} {city} {state}"
    if shape == 5:
        return f"{brand} TERMINAL {rng.randrange(1, 9)}"
    if shape == 6:
        return f"{rng.choice(PROCESSORS)}{brand} ONLINE"
    if shape == 7:
        return f"{brand} - CARD {rng.randrange(1000, 9999)}"
    if shape == 8:
        return f"{brand} {rng.randrange(10, 99)}"
    return f"{rng.choice(PROCESSORS)}{brand}"


def _line(brand: str, label: str, rng: random.Random, descriptor_rate: float) -> Sample:
    text = brand
    if descriptor_rate and rng.random() < descriptor_rate:
        text = f"{brand} {rng.choice(DESCRIPTORS[label])}"
    return Sample(_noise(text, rng), label)


def build_split(seed: int = 20261208) -> dict[str, list[Sample]]:
    """Return deterministic train / validation / test splits."""
    rng = random.Random(seed)
    train: list[Sample] = []
    val: list[Sample] = []
    test_desc: list[Sample] = []
    test_bare: list[Sample] = []

    for label in CATEGORIES:
        for _ in range(340):
            train.append(_line(rng.choice(SEEN[label]), label, rng, 0.55))
        # Validation draws unseen brands too: it is used to calibrate the
        # confidence temperature, and confidence has to mean something on the
        # lines a real user will paste in, not on brands the model memorised.
        for _ in range(70):
            val.append(_line(rng.choice(UNSEEN[label]), label, rng, 0.95))
        for _ in range(70):
            test_desc.append(_line(rng.choice(UNSEEN[label]), label, rng, 0.95))
        for _ in range(40):
            bare = _noise(rng.choice(UNSEEN[label]), rng, bare=True)
            test_bare.append(Sample(bare, label))

    for rows in (train, val, test_desc, test_bare):
        rng.shuffle(rows)
    return {"train": train, "val": val, "test_desc": test_desc, "test_bare": test_bare}


if __name__ == "__main__":  # pragma: no cover - inspection helper
    splits = build_split()
    for name, rows in splits.items():
        print(name, len(rows), rows[0])
