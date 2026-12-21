# astra/tools/browser_tools/vision.py
"""What the model sees when it uses the browser like a screen: a screenshot, an exact pixel space, numbered boxes on
every clickable thing, and a text list of the same things (so a model that cannot see images still has the map).

The pixel space is fixed: the screenshot is the page's viewport at one image pixel per CSS pixel (``scale="css"``),
so a coordinate read off the image is the coordinate the mouse is sent to, with no rescaling to get wrong.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from astra.attachments import get_media_store
from astra.tools.browser_tools.manager import BrowserSession, _SNAPSHOT_JS

try:  # annotation and change detection use Pillow; without it screenshots still work, just unmarked
    from PIL import Image, ImageDraw, ImageFont

    HAVE_PIL = True
except Exception:  # pragma: no cover
    HAVE_PIL = False

_PALETTE = [(220, 38, 38), (37, 99, 235), (22, 163, 74), (217, 119, 6), (147, 51, 234), (8, 145, 178)]
MAX_LABELLED = 60

# Describe what is under a point, looking into same-origin iframes. Used for "you clicked X" feedback.
_AT_JS = r"""
([x, y]) => {
  let el = document.elementFromPoint(x, y);
  if (!el) return null;
  let cross = false, depth = 0;
  while (el && el.tagName === 'IFRAME' && depth < 3) {
    try {
      const r = el.getBoundingClientRect(), d = el.contentDocument;
      const inner = d && d.elementFromPoint(x - r.left, y - r.top);
      if (!inner) { cross = !d; break; }
      el = inner; depth++;
    } catch (e) { cross = true; break; }
  }
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const hit = el.closest('a,button,input,select,textarea,summary,label,[role],[onclick],[tabindex]') || el;
  const tag = hit.tagName.toLowerCase();
  const role = hit.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : (tag === 'input' || tag === 'textarea') ? 'textbox' : tag === 'select' ? 'combobox' : tag);
  const name = clean(hit.getAttribute('aria-label') || hit.getAttribute('placeholder') || hit.getAttribute('alt') || hit.getAttribute('title') || hit.innerText || hit.value).slice(0, 60);
  const refEl = hit.closest('[data-astra-ref]');
  return { tag, role, name, ref: refEl ? refEl.getAttribute('data-astra-ref') : null, clickable: hit !== el || /^(a|button|input|select|textarea|summary|label)$/.test(tag) || hit.hasAttribute('onclick') || hit.hasAttribute('role'), cross };
}
"""

# Where a ref is now, scrolled into view, and whether something else would take the click.
_REF_JS = r"""
([ref]) => {
  const t = document.querySelector('[data-astra-ref="' + ref + '"]');
  if (!t) return { missing: true };
  const vh = window.innerHeight, vw = window.innerWidth;
  let r = t.getBoundingClientRect();
  if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) { t.scrollIntoView({ block: 'center', inline: 'center' }); r = t.getBoundingClientRect(); }
  return { rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], vw, vh };
}
"""

_HIT_JS = r"""
([ref, x, y]) => {
  const t = document.querySelector('[data-astra-ref="' + ref + '"]');
  let el = document.elementFromPoint(x, y);
  if (!t || !el) return { ok: false, covered: null };
  let d = 0;
  while (el.tagName === 'IFRAME' && d < 3) {
    try { const r = el.getBoundingClientRect(), inner = el.contentDocument && el.contentDocument.elementFromPoint(x - r.left, y - r.top); if (!inner) break; el = inner; d++; } catch (e) { break; }
  }
  const lab = el.closest('label');
  const ok = t === el || t.contains(el) || el.contains(t) || (lab && lab.control === t);
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return { ok, covered: ok ? null : el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (clean(el.innerText) ? ' "' + clean(el.innerText) + '"' : '') };
}
"""

_STABLE_JS = r"""
([quiet, max]) => new Promise((resolve) => {
  let last = Date.now();
  const mo = new MutationObserver(() => { last = Date.now(); });
  mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const start = Date.now();
  const tick = () => { const now = Date.now(); if (now - last >= quiet || now - start >= max) { mo.disconnect(); resolve(now - start); } else setTimeout(tick, 40); };
  tick();
})
"""


async def describe_at(page: Any, x: float, y: float) -> Optional[Dict[str, Any]]:
    try:
        return await page.evaluate(_AT_JS, [x, y])
    except Exception:
        return None


def describe(d: Optional[Dict[str, Any]]) -> str:
    if not d:
        return "nothing"
    ref = f" [{d['ref'][1:]}]" if d.get("ref") else ""
    name = f' "{d["name"]}"' if d.get("name") else ""
    return f"{d['role']}{name}{ref}" + (" (inside a cross-origin frame)" if d.get("cross") else "")


async def ref_target(page: Any, ref: str) -> Optional[Dict[str, Any]]:
    try:
        out = await page.evaluate(_REF_JS, [ref])
    except Exception:
        return None
    return None if not out or out.get("missing") else out


async def hit_test(page: Any, ref: str, x: float, y: float) -> Dict[str, Any]:
    try:
        return await page.evaluate(_HIT_JS, [ref, x, y])
    except Exception:
        return {"ok": True, "covered": None}


async def wait_stable(page: Any, quiet_ms: int = 250, max_ms: int = 2500) -> None:
    """Return once the page's DOM has stopped changing for ``quiet_ms`` (or after ``max_ms``, for pages that never do)."""
    try:
        await page.evaluate(_STABLE_JS, [quiet_ms, max_ms])
    except Exception:  # navigation destroyed the context: let it load, then look again
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=4000)
        except Exception:
            pass


def fingerprint(jpeg: bytes) -> Any:
    if not HAVE_PIL:
        return hash(jpeg)
    img = Image.open(io.BytesIO(jpeg)).convert("L").resize((128, 72))
    return img.tobytes()


CHANGED_CELLS = 3  # this many of the 9216 cells differing clearly counts as "the screen changed"


def distance(a: Any, b: Any, mask: Optional[Tuple[float, float, float, float]] = None, screen: Tuple[int, int] = (1280, 720)) -> float:
    """How many cells of a coarse 128x72 grayscale picture differ clearly between two screens (0 = same).

    ``mask`` (x, y, w, h in screen pixels) is ignored: the pointer's own hover and pressed styling around what it just
    touched is not "the page did something"."""
    if a is None or b is None:
        return 9999.0
    if not isinstance(a, (bytes, bytearray)) or not isinstance(b, (bytes, bytearray)):
        return 0.0 if a == b else 9999.0
    if mask is None:
        return float(sum(1 for p, q in zip(a, b) if abs(p - q) > 18))
    sx, sy = 128 / screen[0], 72 / screen[1]
    x0, y0, x1, y1 = int((mask[0]) * sx) - 1, int(mask[1] * sy) - 1, int((mask[0] + mask[2]) * sx) + 1, int((mask[1] + mask[3]) * sy) + 1
    n = 0
    for i, (p, q) in enumerate(zip(a, b)):
        if abs(p - q) > 18:
            cx, cy = i % 128, i // 128
            if not (x0 <= cx <= x1 and y0 <= cy <= y1):
                n += 1
    return float(n)


_MUT_JS = """() => {
  if (window.__astraMut === undefined) {
    window.__astraMut = 0;
    new MutationObserver((l) => { window.__astraMut += l.length; }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  return window.__astraMut;
}"""


async def mutation_count(page: Any) -> int:
    """How many changes the page's DOM has seen (a click that rewrites a label moves this even if few pixels change)."""
    try:
        return int(await page.evaluate(_MUT_JS))
    except Exception:  # mid-navigation
        return -1


async def quick_fp(page: Any) -> Any:
    try:
        return fingerprint(await page.screenshot(type="jpeg", quality=35, scale="css", caret="initial", timeout=4000))
    except Exception:
        return None


def _font(size: int) -> Any:
    try:
        return ImageFont.load_default(size=size)
    except Exception:  # pragma: no cover
        return ImageFont.load_default()


def annotate(jpeg: bytes, items: List[Dict[str, Any]], click: Optional[Tuple[float, float]], quality: int) -> bytes:
    """Draw a numbered box on each on-screen clickable element, and a ring where the pointer last pressed."""
    if not HAVE_PIL:
        return jpeg
    img = Image.open(io.BytesIO(jpeg)).convert("RGB")
    w, h = img.size
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    font = _font(13)
    for it in items[:MAX_LABELLED]:
        x, y, bw, bh = it["rect"]
        if bw < 6 or bh < 6 or (bw * bh) > 0.7 * w * h:
            continue
        n = int(it["ref"][1:])
        colour = _PALETTE[n % len(_PALETTE)]
        d.rectangle([x, y, x + bw, y + bh], outline=colour + (235,), width=2)
        label = str(n)
        tw = int(d.textlength(label, font=font)) + 8
        ty = y - 17 if y >= 17 else y
        d.rectangle([x, ty, x + tw, ty + 16], fill=colour + (235,))
        d.text((x + 4, ty + 1), label, fill=(255, 255, 255, 255), font=font)
    if click:
        cx, cy = click
        d.ellipse([cx - 11, cy - 11, cx + 11, cy + 11], outline=(255, 0, 90, 255), width=3)
        d.ellipse([cx - 2, cy - 2, cx + 2, cy + 2], fill=(255, 0, 90, 255))
    out = Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")
    buf = io.BytesIO()
    out.save(buf, "JPEG", quality=quality)
    return buf.getvalue()


def crop_zoom(jpeg: bytes, region: Tuple[int, int, int, int], quality: int) -> bytes:
    """An enlarged view of part of the screen, for text too small to read at full size."""
    if not HAVE_PIL:
        return jpeg
    img = Image.open(io.BytesIO(jpeg)).convert("RGB")
    x, y, w, h = region
    x, y = max(0, min(x, img.width - 2)), max(0, min(y, img.height - 2))
    w, h = max(2, min(w, img.width - x)), max(2, min(h, img.height - y))
    crop = img.crop((x, y, x + w, y + h))
    scale = min(4.0, 1280 / w, 720 / h)
    crop = crop.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
    buf = io.BytesIO()
    crop.save(buf, "JPEG", quality=quality)
    return buf.getvalue()


@dataclass
class Observation:
    text: str
    attachment: Optional[Dict[str, Any]]
    fp: Any
    width: int
    height: int
    blocked: Optional[str]


async def observe(s: BrowserSession, *, mark: bool = True, zoom: Optional[Tuple[int, int, int, int]] = None) -> Observation:
    """Look at the screen: a screenshot (with numbered boxes), the element list, and any human check the page is showing."""
    await s.enforce_policy()
    page = s.page
    cfg = s.m.cfg
    data = await page.evaluate(_SNAPSHOT_JS, {"max": cfg.max_elements, "text": 700})
    s.title = (data.get("title") or "")[:120]
    blocked = await s.detect_block()
    raw = await page.screenshot(type="jpeg", quality=cfg.observe_quality, scale="css", caret="initial", timeout=8000)
    items = [it for it in data.get("items") or [] if it.get("inView")]
    vw, vh = await s.viewport()
    if zoom:
        shot = crop_zoom(raw, zoom, cfg.observe_quality)
    elif mark:
        shot = annotate(raw, items, s.last_click, cfg.observe_quality)
    else:
        shot = raw
    att = None
    try:
        att = get_media_store().save(s.user, shot, "image/jpeg", "screen.jpg")
    except Exception:
        att = None

    lines = [f"Page: {data.get('title') or '(untitled)'} | {data.get('url')}", f"Screen: {vw}x{vh} px; coordinates are pixels in this screenshot (0,0 = top-left)."]
    if data.get("scrollMax"):
        lines.append(f"Scroll: {data['scrollY']}px of {data['scrollMax']}px")
    if blocked:
        lines.append(f"⚠ NEEDS A HUMAN: {blocked}. Do not retry or look for a way around it. Call browser_handoff, then stop and wait.")
    if items:
        lines.append("Clickable on screen (the number is on its box in the screenshot; use it as ref):")
        for it in items[:MAX_LABELLED]:
            extra = (" [" + "; ".join(it["extra"]) + "]") if it.get("extra") else ""
            lines.append(f'[{it["ref"][1:]}] {it["role"]} "{it["name"]}"{extra}')
    else:
        lines.append("Nothing clickable is on screen.")
    off = data.get("total", 0) - len(items)
    if off > 0:
        lines.append(f"({off} more elements off screen: scroll to reach them.)")
    if data.get("text"):
        lines.append("Visible text: " + data["text"] + (" …" if data.get("textLen", 0) > len(data["text"]) else ""))
    return Observation("\n".join(lines), att, fingerprint(raw), vw, vh, blocked)
