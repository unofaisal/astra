# astra/tools/browser_tools/humanize.py
"""Input that behaves like a person's, for sites that watch how the pointer and keyboard move.

A bot's tells are teleporting the mouse, clicking in the same instant it arrives, perfectly even keystrokes and
perfectly centred clicks. This layer moves along a curve with easing, always *lands exactly on the target*, waits a
beat before pressing, holds the button for a human-length moment, types at an uneven pace and clicks a little off-centre
inside big targets. It never trades accuracy for realism: the final coordinates are the requested ones.

``ASTRA_BROWSER_HUMANIZE=0`` turns the pauses off (the path and exact landing stay) for tests and fast runs.
"""

from __future__ import annotations

import asyncio
import math
import random
from typing import Any, List, Optional, Tuple

Point = Tuple[float, float]


def curve(start: Point, end: Point, rng: random.Random, steps: Optional[int] = None) -> List[Point]:
    """Points from start to end along a gently bowed, eased cubic curve. The last point is exactly ``end``."""
    (x0, y0), (x1, y1) = start, end
    dist = math.hypot(x1 - x0, y1 - y0)
    if dist < 1:
        return [end]
    n = steps or max(5, min(36, int(dist / 22) + 5))
    nx, ny = -(y1 - y0) / dist, (x1 - x0) / dist  # unit normal: which way the path bows
    bow = rng.uniform(-0.12, 0.12) * dist
    c1 = (x0 + (x1 - x0) * 0.30 + nx * bow, y0 + (y1 - y0) * 0.30 + ny * bow)
    c2 = (x0 + (x1 - x0) * 0.72 + nx * bow * 0.5, y0 + (y1 - y0) * 0.72 + ny * bow * 0.5)
    pts: List[Point] = []
    for i in range(1, n + 1):
        t = i / n
        e = t * t * (3 - 2 * t)  # ease in and out: slow start, quick middle, slow arrival
        u = 1 - e
        pts.append((u**3 * x0 + 3 * u * u * e * c1[0] + 3 * u * e * e * c2[0] + e**3 * x1, u**3 * y0 + 3 * u * u * e * c1[1] + 3 * u * e * e * c2[1] + e**3 * y1))
    pts[-1] = (float(x1), float(y1))
    return pts


def key_gap(rng: random.Random, ch: str) -> float:
    """Seconds before the next keystroke: uneven, slower after spaces and punctuation."""
    gap = min(0.32, max(0.022, rng.lognormvariate(math.log(0.062), 0.38)))
    if ch in " .,;:!?" and rng.random() < 0.5:
        gap += rng.uniform(0.04, 0.14)
    return gap


class Pointer:
    """One page's pointer and keyboard. Remembers where the mouse is so each move starts from there."""

    def __init__(self, page: Any, humanize: bool = True, rng: Optional[random.Random] = None) -> None:
        self.page = page
        self.humanize = humanize
        self.rng = rng or random.Random()
        self.pos: Optional[Point] = None

    def rebind(self, page: Any) -> None:
        if page is not self.page:
            self.page, self.pos = page, None

    async def _pause(self, lo: float, hi: float) -> None:
        if self.humanize:
            await asyncio.sleep(self.rng.uniform(lo, hi))

    async def move(self, x: float, y: float) -> None:
        start = self.pos or (x - self.rng.uniform(60, 220), y - self.rng.uniform(40, 140))
        if not self.humanize:
            await self.page.mouse.move(x, y)
        else:
            for px, py in curve((max(0, start[0]), max(0, start[1])), (x, y), self.rng):
                await self.page.mouse.move(px, py)
                await asyncio.sleep(self.rng.uniform(0.004, 0.014))
        self.pos = (x, y)

    def jitter_in(self, rect: Tuple[float, float, float, float]) -> Point:
        """A point inside a target: the centre of small ones, a little off-centre in big ones (never near the edge)."""
        x, y, w, h = rect
        cx, cy = x + w / 2, y + h / 2
        if not self.humanize or w < 40 or h < 24:
            return round(cx), round(cy)
        return round(cx + self.rng.uniform(-0.18, 0.18) * w), round(cy + self.rng.uniform(-0.18, 0.18) * h)

    async def click(self, x: float, y: float, button: str = "left", count: int = 1) -> None:
        await self.move(x, y)
        await self._pause(0.05, 0.14)  # eyes settle on the target before the hand commits
        for i in range(count):
            await self.page.mouse.down(button=button)
            await self._pause(0.04, 0.11)
            await self.page.mouse.up(button=button)
            if i + 1 < count:
                await self._pause(0.05, 0.1)

    async def drag(self, x1: float, y1: float, x2: float, y2: float) -> None:
        await self.move(x1, y1)
        await self._pause(0.05, 0.12)
        await self.page.mouse.down()
        await self._pause(0.05, 0.1)
        await self.move(x2, y2)
        await self._pause(0.05, 0.1)
        await self.page.mouse.up()

    async def wheel(self, x: float, y: float, dx: float, dy: float) -> None:
        await self.move(x, y)
        remaining_x, remaining_y = dx, dy
        chunks = max(1, int(max(abs(dx), abs(dy)) // 120)) if self.humanize else 1
        for _ in range(chunks):  # a wheel turns in notches, not one jump
            sx, sy = remaining_x / chunks, remaining_y / chunks
            await self.page.mouse.wheel(sx, sy)
            if chunks > 1:
                await asyncio.sleep(self.rng.uniform(0.012, 0.03))

    async def type(self, text: str) -> None:
        """Short text is typed key by key at an uneven pace; long text is typed at the start then pasted, as people do."""
        if not self.humanize or len(text) > 80:
            head = text[:6] if self.humanize else ""
            for ch in head:
                await self.page.keyboard.type(ch)
                await asyncio.sleep(key_gap(self.rng, ch))
            await self.page.keyboard.insert_text(text[len(head):])
            return
        for ch in text:
            if ch == "\n":
                await self.page.keyboard.press("Enter")
            else:
                await self.page.keyboard.type(ch)
            await asyncio.sleep(key_gap(self.rng, ch))
