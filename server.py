# -*- coding: utf-8 -*-
"""
Sibmo / Reymit Pixel Donors Overlay - Python core
Supports both Sibmo and Reymit as upstream donation sources.

Reymit endpoints used:
  - last-donates : regular walkers
  - top-donates  : king ONLY  (first item of data.donates.alltime)
"""
import json
import mimetypes
import os
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse, quote

try:
    import requests  # type: ignore
except Exception:
    requests = None
    import urllib.request
    import urllib.error

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DIST_DIR = os.path.join(BASE_DIR, "dist")
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
API_BASE = "https://sibmo.ir/api/"
ALLOWED_ENDPOINTS = {"user_info", "goal_info", "recent_donations", "top_donations", "top_donators"}

REYMIT_BASE = "https://api.reymit.ir/user"

DEFAULT_CONFIG = {
    "api_key": "",
    "reymit_token": "",
    "platform": "sibmo",
    "host": "127.0.0.1",
    "port": 8765,
    "poll_interval": 5,
    "open_browser": False,
    "settings": {
        "maxNormal": 5,
        "scale": 0,
        "labelScale": 0,
        "fontPx": 0,
        "revealDelay": 10,
        "speed": 1,
        "bottom": 6,
        "margin": 40,
        "poll": 10,
        "frozen": False,
        "grass": True,
        "grassHeight": 14,
        "grassY": 0,
        "grassColor": "#4a9a3a",
        "platform": "sibmo",
    },
}

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("image/svg+xml", ".svg")


def log(*args):
    stamp = time.strftime("%H:%M:%S")
    print(f"[{stamp}]", *args, flush=True)


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8-sig") as f:
                raw = json.load(f)
            for k, v in raw.items():
                if k == "settings" and isinstance(v, dict):
                    cfg["settings"].update(v)
                else:
                    cfg[k] = v
        except Exception as e:
            log("!! config.json could not be read:", e)
    else:
        save_config(cfg)
        log("config.json created - please put your API key inside it.")
    env_key = os.environ.get("SIBMO_API_KEY")
    if env_key:
        cfg["api_key"] = env_key
    env_reymit = os.environ.get("REYMIT_TOKEN")
    if env_reymit:
        cfg["reymit_token"] = env_reymit
    return cfg


def save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, CONFIG_PATH)


CONFIG = load_config()
CONFIG_LOCK = threading.Lock()


class _RateLimited(RuntimeError):
    def __init__(self):
        super().__init__("rate-limited (backoff active)")


class SibmoClient:
    def __init__(self, api_key: str, poll_interval: float):
        self.api_key = api_key.strip()
        self.poll_interval = max(3.0, float(poll_interval))
        self.lock = threading.Lock()
        self.cache = {}
        self.known_keys = set()
        self.first_load = True
        self.test_donations = []
        self.last_error = None
        self.last_error_time = 0
        self.backoff_until = 0
        self.session = requests.Session() if requests else None

    def set_key(self, key: str):
        with self.lock:
            self.api_key = key.strip()
            self.cache.clear()
            self.known_keys.clear()
            self.first_load = True
            self.backoff_until = 0

    def _request(self, endpoint: str):
        url = f"{API_BASE}?endpoint={quote(endpoint)}"
        headers = {
            "X-API-Key": self.api_key,
            "Accept": "application/json",
            "User-Agent": "SibmoPixelOverlay/1.0",
        }
        if self.session is not None:
            r = self.session.get(url, headers=headers, timeout=10)
            status = r.status_code
            text = r.text
        else:
            req = urllib.request.Request(url, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    status = resp.status
                    text = resp.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                status = e.code
                text = e.read().decode("utf-8", "replace")
        if status == 401:
            raise RuntimeError("401 Unauthorized - API key is invalid (کلید API نامعتبر است)")
        if status == 400:
            raise RuntimeError("400 Bad Request - invalid endpoint")
        if status == 429:
            raise RuntimeError("429 Too Many Requests - slowing down")
        if status != 200:
            raise RuntimeError(f"HTTP {status}")
        data = json.loads(text)
        if data.get("status") != "success":
            raise RuntimeError(f"API error: {data}")
        return data

    def get(self, endpoint: str, max_age: float = None):
        if endpoint not in ALLOWED_ENDPOINTS:
            raise ValueError("invalid endpoint")
        if not self.api_key:
            raise RuntimeError("API key is empty")
        max_age = self.poll_interval if max_age is None else max_age
        with self.lock:
            hit = self.cache.get(endpoint)
            if hit and time.time() - hit[0] < max_age:
                return hit[1]
            if time.time() < self.backoff_until:
                if hit:
                    return hit[1]
                raise _RateLimited()
            try:
                data = self._request(endpoint)
                self.cache[endpoint] = (time.time(), data)
                if self.last_error:
                    log("✓ connection to Sibmo restored")
                self.last_error = None
                return data
            except Exception as e:
                msg = str(e)
                now = time.time()
                if msg != self.last_error or now - self.last_error_time > 30:
                    log("!! Sibmo request failed:", msg)
                    self.last_error_time = now
                self.last_error = msg
                if "429" in msg:
                    self.backoff_until = now + 60
                    if hit:
                        return hit[1]
                    raise _RateLimited()
                if hit:
                    return hit[1]
                raise

    @staticmethod
    def donation_key(d):
        return f"{d.get('unixtime')}|{d.get('name')}|{d.get('amount_toman') or d.get('amount')}"

    def recent_donations(self):
        try:
            data = self.get("recent_donations")
            items = list(data.get("data") or [])
        except _RateLimited:
            items = []
        except Exception:
            items = []
            if not self.test_donations and not self.cache.get("recent_donations"):
                raise
        for d in items:
            k = self.donation_key(d)
            if k not in self.known_keys:
                self.known_keys.add(k)
                if not self.first_load:
                    amount = d.get("amount_toman") or d.get("amount") or 0
                    try:
                        amount = f"{int(float(amount)):,} T"
                    except Exception:
                        pass
                    log(f"★ NEW DONATION: {d.get('name')}  {amount}  {d.get('description') or ''}")
        self.first_load = False
        merged = self.test_donations + items
        try:
            merged.sort(key=lambda x: int(float(x.get("unixtime") or 0)), reverse=True)
        except Exception:
            pass
        return merged

    def _num(self, v):
        try:
            return float(str(v).replace(",", "").strip() or 0)
        except Exception:
            return 0.0

    def top_donator(self):
        try:
            data = self.get("top_donators")
        except _RateLimited:
            return None
        except Exception as e:
            log("!! top_donator failed:", e)
            return None
        try:
            arr = data.get("data") or []
            if isinstance(arr, dict):
                arr = [arr]
            if not arr:
                return None
            best = None
            best_amt = -1.0
            for item in arr:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                amt = self._num(item.get("total_amount_toman") or item.get("total_amount") or 0)
                if amt > best_amt:
                    best_amt = amt
                    best = name
            if not best:
                return None
            return {"name": best, "amount": str(int(best_amt))}
        except Exception as e:
            log("!! top_donator parse failed:", e)
            return None

    def refresh(self):
        with self.lock:
            self.cache.clear()
            self.known_keys.clear()
            self.first_load = True
            self.backoff_until = 0
        log("↻ manual refresh requested")

    def clear_tests(self):
        with self.lock:
            if self.test_donations:
                n = len(self.test_donations)
                self.test_donations.clear()
                log(f"✗ cleared {n} test donation(s) on page load")

    def add_test(self, name: str, amount: int):
        now = int(time.time())
        d = {
            "name": name,
            "amount": str(amount),
            "amount_toman": str(amount),
            "amount_usd": None,
            "display_amount": str(amount),
            "currency": "TOMAN",
            "description": "TEST",
            "unixtime": str(now),
            "id": f"test-{now}-{len(self.test_donations)}",
        }
        self.test_donations.insert(0, d)
        self.test_donations = self.test_donations[:20]
        log(f"☆ TEST DONATION: {name}  {amount:,} T")
        return d


class ReymitClient:
    """
    Reymit source.

    Endpoints:
      GET https://api.reymit.ir/user/{token}/donates/last-donates
      GET https://api.reymit.ir/user/{token}/donates/top-donates   <-- KING ONLY

    Response shape for top-donates:
      { ok: true, data: { donates: { alltime: [ {name, amount, currency_name, ...}, ... ] } } }
      → we keep ONLY the first entry of `alltime`.
    """

    def __init__(self, token: str, poll_interval: float):
        self.token = token.strip()
        self.poll_interval = max(3.0, float(poll_interval))
        self.lock = threading.Lock()

        # recent-donations cache
        self.cache = None
        self.cache_at = 0
        self.known_keys = set()
        self.first_load = True

        # top-donator cache
        self.cache_top = None
        self.cache_top_at = 0

        self.last_error = None
        self.backoff_until = 0
        self.session = requests.Session() if requests else None

    def set_token(self, token: str):
        with self.lock:
            self.token = token.strip()
            self.cache = None
            self.cache_at = 0
            self.cache_top = None
            self.cache_top_at = 0
            self.known_keys.clear()
            self.first_load = True
            self.backoff_until = 0

    def _http_get(self, url: str) -> dict:
        headers = {
            "Accept": "application/json",
            "User-Agent": "SibmoReymitOverlay/2.3",
        }
        if self.session is not None:
            r = self.session.get(url, headers=headers, timeout=10)
            status = r.status_code
            text = r.text
        else:
            req = urllib.request.Request(url, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    status = resp.status
                    text = resp.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                status = e.code
                text = e.read().decode("utf-8", "replace")
        if status in (401, 403):
            raise RuntimeError("401/403 - Reymit token is invalid")
        if status == 404:
            raise RuntimeError("404 - Reymit user/endpoint not found")
        if status == 429:
            raise RuntimeError("429 Too Many Requests - slowing down")
        if status != 200:
            raise RuntimeError(f"HTTP {status}")
        data = json.loads(text)
        if not isinstance(data, dict) or not data.get("ok"):
            raise RuntimeError(f"Reymit API error: {data}")
        return data

    def _request_last(self):
        if not self.token:
            raise RuntimeError("Reymit token is empty")
        url = f"{REYMIT_BASE}/{quote(self.token)}/donates/last-donates"
        return self._http_get(url)

    def _request_top(self):
        """Hits the dedicated top-donates endpoint (KING ONLY)."""
        if not self.token:
            raise RuntimeError("Reymit token is empty")
        # NOTE: endpoint is `top-donates` (not `top-donators`).
        url = f"{REYMIT_BASE}/{quote(self.token)}/donates/top-donates"
        return self._http_get(url)

    def _normalise_last(self, payload):
        data = payload.get("data") if isinstance(payload, dict) else None
        donates = data.get("donates") if isinstance(data, dict) else None
        if not isinstance(donates, list):
            return []
        out = []
        for d in donates:
            if not isinstance(d, dict):
                continue
            raw_name = str(d.get("name") or "").strip()
            censored = str(d.get("censored_name") or "").strip()
            name = censored or raw_name or "ناشناس"
            try:
                amount = float(d.get("toman_amount") or d.get("amount") or 0)
            except Exception:
                amount = 0.0
            try:
                ts = float(d.get("time") or 0)
            except Exception:
                ts = 0.0
            unixtime = int(ts) if ts > 0 else int(time.time())
            description = str(d.get("description") or "").strip()
            censored_desc = str(d.get("censored_description") or "").strip()
            currency_name = str(d.get("currency_name") or "").strip() or str(d.get("currency") or "")
            item = {
                "id": str(d.get("id") or d.get("authority") or f"{unixtime}-{name}-{int(amount)}"),
                "name": name,
                "amount": str(int(amount)),
                "amount_toman": str(int(amount)),
                "amount_usd": None,
                "display_amount": str(int(amount)),
                "currency": currency_name or "TOMAN",
                "currency_name": currency_name,
                "description": censored_desc or description,
                "unixtime": str(unixtime),
                "platform": "reymit",
            }
            out.append(item)
        out.sort(key=lambda x: int(x.get("unixtime") or 0), reverse=True)
        return out

    def _normalise_top(self, payload):
        """
        Extract the FIRST item of `data.donates.alltime` (per spec).
        Returns {name, amount, currency_name} or None.

        Rejects entries with amount <= 0 so top_donator() can fall back
        to aggregation if the top endpoint is malformed/empty.
        """
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, dict):
            return None
        donates = data.get("donates")
        if not isinstance(donates, dict):
            return None
        alltime = donates.get("alltime")
        if not isinstance(alltime, list) or not alltime:
            return None
        top = alltime[0]
        if not isinstance(top, dict):
            return None

        raw_name = str(top.get("name") or "").strip()
        censored = str(top.get("censored_name") or "").strip()
        name = censored or raw_name or "ناشناس"

        # amount -> per spec use `amount`; toman_amount is a safe fallback.
        raw_amount = top.get("amount")
        if raw_amount is None:
            raw_amount = top.get("toman_amount")
        try:
            amount = float(str(raw_amount).replace(",", "").strip() or 0)
        except Exception:
            amount = 0.0
        if amount <= 0:
            return None

        currency_name = str(top.get("currency_name") or "").strip() or str(top.get("currency") or "")
        return {
            "name": name,
            "amount": str(int(amount)),
            "currency_name": currency_name,
        }

    def recent_donations(self):
        if not self.token:
            raise RuntimeError("Reymit token is empty")
        with self.lock:
            hit = self.cache
            fresh = hit is not None and (time.time() - self.cache_at) < self.poll_interval
            if fresh:
                items = list(hit)
            else:
                if time.time() < self.backoff_until and hit is not None:
                    items = list(hit)
                else:
                    try:
                        payload = self._request_last()
                        items = self._normalise_last(payload)
                        self.cache = items
                        self.cache_at = time.time()
                        if self.last_error:
                            log("✓ connection to Reymit restored")
                        self.last_error = None
                    except Exception as e:
                        msg = str(e)
                        if msg != self.last_error:
                            log("!! Reymit last-donates failed:", msg)
                        self.last_error = msg
                        if "429" in msg:
                            self.backoff_until = time.time() + 60
                        if hit is not None:
                            items = list(hit)
                        else:
                            raise
        for d in items:
            k = d.get("id") or f"{d.get('unixtime')}|{d.get('name')}|{d.get('amount')}"
            if k not in self.known_keys:
                self.known_keys.add(k)
                if not self.first_load:
                    try:
                        amt = f"{int(float(d.get('amount') or 0)):,} T"
                    except Exception:
                        amt = d.get("amount")
                    log(f"★ NEW REYMIT DONATION: {d.get('name')}  {amt}  {d.get('description') or ''}")
        self.first_load = False
        return items

    def top_donator(self):
        """
        PRIMARY:  /donates/top-donates  → data.donates.alltime[0]
        FALLBACK: aggregate from last-donates only if primary fails/empty.

        This method is ONLY consumed by the king pipeline. Regular walkers
        use recent_donations() and are never affected by this.
        """
        if not self.token:
            return None
        with self.lock:
            if self.cache_top is not None and (time.time() - self.cache_top_at) < self.poll_interval:
                return dict(self.cache_top)
            if time.time() < self.backoff_until and self.cache_top is not None:
                return dict(self.cache_top)
            try:
                payload = self._request_top()
                top = self._normalise_top(payload)
                if top:
                    self.cache_top = top
                    self.cache_top_at = time.time()
                    self.last_error = None
                    return dict(top)
                else:
                    if self.last_error != "top-empty":
                        log("!! Reymit top-donates returned no usable entry; falling back to aggregation")
                        self.last_error = "top-empty"
            except Exception as e:
                msg = str(e)
                if msg != self.last_error:
                    log("!! Reymit top-donates failed:", msg)
                self.last_error = msg
                if "429" in msg:
                    self.backoff_until = time.time() + 60

        # Fallback: aggregate last-donates (best effort, cached already).
        try:
            items = self.recent_donations()
        except Exception:
            items = []
        if not items:
            if self.cache_top is not None:
                return dict(self.cache_top)
            return None
        totals = {}
        for d in items:
            try:
                amt = float(d.get("amount") or 0)
            except Exception:
                amt = 0.0
            totals[d["name"]] = totals.get(d["name"], 0.0) + amt
        if not totals:
            return None
        best_name = max(totals, key=lambda n: totals[n])
        top = {"name": best_name, "amount": str(int(totals[best_name])), "currency_name": ""}
        with self.lock:
            self.cache_top = top
            self.cache_top_at = time.time()
        return dict(top)

    def clear_tests(self):
        pass

    def refresh(self):
        with self.lock:
            self.cache = None
            self.cache_at = 0
            self.cache_top = None
            self.cache_top_at = 0
            self.known_keys.clear()
            self.first_load = True
            self.backoff_until = 0
        log("↻ manual refresh requested (reymit)")


CLIENT = SibmoClient(CONFIG.get("api_key", ""), CONFIG.get("poll_interval", 5))
REYMIT = ReymitClient(CONFIG.get("reymit_token", ""), CONFIG.get("poll_interval", 5))


def active_client():
    with CONFIG_LOCK:
        platform = CONFIG.get("platform", "sibmo")
    return REYMIT if platform == "reymit" else CLIENT


def active_platform():
    with CONFIG_LOCK:
        return CONFIG.get("platform", "sibmo")


def active_token_empty():
    p = active_platform()
    if p == "reymit":
        with CONFIG_LOCK:
            return not CONFIG.get("reymit_token", "").strip()
    with CONFIG_LOCK:
        return not CONFIG.get("api_key", "").strip()


TEST_PAGE = """<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<title>Sibmo / Reymit Overlay - Test</title>
<style>
body{font-family:Tahoma,sans-serif;background:#16111d;color:#fff;display:flex;justify-content:center;padding:30px}
.box{background:#000000b3;border:3px solid #FFD400;padding:22px 26px;max-width:620px;width:100%}
h2{color:#FFD400;margin:0 0 14px} h3{color:#FFD400;margin:18px 0 8px;font-size:15px;border-bottom:1px dashed #FFD40055;padding-bottom:4px}
label{display:block;margin:8px 0 3px;font-size:13px;color:#ccc}
input,button,select{font:inherit;width:100%;box-sizing:border-box;padding:8px;margin:0 0 6px;
border:2px solid #FFD400;background:#111;color:#fff}
button{background:#FFD400;color:#000;font-weight:bold;cursor:pointer}
button.sec{background:#333;color:#FFD400}
button.warn{background:#c00;color:#fff}
.row{display:flex;gap:8px}.row>*{flex:1}
#msg{color:#7f7;min-height:1.2em;font-size:13px;margin:6px 0}
.hint{color:#aaa;font-size:12px;line-height:1.6}
.sw{display:flex;align-items:center;gap:8px;margin:6px 0}
.sw input{width:auto;margin:0}
a{color:#FFD400}
</style></head><body><div class="box">
<h2>پنل تست و تنظیمات</h2>
<div id="msg"></div>

<h3>منبع داده (Platform)</h3>
<label>سوئیچ بین سیبمو و ریمیت</label>
<select id="platform">
  <option value="sibmo">Sibmo (سیبمو)</option>
  <option value="reymit">Reymit (ریمیت)</option>
</select>
<button class="sec" onclick="savePlatform()">اعمال پلتفرم و رفرش</button>

<h3>ارسال دونیت تستی (فقط سیبمو)</h3>
<label>اسم دونیتور</label><input id="n" value="تست کننده">
<label>مبلغ (تومان)</label><input id="a" type="number" value="50000">
<button onclick="send()">ارسال دونیت تستی</button>
<button class="warn" onclick="clearTests()">پاک کردن دونیت‌های تستی</button>

<h3>کلید API سیبمو</h3>
<label>API Key</label><input id="key" placeholder="zx_...">
<button class="sec" onclick="saveKey()">ذخیره کلید و رفرش</button>

<h3>توکن ریمیت</h3>
<label>Reymit Token</label><input id="reymit" placeholder="توکن ریمیت">
<button class="sec" onclick="saveReymit()">ذخیره توکن و رفرش</button>

<h3>تنظیمات ظاهری</h3>
<div class="row">
  <div><label>تعداد کاراکتر معمولی</label><input id="maxNormal" type="number" min="1" max="20"></div>
  <div><label>اندازه کاراکترها (scale)</label><input id="scale" type="number" min="0" max="10" placeholder="0=auto"></div>
</div>
<div class="row">
  <div><label>اندازه کادرها (label)</label><input id="labelScale" type="number" min="0" max="10" placeholder="0=auto"></div>
  <div><label>اندازه فونت اسم</label><input id="fontPx" type="number" min="0" max="40" placeholder="0=auto"></div>
</div>
<div class="row">
  <div><label>تأخیر نمایش (ثانیه)</label><input id="revealDelay" type="number" min="0" max="60"></div>
  <div><label>سرعت راه رفتن</label><input id="speed" type="number" min="0.2" max="3" step="0.1"></div>
</div>
<div class="row">
  <div><label>فاصله از پایین (px)</label><input id="bottom" type="number" min="0" max="400"></div>
  <div><label>فاصله از کناره‌ها (px)</label><input id="margin" type="number" min="0" max="400"></div>
</div>
<div class="row">
  <div><label>فاصله poll (ثانیه)</label><input id="poll" type="number" min="3" max="120"></div>
</div>

<h3>زمین چمنی</h3>
<div class="sw"><input id="grass" type="checkbox"><label for="grass" style="margin:0">نمایش زمین</label></div>
<div class="row">
  <div><label>ارتفاع چمن (px)</label><input id="grassHeight" type="number" min="2" max="200"></div>
  <div><label>جابه‌جایی عمودی</label><input id="grassY" type="number" min="-100" max="200"></div>
</div>
<div class="row">
  <div><label>رنگ چمن</label><input id="grassColor" type="text" placeholder="#4a9a3a"></div>
</div>

<button onclick="saveSettings()">ذخیره تنظیمات</button>

<h3>حالت قفل</h3>
<div class="sw"><input id="frozen" type="checkbox"><label for="frozen" style="margin:0">قفل انیمیشن‌ها</label></div>
<button onclick="saveSettings()">اعمال</button>

<h3>عملیات</h3>
<button class="sec" onclick="refreshAll()">رفرش دستی و لود مجدد از API</button>
<button class="sec" onclick="forceKing()">نمایش New King (تعویض انیمیشنی کینگ فعلی)</button>

<p class="hint">اورلی: <a href="/" target="_blank" id="ovl">/</a><br>
تغییرات تنظیمات بعد از ذخیره، در اورلی با رفرش خودکار اعمال می‌شن.</p>
</div>
<script>
let S = {};
async function load(){
  const r = await fetch('/api/settings'); S = await r.json();
  for (const k of ['maxNormal','scale','labelScale','fontPx','revealDelay','speed','bottom','margin','poll','grassHeight','grassY'])
    document.getElementById(k).value = S[k];
  document.getElementById('frozen').checked = !!S.frozen;
  document.getElementById('grass').checked = !!S.grass;
  document.getElementById('grassColor').value = S.grassColor || '#4a9a3a';
  const k = await (await fetch('/api/key')).json();
  document.getElementById('key').value = k.api_key || '';
  const rk = await (await fetch('/api/reymit_key')).json();
  document.getElementById('reymit').value = rk.reymit_token || '';
  const st = await (await fetch('/api/status')).json();
  document.getElementById('platform').value = st.platform || 'sibmo';
  if(st.api_empty) document.getElementById('msg').textContent = '⚠ توکن پلتفرم فعال خالی است';
  else document.getElementById('msg').textContent = '✓ ' + (st.platform || 'sibmo') + ' active';
  document.getElementById('ovl').textContent = location.origin + '/';
}
async function send(){
  const n=encodeURIComponent(document.getElementById('n').value);
  const a=encodeURIComponent(document.getElementById('a').value);
  const r=await fetch('/api/test?name='+n+'&amount='+a);const j=await r.json();
  document.getElementById('msg').textContent=j.status==='success'?'✓ ارسال شد':'✗ خطا';
}
async function clearTests(){
  await fetch('/api/clear_tests');
  document.getElementById('msg').textContent='✓ دونیت‌های تستی پاک شد';
}
async function saveKey(){
  const k = document.getElementById('key').value.trim();
  const r = await fetch('/api/key', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({api_key:k})});
  const j = await r.json();
  document.getElementById('msg').textContent = j.status==='success' ? '✓ کلید ذخیره شد' : '✗ خطا';
}
async function saveReymit(){
  const t = document.getElementById('reymit').value.trim();
  const r = await fetch('/api/reymit_key', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({reymit_token:t})});
  const j = await r.json();
  document.getElementById('msg').textContent = j.status==='success' ? '✓ توکن ذخیره شد' : '✗ خطا';
}
async function savePlatform(){
  const p = document.getElementById('platform').value;
  const r = await fetch('/api/source', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({platform:p})});
  const j = await r.json();
  if (j.status==='success'){
    await fetch('/api/refresh');
    document.getElementById('msg').textContent = '✓ پلتفرم: ' + p;
  } else {
    document.getElementById('msg').textContent = '✗ خطا';
  }
}
async function saveSettings(){
  const body = {};
  for (const k of ['maxNormal','scale','labelScale','fontPx','revealDelay','speed','bottom','margin','poll','grassHeight','grassY'])
    body[k] = parseFloat(document.getElementById(k).value) || 0;
  body.frozen = document.getElementById('frozen').checked;
  body.grass = document.getElementById('grass').checked;
  body.grassColor = document.getElementById('grassColor').value || '#4a9a3a';
  const r = await fetch('/api/settings', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)});
  const j = await r.json();
  document.getElementById('msg').textContent = j.status==='success' ? '✓ تنظیمات ذخیره شد' : '✗ خطا';
}
async function refreshAll(){
  await fetch('/api/refresh');
  document.getElementById('msg').textContent = '✓ رفرش شد';
}
async function forceKing(){
  await fetch('/api/force_king');
  document.getElementById('msg').textContent = '✓ انیمیشن New King اجرا شد';
}
load();
</script></body></html>"""


class Handler(BaseHTTPRequestHandler):
    server_version = "SibmoReymitOverlay/2.3"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0:
                return {}
            body = self.rfile.read(n).decode("utf-8")
            return json.loads(body) if body else {}
        except Exception:
            return {}

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_POST(self):
        url = urlparse(self.path)
        path = url.path
        try:
            if path == "/api/settings":
                data = self._read_json()
                with CONFIG_LOCK:
                    for k in ("maxNormal", "scale", "labelScale", "fontPx", "revealDelay", "speed", "bottom", "margin", "poll", "grassHeight", "grassY"):
                        if k in data:
                            try:
                                CONFIG["settings"][k] = int(data[k]) if k in ("maxNormal", "grassHeight", "grassY") else float(data[k])
                            except Exception:
                                pass
                    if "frozen" in data:
                        CONFIG["settings"]["frozen"] = bool(data["frozen"])
                    if "grass" in data:
                        CONFIG["settings"]["grass"] = bool(data["grass"])
                    if "grassColor" in data:
                        CONFIG["settings"]["grassColor"] = str(data["grassColor"])
                    if "poll" in CONFIG["settings"]:
                        CLIENT.poll_interval = max(3.0, float(CONFIG["settings"]["poll"]))
                        REYMIT.poll_interval = max(3.0, float(CONFIG["settings"]["poll"]))
                    save_config(CONFIG)
                self._json(200, {"status": "success"})
                return
            if path == "/api/key":
                data = self._read_json()
                key = str(data.get("api_key") or "").strip()
                with CONFIG_LOCK:
                    CONFIG["api_key"] = key
                    save_config(CONFIG)
                    CLIENT.set_key(key)
                self._json(200, {"status": "success"})
                return
            if path == "/api/reymit_key":
                data = self._read_json()
                token = str(data.get("reymit_token") or "").strip()
                with CONFIG_LOCK:
                    CONFIG["reymit_token"] = token
                    CONFIG["settings"]["reymit_token"] = token
                    save_config(CONFIG)
                    REYMIT.set_token(token)
                self._json(200, {"status": "success"})
                return
            if path == "/api/source":
                data = self._read_json()
                platform = str(data.get("platform") or "").strip().lower()
                if platform not in ("sibmo", "reymit"):
                    self._json(400, {"status": "error", "message": "platform must be sibmo or reymit"})
                    return
                with CONFIG_LOCK:
                    CONFIG["platform"] = platform
                    CONFIG["settings"]["platform"] = platform
                    save_config(CONFIG)
                CLIENT.refresh()
                REYMIT.refresh()
                log(f"↻ platform switched to: {platform}")
                self._json(200, {"status": "success", "platform": platform})
                return
            if path == "/api/client-log":
                data = self._read_json()
                msg = str(data.get("msg") or "")
                if msg:
                    log(f"[OVERLAY] {msg}")
                self._json(200, {"status": "success"})
                return
            self._json(404, {"status": "error", "message": "not found"})
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        url = urlparse(self.path)
        path = url.path
        q = parse_qs(url.query)
        try:
            if path == "/api/donations":
                try:
                    data = active_client().recent_donations()
                    self._json(200, {"status": "success", "data": data, "platform": active_platform()})
                except Exception as e:
                    self._json(502, {"status": "error", "message": str(e)})
                return
            if path == "/api/top_donator":
                try:
                    d = active_client().top_donator()
                    self._json(200, {"status": "success", "data": d, "platform": active_platform()})
                except Exception as e:
                    self._json(502, {"status": "error", "message": str(e)})
                return
            if path == "/api/settings":
                with CONFIG_LOCK:
                    payload = dict(CONFIG["settings"])
                payload["platform"] = active_platform()
                self._json(200, payload)
                return
            if path == "/api/key":
                with CONFIG_LOCK:
                    k = CONFIG.get("api_key", "")
                self._json(200, {"api_key": k})
                return
            if path == "/api/reymit_key":
                with CONFIG_LOCK:
                    t = CONFIG.get("reymit_token", "")
                self._json(200, {"reymit_token": t})
                return
            if path == "/api/source":
                self._json(200, {"platform": active_platform()})
                return
            if path == "/api/refresh":
                active_client().refresh()
                self._json(200, {"status": "success"})
                return
            if path == "/api/clear_tests":
                CLIENT.clear_tests()
                self._json(200, {"status": "success"})
                return
            if path == "/api/force_king":
                with CONFIG_LOCK:
                    CONFIG["settings"]["forceKingToken"] = int(time.time() * 1000)
                    save_config(CONFIG)
                self._json(200, {"status": "success"})
                return
            if path == "/api/test":
                name = (q.get("name") or ["تست"])[0][:40] or "تست"
                try:
                    amount = int(float((q.get("amount") or ["50000"])[0]))
                except ValueError:
                    amount = 50000
                d = CLIENT.add_test(name, amount)
                self._json(200, {"status": "success", "data": d})
                return
            if path == "/api/raw":
                endpoint = (q.get("endpoint") or [""])[0]
                if endpoint not in ALLOWED_ENDPOINTS:
                    self._json(400, {"status": "error", "message": "invalid endpoint"})
                    return
                try:
                    self._json(200, CLIENT.get(endpoint))
                except Exception as e:
                    self._json(502, {"status": "error", "message": str(e)})
                return
            if path == "/api/status":
                empty = active_token_empty()
                last_err = REYMIT.last_error if active_platform() == "reymit" else CLIENT.last_error
                self._json(200, {
                    "status": "success",
                    "api_empty": empty,
                    "platform": active_platform(),
                    "last_error": last_err,
                    "time": int(time.time()),
                })
                return
            if path in ("/test", "/test/"):
                self._send(200, TEST_PAGE.encode("utf-8"), "text/html; charset=utf-8")
                return
            if path in ("", "/", "/index.html"):
                CLIENT.clear_tests()
                self._static("/index.html")
                return
            self._static(path)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        safe = os.path.normpath(path.lstrip("/")).replace("\\", "/")
        if safe.startswith(".."):
            self._send(403, b"forbidden", "text/plain")
            return
        full = os.path.join(DIST_DIR, safe)
        if not os.path.isfile(full):
            if not os.path.isdir(DIST_DIR):
                self._send(500, "dist folder not found - overlay was not built.".encode(), "text/plain; charset=utf-8")
                return
            self._send(404, b"not found", "text/plain")
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype == "application/javascript":
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype)


def main():
    host = CONFIG.get("host", "127.0.0.1")
    port = int(CONFIG.get("port", 8765))
    print("=" * 60)
    print("  Sibmo / Reymit Pixel Donors Overlay")
    print("=" * 60)
    platform = CONFIG.get("platform", "sibmo")
    if platform == "reymit":
        if not REYMIT.token:
            log("!! Reymit token is not set. Open /test -> Reymit Token and save it.")
        else:
            log("Reymit token loaded: " + REYMIT.token[:6] + "..." + REYMIT.token[-4:])
            try:
                last = REYMIT.recent_donations()
                log(f"✓ Connected to Reymit | recent donates: {len(last)}")
                top = REYMIT.top_donator()
                if top:
                    log(f"✓ Reymit king: {top.get('name')}  amount={top.get('amount')}  currency={top.get('currency_name') or '-'}")
                else:
                    log("!! Reymit king: none (top-donates empty, aggregation also empty)")
            except Exception as e:
                log("!! Could not connect to Reymit:", e)
    else:
        if not CLIENT.api_key:
            log("!! API key is not set. Open /test -> API Key and save it.")
        else:
            log("API key loaded: " + CLIENT.api_key[:6] + "..." + CLIENT.api_key[-4:])
            try:
                info = CLIENT.get("user_info", max_age=0).get("data", {})
                log(f"✓ Connected to Sibmo | total donates: {info.get('donates')} | count: {info.get('donates_count')}")
                CLIENT.recent_donations()
                log(f"✓ Loaded {len(CLIENT.known_keys)} recent donations")
            except Exception as e:
                log("!! Could not connect to Sibmo:", e)
    if not os.path.isfile(os.path.join(DIST_DIR, "index.html")):
        log("!! dist/index.html not found. The overlay page must be inside the 'dist' folder.")

    try:
        httpd = ThreadingHTTPServer((host, port), Handler)
    except OSError as e:
        log(f"!! Port {port} is busy ({e}). Change 'port' in config.json")
        input("Press Enter to exit...")
        return
    base = f"http://{'127.0.0.1' if host in ('0.0.0.0', '') else host}:{port}/"
    print()
    log("OBS Browser Source URL :  " + base)
    log("Test donation panel    :  " + base + "test")
    log(f"Active platform        :  {platform}")
    log("Recommended OBS size   :  1920 x 1080")
    print()
    log("Server running... (close this window to stop)")
    if CONFIG.get("open_browser"):
        threading.Timer(1.0, lambda: webbrowser.open(base + "test")).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()