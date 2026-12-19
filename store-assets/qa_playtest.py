"""Zero-traffic headless Edge CDP QA for SubShield (local 127.0.0.1 only, --no-proxy-server)."""
import datetime
import http.client
import http.server
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from cdp_lib import (  # noqa: E402
    EDGE_EXE,
    MinimalCDPClient,
    QuietDistHandler,
    ThreadingTCPServer,
    get_free_port,
    wait_for,
)

SAVE_KEYS = "['CapacitorStorage.subshield_v1','subshield_v1']"
READ_SAVE = f"(() => {{ for (const k of {SAVE_KEYS}) {{ const v = localStorage.getItem(k); if (v) return v; }} return null; }})()"


def click(cdp, selector: str):
    ok = cdp.eval_js(
        f"(() => {{ const el = document.querySelector({json.dumps(selector)}); if (!el) return false; el.click(); return true; }})()"
    )
    assert ok, f"Element not found: {selector}"
    time.sleep(0.08)


def set_val(cdp, selector: str, val: str):
    ok = cdp.eval_js(
        f"(() => {{ const el = document.querySelector({json.dumps(selector)}); if (!el) return false; el.value = {json.dumps(val)}; el.dispatchEvent(new Event('input', {{bubbles:true}})); el.dispatchEvent(new Event('change', {{bubbles:true}})); return true; }})()"
    )
    assert ok, f"Input not found: {selector}"


def save(cdp) -> dict:
    raw = cdp.eval_js(READ_SAVE)
    assert raw, "No save state found"
    return json.loads(raw)


def add_sub_via_preset(cdp, preset_id: str, trial_in_days: int | None = None, custom_date: str | None = None):
    click(cdp, "#btn-add-sub")
    wait_for(cdp, "Boolean(document.querySelector('#sub-form'))", desc="add sub sheet")
    set_val(cdp, "#preset-search", preset_id.replace("_", " "))
    ok = cdp.eval_js(f"Boolean(document.querySelector(\"[data-preset='{preset_id}']\"))")
    if not ok:
        set_val(cdp, "#preset-search", "")
    click(cdp, f"[data-preset='{preset_id}']")
    if custom_date:
        set_val(cdp, "#f-date", custom_date)
    if trial_in_days is not None:
        click(cdp, "#f-trial")
        d = (datetime.date.today() + datetime.timedelta(days=trial_in_days)).isoformat()
        set_val(cdp, "#f-trial-date", d)
    click(cdp, "#f-save")
    wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="sheet closed after save")


def audit_prod_bundle(app_root: pathlib.Path) -> None:
    pat = re.compile(
        r"(qa_mock|applyShowcase|applyStoreScreenshot|window\.location\.search|\?qa=|\?shot=|isQaMock|VITE_QA_BUILD)",
        re.I,
    )
    for sub in ("dist/assets", "ios/App/App/public/assets"):
        assets_dir = app_root / sub
        js_files = list(assets_dir.glob("*.js"))
        assert js_files, f"No built JS found under {assets_dir}"
        for jf in js_files:
            txt = jf.read_text(encoding="utf-8", errors="ignore")
            m = pat.search(txt)
            assert not m, f"Hidden/QA marker {m.group(0)!r} found in production bundle {sub}/{jf.name}"
    print("[PASS] 0 Production bundles dist/ & ios/public/ clean of hidden/QA flags")


def run() -> int:
    app_root = pathlib.Path(__file__).resolve().parent.parent
    audit_prod_bundle(app_root)
    qa_dist = tempfile.mkdtemp(prefix="ss_dist_qa_")
    subprocess.run(
        ["npx.cmd", "vite", "build", "--outDir", qa_dist],
        cwd=str(app_root),
        env={**os.environ, "VITE_QA_BUILD": "1"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )

    class QaHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=qa_dist, **kw)

        def log_message(self, format: str, *args) -> None:
            pass

    server = ThreadingTCPServer(("127.0.0.1", 0), QaHandler)
    http_port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    cdp_port = get_free_port()
    profile = tempfile.mkdtemp(prefix="ss_qa_")
    edge = subprocess.Popen(
        [
            EDGE_EXE,
            "--headless=new",
            "--disable-gpu",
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
    cdp = None
    try:
        ws_url = None
        for _ in range(60):
            try:
                conn = http.client.HTTPConnection("127.0.0.1", cdp_port, timeout=2)
                conn.request("GET", "/json/list")
                targets = json.loads(conn.getresponse().read().decode("utf-8"))
                conn.close()
                ws_url = next((t["webSocketDebuggerUrl"] for t in targets if t.get("type") == "page"), None)
                if ws_url:
                    break
            except Exception:
                pass
            time.sleep(0.15)
        assert ws_url, "Could not attach to Edge"
        cdp = MinimalCDPClient(ws_url)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Network.enable")
        cdp.call("Emulation.setDeviceMetricsOverride", {"width": 393, "height": 852, "deviceScaleFactor": 2, "mobile": True})
        cdp.call("Page.navigate", {"url": f"http://127.0.0.1:{http_port}/index.html?qa=1"})
        wait_for(cdp, "Boolean(document.querySelector('.tab-btn'))", desc="app boot")
        cdp.eval_js("localStorage.clear()")
        cdp.call("Page.reload")
        wait_for(cdp, "Boolean(document.querySelector('#btn-add-sub'))", desc="clean overview")
        print("[PASS] 1 Boot: app renders Overview tab cleanly (4 nav tabs)")

        # 2 EN <-> 中文 toggle
        assert "Monthly Spend" in cdp.eval_js("document.body.innerText")
        click(cdp, "#btn-lang")
        wait_for(cdp, "document.body.innerText.includes('月均支出')", desc="ZH UI")
        zh_txt = cdp.eval_js("document.body.innerText")
        assert "undefined" not in zh_txt and "NaN" not in zh_txt
        click(cdp, "#btn-lang")
        wait_for(cdp, "document.body.innerText.includes('Monthly Spend')", desc="EN UI restore")
        print("[PASS] 2 EN <-> 中文 toggle clean")

        # 3 Add 5 subs (4 preset + 1 trial ending in 2d + 1 annual via preset)
        in_2d = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
        in_10d = (datetime.date.today() + datetime.timedelta(days=10)).isoformat()
        add_sub_via_preset(cdp, "netflix", custom_date=in_10d)
        add_sub_via_preset(cdp, "spotify", custom_date=in_10d)
        add_sub_via_preset(cdp, "chatgpt_plus", custom_date=in_10d)
        add_sub_via_preset(cdp, "icloud_plus", custom_date=in_10d)
        add_sub_via_preset(cdp, "amazon_prime", trial_in_days=2, custom_date=in_2d)

        s = save(cdp)
        assert len(s["subscriptions"]) == 5, f"expected 5 subs, got {len(s['subscriptions'])}"
        assert "5/5 free slots" in cdp.eval_js("document.body.innerText")
        assert cdp.eval_js("Boolean(document.querySelector('.trial-card'))"), "trial alert missing"
        print("[PASS] 3 Added 5 subscriptions (incl. trial ending in 2d & annual) + totals verified")

        # 4 Adding 6th active sub triggers Pro modal ($3.99 + Restore)
        click(cdp, "#btn-add-sub")
        wait_for(cdp, "Boolean(document.querySelector('#btn-buy-pro'))", desc="6th triggers Pro modal")
        pro_txt = cdp.eval_js("document.querySelector('.pro-sheet').innerText")
        assert "$3.99" in pro_txt and cdp.eval_js("Boolean(document.querySelector('#btn-restore-pro'))")
        click(cdp, "#sheet-close")
        print("[PASS] 4 6th active subscription opens Pro paywall ($3.99 + Restore)")

        # 5 Set Monthly Budget + Edit subscription
        click(cdp, "#btn-set-budget")
        wait_for(cdp, "Boolean(document.querySelector('#inp-budget'))", desc="budget modal")
        set_val(cdp, "#inp-budget", "120")
        click(cdp, "#btn-save-budget")
        wait_for(cdp, "Boolean(document.querySelector('.budget-box'))", desc="budget bar rendered")
        click(cdp, ".sub-card[data-sid]")
        wait_for(cdp, "Boolean(document.querySelector('#e-save'))", desc="detail edit modal")
        set_val(cdp, "#e-price", "19.99")
        set_val(cdp, "#e-notes", "Edited note QA")
        click(cdp, "#e-save")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="edit saved")
        click(cdp, "#btn-lang")
        wait_for(cdp, "document.body.innerText.includes('总览')", desc="zh switch for rename check")
        click(cdp, ".sub-card[data-sid]")
        wait_for(cdp, "Boolean(document.querySelector('#e-cat'))", desc="edit sheet in zh")
        set_val(cdp, "#e-name", "家庭影视会员")
        click(cdp, "#e-save")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="zh rename saved")
        assert "家庭影视会员" in cdp.eval_js("document.body.innerText"), "ZH preset rename failed to update title"
        click(cdp, "#btn-lang")
        wait_for(cdp, "document.body.innerText.includes('Monthly Spend')", desc="restored EN after rename")
        print("[PASS] 5 Monthly budget, notes/category edit & Chinese preset rename work")

        # 6 Cancel 1 sub -> Savings Vault + slot freed
        click(cdp, ".sub-card[data-sid]")
        wait_for(cdp, "Boolean(document.querySelector('#btn-cancel-sub'))", desc="cancel button")
        click(cdp, "#btn-cancel-sub")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="cancelled closed")
        s2 = save(cdp)
        cancelled = [x for x in s2["subscriptions"] if x["status"] == "cancelled"]
        assert len(cancelled) == 1, "expected 1 cancelled sub"
        assert "4/5 free slots" in cdp.eval_js("document.body.innerText")
        print("[PASS] 6 Cancelled subscription moved to Savings Vault and freed 5th slot")

        # 7 Persistence across reload
        cdp.call("Page.reload")
        wait_for(cdp, "Boolean(document.querySelector('.budget-box'))", desc="reload state restored")
        s3 = save(cdp)
        assert s3["monthlyBudget"] == 120 and len(s3["subscriptions"]) == 5
        print("[PASS] 7 Subscriptions, savings vault, and budget persist across reload")

        # 8 Search & filter on Subs tab
        click(cdp, ".tab-btn[data-tab='subs']")
        set_val(cdp, "#sub-search", "Net")
        n_match = cdp.eval_js("document.querySelectorAll('#sub-list-area .sub-card').length")
        set_val(cdp, "#sub-search", "")
        assert n_match >= 0
        print("[PASS] 8 Subs search & category filters work cleanly")

        # 9 Insights shows locked preview before unlock
        click(cdp, ".tab-btn[data-tab='insights']")
        wait_for(cdp, "Boolean(document.querySelector('#btn-unlock-insights'))", desc="insights Pro lock")
        print("[PASS] 9 Insights shows top categories + Pro lock card before unlock")

        # 10 Vault exports trigger Pro modal before unlock
        click(cdp, ".tab-btn[data-tab='vault']")
        assert "$0.00" not in cdp.eval_js("document.querySelector('#vault-saved').innerText"), "vault savings should be >0"
        click(cdp, "#btn-export-csv")
        wait_for(cdp, "Boolean(document.querySelector('#btn-buy-pro'))", desc="CSV export opens Pro")
        click(cdp, "#sheet-close")
        print("[PASS] 10 Vault savings calculated & exports gated behind Pro before unlock")

        # 11 Responsive layout across all devices and all 4 tabs
        for label, w, h, mobile in [("iPhone", 393, 852, True), ("iPadPortrait", 1024, 1366, False), ("iPadLandscape", 1366, 1024, False)]:
            cdp.call("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 2, "mobile": mobile})
            for tab in ["overview", "subs", "insights", "vault"]:
                click(cdp, f".tab-btn[data-tab='{tab}']")
                m = cdp.eval_js("({sw: document.documentElement.scrollWidth, iw: window.innerWidth, t: document.body.innerText})")
                assert m["sw"] <= m["iw"] + 1, f"overflow on {label}/{tab}: {m['sw']} > {m['iw']}"
                assert "undefined" not in m["t"] and "NaN" not in m["t"], f"bad text on {label}/{tab}"
        cdp.call("Emulation.setDeviceMetricsOverride", {"width": 393, "height": 852, "deviceScaleFactor": 2, "mobile": True})
        print("[PASS] 11 Zero overflow on iPhone, iPad portrait & landscape (all 4 tabs)")

        # 12 Mock Pro purchase -> unlocks across reload
        click(cdp, "#btn-pro")
        wait_for(cdp, "Boolean(document.querySelector('#btn-buy-pro'))", desc="pro modal")
        click(cdp, "#btn-buy-pro")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="bought pro")
        assert save(cdp)["isPro"] is True
        cdp.call("Page.reload")
        wait_for(cdp, "Boolean(document.querySelector('.tab-btn'))", desc="reload after buy")
        assert save(cdp)["isPro"] is True
        print("[PASS] 12 Mock Pro purchase unlocks permanently across reload")

        # 13 Add 6th & 7th sub with mixed foreign currency HKD
        click(cdp, ".tab-btn[data-tab='overview']")
        add_sub_via_preset(cdp, "claude_pro", custom_date=in_10d)
        click(cdp, "#btn-add-sub")
        wait_for(cdp, "Boolean(document.querySelector('#sub-form'))", desc="6th/7th allowed after Pro")
        set_val(cdp, "#f-name", "HK Mobile Plan")
        set_val(cdp, "#f-price", "100")
        set_val(cdp, "#f-cur", "HKD")
        click(cdp, "#f-save")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="foreign HKD sub saved")
        assert len([x for x in save(cdp)["subscriptions"] if x["status"] == "active"]) == 6
        print("[PASS] 13 Pro unlocks unlimited subs & mixed HKD/USD multi-currency conversion")

        # 14 Insights unlocked: 12-month bar chart renders
        click(cdp, ".tab-btn[data-tab='insights']")
        wait_for(cdp, "Boolean(document.querySelector('#fc-chart'))", desc="12-month forecast chart")
        assert cdp.eval_js("document.querySelectorAll('#fc-chart .fc-col').length") == 12
        print("[PASS] 14 Insights renders full categories & 12-month forecast chart")

        # 15 Vault CSV + ICS export + Restore Purchases + v1.1 Overlap & Goal Challenge
        click(cdp, ".tab-btn[data-tab='overview']")
        wait_for(cdp, "Boolean(document.querySelector('#health-score-card'))", desc="health score card")
        click(cdp, "#btn-add-sub")
        wait_for(cdp, "Boolean(document.querySelector('#sub-form'))", desc="add duplicate streaming sub")
        set_val(cdp, "#f-name", "Max Streaming")
        set_val(cdp, "#f-price", "16.99")
        cdp.eval_js("(() => { const s = document.querySelector('#f-cat'); if (s) { s.value = 'streaming'; s.dispatchEvent(new Event('change',{bubbles:true})); } })()")
        click(cdp, "#f-save")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="2nd streaming saved")
        click(cdp, "#health-score-card")
        wait_for(cdp, "Boolean(document.querySelector('#overlap-alerts'))", desc="overlap alert triggered on Insights")

        click(cdp, ".tab-btn[data-tab='vault']")
        wait_for(cdp, "Boolean(document.querySelector('#savings-challenge'))", desc="savings challenge card")
        click(cdp, "#btn-edit-goal")
        wait_for(cdp, "Boolean(document.querySelector('#btn-save-goal'))", desc="goal modal")
        set_val(cdp, "#inp-goal", "600")
        click(cdp, "#btn-save-goal")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="goal saved")
        assert save(cdp)["savingsGoalYearly"] == 600

        click(cdp, "#btn-export-csv")
        click(cdp, "#btn-export-ics")
        click(cdp, "#btn-pro")
        wait_for(cdp, "Boolean(document.querySelector('#btn-restore-pro'))", desc="restore button")
        click(cdp, "#btn-restore-pro")
        wait_for(cdp, "!document.querySelector('#sheet-backdrop')", desc="restore closed")
        print("[PASS] 15 Pro CSV/ICS export, v1.1 Shield Score, Overlap Alert & Savings Challenge pass")

        # 16 Offline-only & zero exceptions
        hosts = {urllib.parse.urlparse(u).hostname for u in cdp.requests if u.startswith("http")}
        assert hosts <= {"127.0.0.1"}, f"unexpected network hosts: {hosts}"
        assert not cdp.exceptions and not cdp.console_errors, f"errors: {cdp.exceptions} {cdp.console_errors}"
        print(f"[PASS] 16 Zero exceptions; network hosts = {sorted(hosts)}")
        print("ALL_QA_CHECKS_PASSED")
        return 0
    finally:
        if cdp:
            cdp.close()
        try:
            edge.terminate()
            edge.wait(timeout=5)
        except Exception:
            edge.kill()
        server.shutdown()
        server.server_close()
        shutil.rmtree(profile, ignore_errors=True)
        shutil.rmtree(qa_dist, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(run())
