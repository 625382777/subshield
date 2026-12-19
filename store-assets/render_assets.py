"""Render App Store assets for SubShield (headless Edge, --no-proxy-server, zero VPN traffic).

Outputs (all 24-bit RGB, no alpha):
- store-assets/app-store/icon-1024.png + Xcode AppIcon
- Xcode Splash 2732x2732 (x3)
- 5 iPhone screenshots 1206x2622 -> store-assets/app-store/1_拖进_带灵动岛的iPhone(中等显示屏)/
- 5 iPad screenshots 2048x2732   -> store-assets/app-store/2_拖进_iPad_13英寸显示屏/
- store-assets/app-store/iap-pro-review.png (1179x2556 RGB)
"""
import base64
import http.client
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from cdp_lib import EDGE_EXE, MinimalCDPClient, QuietDistHandler, ThreadingTCPServer, get_free_port, wait_for  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "store-assets" / "src"
RAW = ROOT / "store-assets" / "raw"
OUT = ROOT / "store-assets" / "app-store"
PHONE_DIR = OUT / "1_拖进_带灵动岛的iPhone(中等显示屏)"
IPAD_DIR = OUT / "2_拖进_iPad_13英寸显示屏"
XC = ROOT / "ios" / "App" / "App" / "Assets.xcassets"
for d in (RAW, OUT, PHONE_DIR, IPAD_DIR):
    d.mkdir(parents=True, exist_ok=True)

FONT_BOLD = r"C:\Windows\Fonts\segoeuib.ttf"
FONT_REG = r"C:\Windows\Fonts\segoeui.ttf"
INK = (15, 23, 42)
INK_SOFT = (71, 85, 105)

SHOTS = [
    ("overview", "Spot silent auto-renewals", "100% offline · zero bank logins"),
    ("subs", "120+ presets ready in 2 taps", "Streaming, AI tools, cloud & bills"),
    ("insights", "Catch annual bill spikes early", "12-month cash-flow forecast"),
    ("add", "Renewal countdown reminders", "Get alerted before auto-billing"),
    ("vault", "Track every dollar you save", "Cancellation vault + CSV & .ics"),
]


def launch_edge(cdp_port: int, profile: str):
    return subprocess.Popen(
        [
            EDGE_EXE,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--no-default-browser-check",
            "--no-proxy-server",
            "--lang=en-US",
            f"--remote-debugging-port={cdp_port}",
            "--remote-allow-origins=*",
            f"--user-data-dir={profile}",
            "about:blank",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def attach(cdp_port: int) -> MinimalCDPClient:
    for _ in range(60):
        try:
            conn = http.client.HTTPConnection("127.0.0.1", cdp_port, timeout=2)
            conn.request("GET", "/json/list")
            targets = json.loads(conn.getresponse().read().decode("utf-8"))
            conn.close()
            ws = next((t["webSocketDebuggerUrl"] for t in targets if t.get("type") == "page"), None)
            if ws:
                return MinimalCDPClient(ws)
        except Exception:
            pass
        time.sleep(0.15)
    raise RuntimeError("Cannot attach to Edge")


def capture(cdp: MinimalCDPClient, url: str, w: int, h: int, dsf: float, mobile: bool, out: pathlib.Path):
    cdp.call("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": dsf, "mobile": mobile})
    cdp.call("Page.navigate", {"url": url})
    time.sleep(1.3)
    data = cdp.call("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})["data"]
    out.write_bytes(base64.b64decode(data))


def rounded(img: Image.Image, radius: int) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.size[0] - 1, img.size[1] - 1], radius=radius, fill=255)
    out = Image.new("RGBA", img.size)
    out.paste(img.convert("RGB"), (0, 0), mask)
    return out


def gradient(size, top=(239, 246, 255), bottom=(219, 234, 254)) -> Image.Image:
    w, h = size
    base = Image.new("RGB", size, top)
    px = ImageDraw.Draw(base)
    for y in range(h):
        t = y / max(1, h - 1)
        c = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        px.line([(0, y), (w, y)], fill=c)
    return base


def fit_font(text: str, path: str, max_w: int, start: int) -> ImageFont.FreeTypeFont:
    size = start
    while size > 30:
        f = ImageFont.truetype(path, size)
        if f.getlength(text) <= max_w:
            return f
        size -= 4
    return ImageFont.truetype(path, size)


def compose(raw_path: pathlib.Path, size, title: str, sub: str, out: pathlib.Path):
    W, H = size
    canvas = gradient(size)
    draw = ImageDraw.Draw(canvas)
    margin = int(W * 0.07)
    title_font = fit_font(title, FONT_BOLD, W - 2 * margin, int(W * 0.085))
    sub_font = fit_font(sub, FONT_REG, W - 2 * margin, int(W * 0.042))
    y = int(H * 0.055)
    tw = title_font.getlength(title)
    draw.text(((W - tw) / 2, y), title, font=title_font, fill=INK)
    y += int(title_font.size * 1.25)
    sw = sub_font.getlength(sub)
    draw.text(((W - sw) / 2, y), sub, font=sub_font, fill=INK_SOFT)
    top = y + int(sub_font.size * 1.9)

    shot = Image.open(raw_path).convert("RGB")
    avail_h = H - top - int(H * 0.03)
    scale = min((W - 2 * margin) / shot.width, avail_h / shot.height)
    sw_, sh_ = int(shot.width * scale), int(shot.height * scale)
    shot = shot.resize((sw_, sh_), Image.LANCZOS)
    radius = int(sw_ * 0.06)
    x = (W - sw_) // 2

    shadow = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([x, top + 18, x + sw_, top + 18 + sh_], radius=radius, fill=(15, 23, 42, 65))
    shadow = shadow.filter(ImageFilter.GaussianBlur(28))
    canvas = Image.alpha_composite(canvas.convert("RGBA"), shadow)
    canvas.alpha_composite(rounded(shot, radius), (x, top))
    frame = ImageDraw.Draw(canvas)
    frame.rounded_rectangle([x, top, x + sw_ - 1, top + sh_ - 1], radius=radius, outline=(15, 23, 42, 255), width=max(4, W // 260))
    canvas.convert("RGB").save(out, format="PNG", optimize=True)


def main():
    srv = ThreadingTCPServer(("127.0.0.1", 0), QuietDistHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    cdp_port = get_free_port()
    profile = tempfile.mkdtemp(prefix="ss_assets_")
    edge = launch_edge(cdp_port, profile)
    try:
        cdp = attach(cdp_port)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")

        # Icon -> RGB 1024x1024
        icon_raw = RAW / "icon_raw.png"
        capture(cdp, (SRC / "icon.svg").as_uri(), 1024, 1024, 1, False, icon_raw)
        icon = Image.open(icon_raw).convert("RGB").resize((1024, 1024), Image.LANCZOS)
        icon.save(OUT / "icon-1024.png", format="PNG")
        icon.save(XC / "AppIcon.appiconset" / "AppIcon-512@2x.png", format="PNG")

        # Splash -> 2732x2732 RGB
        splash = Image.new("RGB", (2732, 2732), (245, 247, 251))
        logo = rounded(icon.resize((620, 620), Image.LANCZOS), 140)
        splash.paste(logo, ((2732 - 620) // 2, (2732 - 620) // 2), logo)
        for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
            splash.save(XC / "Splash.imageset" / name, format="PNG")

        for idx, (shot, title, sub) in enumerate(SHOTS, 1):
            url = f"http://127.0.0.1:{port}/index.html?shot={shot}&lang=en"
            raw_p = RAW / f"phone_{shot}.png"
            capture(cdp, url, 402, 874, 3, True, raw_p)
            compose(raw_p, (1206, 2622), title, sub, PHONE_DIR / f"iphone-{idx}-{shot}.png")
            raw_t = RAW / f"ipad_{shot}.png"
            capture(cdp, url, 1024, 1366, 2, False, raw_t)
            compose(raw_t, (2048, 2732), title, sub, IPAD_DIR / f"ipad-{idx}-{shot}.png")

        # IAP App Review screenshot (1179x2556 RGB)
        raw_iap = RAW / "iap_pro.png"
        capture(cdp, f"http://127.0.0.1:{port}/index.html?shot=pro&lang=en", 393, 852, 3, True, raw_iap)
        wait_for(cdp, "Boolean(document.querySelector('#btn-buy-pro'))", desc="pro modal")
        Image.open(raw_iap).convert("RGB").save(OUT / "iap-pro-review.png", format="PNG", optimize=True)
        cdp.close()
    finally:
        edge.terminate()
        try:
            edge.wait(timeout=5)
        except Exception:
            edge.kill()
        srv.shutdown()
        srv.server_close()
        shutil.rmtree(profile, ignore_errors=True)

    expected = {
        OUT / "icon-1024.png": (1024, 1024),
        OUT / "iap-pro-review.png": (1179, 2556),
        XC / "AppIcon.appiconset" / "AppIcon-512@2x.png": (1024, 1024),
    }
    for n in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
        expected[XC / "Splash.imageset" / n] = (2732, 2732)
    for idx, (shot, _, _) in enumerate(SHOTS, 1):
        expected[PHONE_DIR / f"iphone-{idx}-{shot}.png"] = (1206, 2622)
        expected[IPAD_DIR / f"ipad-{idx}-{shot}.png"] = (2048, 2732)
    for p, dims in expected.items():
        im = Image.open(p)
        assert im.mode == "RGB" and im.size == dims, f"{p}: {im.mode} {im.size} != RGB {dims}"
        print(f"OK {p.relative_to(ROOT)} {im.size} {im.mode}")


if __name__ == "__main__":
    main()
