#!/usr/bin/env python3
"""Capture the screenshots used in the demo video and the Devpost gallery.

Every image comes from the real app served over HTTP and rendered by Chrome —
nothing is mocked up. A throwaway copy of docs/ gets two capture-only hooks
(?rehearse=N applies a plan, ?evidence=1 opens an evidence drawer) so the video
can show the after-state without a human clicking.

    python3 scripts/capture_screens.py
"""

from __future__ import annotations

import http.server
import shutil
import socket
import socketserver
import subprocess
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
WORK = ROOT / "demo_assets" / "_app"
OUT = ROOT / "demo_assets"
CHROME = "/workspace/.cache/chrome/chrome-linux64/chrome"
LD_PATH = ":".join(
    [
        "/workspace/.cache/aptsys/lib",
        "/workspace/.cache/aptsys/root/usr/lib/x86_64-linux-gnu",
        "/workspace/tmp/chromelibs/ext/usr/lib/x86_64-linux-gnu",
    ]
)

HOOK = """
// ---- capture-only hooks (this file is a throwaway copy, never deployed) ----
const qs = new URLSearchParams(location.search);
if (qs.has('rehearse')) {
  setTimeout(() => {
    runPlans();
    setTimeout(() => applyPlan(Number(qs.get('rehearse'))), 1200);
  }, 700);
}
if (qs.has('evidence')) {
  setTimeout(() => showEvidence(state.ledger.bills[0].id), 800);
}
"""

SHOTS = [
    ("overview", "/#overview", 1600, 2100),
    ("bills", "/#bills", 1600, 1500),
    ("plan", "/#plan", 1600, 2200),
    ("after", "/?rehearse=2#overview", 1600, 2100),
    ("evidence", "/?evidence=1#bills", 1600, 1100),
]


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def prepare_copy() -> None:
    if WORK.exists():
        shutil.rmtree(WORK)
    shutil.copytree(DOCS, WORK)
    app = WORK / "app.js"
    app.write_text(app.read_text(encoding="utf-8") + HOOK, encoding="utf-8")


def main() -> None:
    prepare_copy()
    port = free_port()
    handler = lambda *args, **kwargs: http.server.SimpleHTTPRequestHandler(  # noqa: E731
        *args, directory=str(WORK), **kwargs
    )

    class Quiet(socketserver.TCPServer):
        allow_reuse_address = True

    httpd = Quiet(("127.0.0.1", port), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    print(f"serving {WORK} on {port}")

    import os

    env = os.environ.copy()
    env["LD_LIBRARY_PATH"] = LD_PATH
    for name, path, width, height in SHOTS:
        target = OUT / f"{name}.png"
        cmd = [
            CHROME,
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--hide-scrollbars",
            "--force-device-scale-factor=2",
            f"--window-size={width},{height}",
            "--virtual-time-budget=25000",
            f"--screenshot={target}",
            f"http://127.0.0.1:{port}{path}",
        ]
        subprocess.run(cmd, env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print(f"  {name}: {target} {target.stat().st_size // 1024} KB")

    httpd.shutdown()


if __name__ == "__main__":
    main()
