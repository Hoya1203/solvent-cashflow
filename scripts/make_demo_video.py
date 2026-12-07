#!/usr/bin/env python3
"""Build the demo video from real screenshots of the running app.

    python3 scripts/capture_screens.py     # first: real screenshots
    python3 scripts/make_demo_video.py     # then: this

Cards are drawn with PIL, screenshots are placed as they were captured, and the
narration is synthesised per scene so each scene's length follows its own voice
track. Nothing in the video is a mock-up.
"""

from __future__ import annotations

import asyncio
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "demo_assets"
BUILD = ASSETS / "_build"
OUT = ROOT / "demo.mp4"

W, H = 1920, 1080
FPS = 30

PAPER = (244, 241, 233)
INK = (24, 26, 28)
INK2 = (70, 75, 80)
MUTED = (123, 127, 130)
LINE = (224, 217, 203)
ACCENT = (31, 75, 67)
RISK = (168, 71, 42)

SERIF = "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"
SERIF_B = "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf"
SANS = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
SANS_B = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
MONO = "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


@dataclass
class Scene:
    kind: str
    narration: str
    title: str = ""
    kicker: str = ""
    body: list[str] | None = None
    image: str | None = None
    crop: tuple[int, int, int, int] | None = None
    caption: str = ""
    scroll: float = 0.0


SCENES = [
    Scene(
        kind="title",
        kicker="SLAY HACKS 2026 · solo entry",
        title="Solvent",
        body=["Know your next sixty days", "before they happen."],
        narration=(
            "This is Solvent. It answers the question most budgeting apps go out of their way "
            "to avoid. Not what did I spend last month — but which day am I actually going to "
            "run out of money, and what is the cheapest change that prevents it."
        ),
    ),
    Scene(
        kind="card",
        kicker="The problem",
        title="Rent leaves on the first.",
        body=[
            "The invoice arrives when the client feels like it.",
            "A list of what she already spent does not show her January.",
        ],
        narration=(
            "Maya is a freelance designer. Her rent leaves on the first of the month. Her "
            "biggest invoice arrives whenever her client decides to pay it. Irregular income "
            "does not mean she spends badly. It means her calendar and her cash disagree, and "
            "no spending report will ever show that."
        ),
    ),
    Scene(
        kind="shot",
        kicker="Reading the statement",
        image="overview.png",
        crop=(330, 150, 2870, 830),
        caption="Two input facts — a balance and a statement — and no bank login.",
        narration=(
            "So Solvent reads her statement in the browser — nothing uploaded, no account, no "
            "bank connection — and simulates twelve hundred versions of the next sixty days. "
            "Here is the headline. In one of three of those futures she goes below zero, most "
            "likely on January first, when rent lands three days before her largest invoice."
        ),
    ),
    Scene(
        kind="shot",
        kicker="A distribution, not a promise",
        image="overview.png",
        crop=(330, 900, 2870, 1720),
        caption="1,200 paths · median line, 50% and 80% bands, zero line in red.",
        narration=(
            "This is not one confident line pretending to be a forecast. It is the whole "
            "distribution. The dark line is the median. The band is where eighty percent of "
            "futures land. And the red line is zero, which is the only line that actually "
            "matters."
        ),
    ),
    Scene(
        kind="shot",
        kicker="What repeats",
        image="bills.png",
        crop=(330, 330, 2870, 1480),
        caption="Found from the gaps between charges — each card shows its own evidence.",
        narration=(
            "The app also works out what repeats, by looking at the gaps between charges "
            "instead of asking her to type in her bills. Fourteen commitments. It notices a "
            "subscription that quietly went up five dollars, and two cloud storage plans doing "
            "exactly the same job."
        ),
    ),
    Scene(
        kind="shot",
        kicker="The cheapest fix",
        image="plan.png",
        crop=(330, 560, 2870, 1980),
        caption="Every lever, simulated against the same random draws.",
        narration=(
            "Now the part that matters. The planner tries every change it can make, and measures "
            "each one against the same random draws so the difference is the change and not the "
            "noise. The cheapest fix is not cancelling subscriptions. It is three phone calls: "
            "invoice one client ten days earlier, invoice the other earlier too, and ask the "
            "landlord to take rent one week later. Thirty-three percent becomes ten, and it "
            "costs nothing."
        ),
    ),
    Scene(
        kind="shot",
        kicker="Rehearsed, not guessed",
        image="after.png",
        crop=(330, 150, 2870, 830),
        caption="The same month, with the plan applied — 10% risk, no cancellations.",
        narration=(
            "She can rehearse the plan before she makes a single call. The risk falls, the "
            "lowest ten percent case rises above zero, and the amount she can safely spend this "
            "week becomes a number instead of a feeling."
        ),
    ),
    Scene(
        kind="shot",
        kicker="The honest part",
        image="plan.png",
        crop=(330, 1900, 2870, 2760),
        caption="What is left is the invoice itself: a buffer, and the app names the amount.",
        narration=(
            "And the app is honest about what is left. Some of that risk is one client paying "
            "late, and no cancellation fixes that. So instead of overselling the plan, it says "
            "so, and gives the number that would close the gap."
        ),
    ),
    Scene(
        kind="shot",
        kicker="On-device machine learning",
        image="checks.png",
        crop=(330, 330, 2870, 1180),
        caption="28 engine tests run in the tab; the Python pipeline has its own suite.",
        narration=(
            "The classifier that reads each merchant is a real logistic regression, trained on "
            "synthetic statements and shipped as 173 kilobytes of weights. It reports its own "
            "accuracy — ninety-four percent on merchants it has never seen when the line carries "
            "a descriptive word, and fifty-one percent on bare brand names. That second number is "
            "published because it is bad, which is why every category is one tap from being "
            "corrected, and why a category never moves money on its own."
        ),
    ),
    Scene(
        kind="card",
        kicker="What it is not",
        title="No account. No upload. No advice it cannot show its working for.",
        body=[
            "Every risk number opens the arithmetic behind it.",
            "Every repeating bill opens the gaps and amounts it was inferred from.",
        ],
        narration=(
            "It is not a bank, it does not move money, and it does not ask to be trusted. Every "
            "risk number opens the arithmetic behind it. Every repeating bill opens the gaps and "
            "amounts it was inferred from. A forecast is a distribution, and it says so."
        ),
    ),
    Scene(
        kind="title",
        kicker="SLAY HACKS 2026",
        title="Solvent",
        body=["hoya1203.github.io/solvent-cashflow", "github.com/Hoya1203/solvent-cashflow"],
        narration=(
            "Solvent. Know your next sixty days before they happen. Live at hoya1203 dot github "
            "dot io slash solvent cashflow, with the source on GitHub."
        ),
    ),
]


def wrap(draw: ImageDraw.ImageDraw, text: str, fnt: ImageFont.FreeTypeFont, width: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    line = ""
    for word in words:
        trial = f"{line} {word}".strip()
        if draw.textlength(trial, font=fnt) <= width:
            line = trial
        else:
            if line:
                lines.append(line)
            line = word
    if line:
        lines.append(line)
    return lines


def background() -> tuple[Image.Image, ImageDraw.ImageDraw]:
    img = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(img)
    # quiet grid, barely there
    for x in range(0, W, 120):
        draw.line([(x, 0), (x, H)], fill=(240, 236, 226))
    for y in range(0, H, 120):
        draw.line([(0, y), (W, y)], fill=(240, 236, 226))
    return img, draw


def kicker(draw: ImageDraw.ImageDraw, text: str, xy=(140, 120), colour=MUTED) -> None:
    fnt = font(MONO, 22)
    x, y = xy
    for ch in text.upper():
        draw.text((x, y), ch, font=fnt, fill=colour)
        x += draw.textlength(ch, font=fnt) + 4


def render_card(scene: Scene) -> Image.Image:
    img, draw = background()
    kicker(draw, scene.kicker)
    y = 300
    if scene.title:
        fnt = font(SERIF_B, 116 if len(scene.title) < 20 else 84)
        for line in wrap(draw, scene.title, fnt, 1500):
            draw.text((140, y), line, font=fnt, fill=INK)
            y += int(fnt.size * 1.12)
    y += 26
    body_font = font(SERIF, 46)
    for line in scene.body or []:
        for wrapped in wrap(draw, line, body_font, 1400):
            draw.text((140, y), wrapped, font=body_font, fill=INK2)
            y += 62
    draw.rectangle([(0, H - 12), (W, H)], fill=ACCENT)
    return img


def render_title(scene: Scene) -> Image.Image:
    img, draw = background()
    # horizon mark
    draw.arc([(W - 620, 210), (W + 60, 890)], start=200, end=340, fill=ACCENT, width=3)
    kicker(draw, scene.kicker, (140, 300))
    fnt = font(SERIF_B, 190)
    draw.text((140, 360), scene.title, font=fnt, fill=INK)
    y = 600
    body_font = font(SERIF, 54)
    for line in scene.body or []:
        colour = ACCENT if line.startswith("http") or line.startswith("hoya") or line.startswith("github") else INK2
        draw.text((142, y), line, font=body_font, fill=colour)
        y += 78
    draw.rectangle([(0, H - 12), (W, H)], fill=ACCENT)
    return img


def render_shot(scene: Scene) -> Image.Image:
    img, draw = background()
    kicker(draw, scene.kicker)

    source = Image.open(ASSETS / scene.image).convert("RGB")
    if scene.crop:
        left, top, right, bottom = scene.crop
        source = source.crop((left, top, right, bottom))

    box_w, box_h = 1640, 760
    scale = min(box_w / source.width, box_h / source.height)
    shot = source.resize((int(source.width * scale), int(source.height * scale)), Image.LANCZOS)

    x = (W - shot.width) // 2
    y = 190
    shadow = Image.new("RGB", (shot.width + 40, shot.height + 40), PAPER)
    ImageDraw.Draw(shadow).rounded_rectangle(
        [(20, 20), (shot.width + 20, shot.height + 20)], radius=18, fill=(226, 220, 208)
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    img.paste(shadow, (x - 20, y - 14))

    mask = Image.new("L", shot.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([(0, 0), shot.size], radius=14, fill=255)
    img.paste(shot, (x, y), mask)
    draw.rounded_rectangle([(x, y), (x + shot.width, y + shot.height)], radius=14, outline=LINE, width=2)

    if scene.caption:
        cap_font = font(SANS, 26)
        draw.text((140, H - 148), scene.caption, font=cap_font, fill=MUTED)
    draw.rectangle([(0, H - 12), (W, H)], fill=ACCENT)
    return img


RENDER = {"title": render_title, "card": render_card, "shot": render_shot}


async def synth(text: str, path: Path) -> None:
    import edge_tts

    voice = "en-US-AndrewNeural"
    communicate = edge_tts.Communicate(text, voice, rate="+2%")
    await communicate.save(str(path))


def duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", str(path)],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(json.loads(out.stdout)["format"]["duration"])


def main() -> None:
    BUILD.mkdir(parents=True, exist_ok=True)
    audio_dir = BUILD / "audio"
    audio_dir.mkdir(exist_ok=True)

    clips = []
    for index, scene in enumerate(SCENES):
        audio = audio_dir / f"{index:02d}.mp3"
        if not audio.exists():
            asyncio.run(synth(scene.narration, audio))
        length = duration(audio)
        frame = RENDER[scene.kind](scene)
        png = BUILD / f"{index:02d}.png"
        frame.save(png)

        scene_seconds = round(length + 1.15, 2)
        clip = BUILD / f"{index:02d}.mp4"
        # held frame with a very slight push-in, plus 0.3s of lead-in silence
        subprocess.run(
            [
                "ffmpeg", "-y", "-loop", "1", "-i", str(png), "-i", str(audio),
                "-filter_complex",
                f"[0:v]scale=2200:-1,zoompan=z='min(1+0.00035*on,1.04)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS},format=yuv420p[v];"
                f"[1:a]adelay=300|300,apad=pad_dur=0.85[a]",
                "-map", "[v]", "-map", "[a]",
                "-t", f"{scene_seconds}", "-r", str(FPS),
                "-c:v", "libx264", "-preset", "medium", "-crf", "19",
                "-c:a", "aac", "-b:a", "160k", "-ar", "44100",
                str(clip),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        clips.append(clip)
        print(f"scene {index:02d} {scene.kind:5s} {scene_seconds:5.2f}s  {scene.kicker}")

    concat_file = BUILD / "concat.txt"
    concat_file.write_text("".join(f"file '{c.name}'\n" for c in clips), encoding="utf-8")
    subprocess.run(
        [
            "ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-c", "copy", "-movflags", "+faststart", str(OUT),
        ],
        check=True,
        cwd=BUILD,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    print(f"wrote {OUT} — {duration(OUT):.1f}s, {OUT.stat().st_size / 1_048_576:.1f} MB")


if __name__ == "__main__":
    main()
