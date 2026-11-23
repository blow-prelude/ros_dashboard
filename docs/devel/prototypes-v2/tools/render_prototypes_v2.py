"""Render deterministic, offline v2 product design prototypes (SVG + PNG + HTML gallery)."""

from contextlib import contextmanager
from html import escape
from pathlib import Path
import math
import random

C = {
    "bg": "#0b1118",
    "bar": "#101823",
    "panel": "#131d29",
    "raised": "#1b2838",
    "field": "#0f1722",
    "border": "#273748",
    "border_hi": "#39526a",
    "text": "#e7eef5",
    "secondary": "#a9b8c8",
    "muted": "#7e90a4",
    "dim": "#52657a",
    "accent": "#64d2c7",
    "accent_ink": "#0c2728",
    "accent_bg": "#153639",
    "accent_bd": "#31696b",
    "blue": "#4694f0",
    "orange": "#e66b35",
    "aqua": "#22b58b",
    "warning": "#f0b429",
    "warn_bg": "#2d2515",
    "warn_bd": "#634f25",
    "danger": "#df5a64",
    "danger_bg": "#2b1c22",
    "danger_bd": "#6d3944",
    "scene": "#141a21",
}

ICONS = {
    "cube": "M12 3 3 8v9l9 5 9-5V8L12 3ZM3 8l9 5 9-5M12 13v9",
    "layers": "m12 3 10 6-10 6L2 9l10-6ZM2 13l10 6 10-6M2 17l10 6 10-6",
    "wifi": "M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 16a5.5 5.5 0 0 1 7 0M12 20h.01",
    "radio": "M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M19.1 4.9c3.9 3.9 3.9 10.2 0 14.1M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M12 12h.01",
    "cpu": "M7 7h10v10H7zM9 10h6v4H9zM9 2v5m6-5v5M9 17v5m6-5v5M2 9h5m-5 6h5m10-6h5m-5 6h5",
    "memory": "M3 6h18v11H3zM6 9h3v4H6zm6 0h3v4h-3zM5 17v4m4-4v4m4-4v4m4-4v4m4-4v4",
    "thermo": "M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0ZM12 8v10",
    "chevron": "m9 5 7 7-7 7",
    "chevron_left": "m15 5-7 7 7 7",
    "down": "m6 9 6 6 6-6",
    "up": "m6 15 6-6 6 6",
    "cross": "M6 6l12 12M18 6 6 18",
    "plus": "M12 5v14M5 12h14",
    "minus": "M5 12h14",
    "check": "m5 12 4 4L19 6",
    "search": "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM15 15l6 6",
    "keyboard": "M2 5h20v14H2zM5 9h1m3 0h1m3 0h1m3 0h1M5 12h1m3 0h1m3 0h1m3 0h1M7 16h10",
    "camera": "M3 7h12v12H3zM15 11l6-4v12l-6-4M6 3h6",
    "play": "m8 5 11 7-11 7V5Z",
    "pause": "M8 5v14M16 5v14",
    "stop": "M6 6h12v12H6z",
    "expand": "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
    "minimize": "M9 3v6H3m18 0h-6V3M3 15h6v6m6 0v-6h6",
    "shield": "m12 2 9 4v6c0 6-9 10-9 10S3 18 3 12V6l9-4ZM8 12l3 3 5-6",
    "lock": "M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4M12 14v3",
    "move": "M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4",
    "rotate": "M20 8a9 9 0 1 0 1 7M20 2v6h-6",
    "reset": "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5",
    "target": "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 1v4m0 14v4M1 12h4m14 0h4",
    "pin": "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
    "save": "M4 3h13l4 4v14H3V3h1ZM7 3v6h10V3M7 21v-8h10v8",
    "tf": "M6 18V4m0 14h14M6 18l8-8M3 7l3-3 3 3M17 15l3 3-3 3",
    "cloud": "M5 13h.01M9 8h.01M14 4h.01M18 10h.01M13 13h.01M8 19h.01M18 19h.01M3 5h.01M21 4h.01",
    "map": "m3 5 6-3 6 3 6-3v17l-6 3-6-3-6 3V5ZM9 2v17M15 5v17",
    "route": "M5 20V9a4 4 0 0 1 4-4h6a4 4 0 0 1 0 8h-3M9 10l3 3-3 3M3 20h4",
    "image": "M3 3h18v18H3zM3 17l6-7 5 5 3-4 4 6M15 7h.01",
    "gear": "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z",
    "panel": "M3 3h18v18H3zM15 3v18M7 8l4 4-4 4",
    "braces": "M8 3H6v7l-3 2 3 2v7h2M16 3h2v7l3 2-3 2v7h-2",
    "copy": "M8 8h13v13H8zM16 8V3H3v13h5",
    "info": "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 10v7m0-11v.1",
    "arrow": "M4 12h16M14 6l6 6-6 6",
    "link": "m9 15 6-6M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0",
    "help": "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM9 8a3 3 0 1 1 4 3c-1 1-1 2-1 3m0 3v.1",
    "sliders": "M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M1 14h6m2-6h6m2 8h6",
    "ban": "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM4.9 4.9l14.2 14.2",
}


def fmt(value):
    return f"{value:.2f}".rstrip("0").rstrip(".") if isinstance(value, float) else str(value)


class Drawing:
    def __init__(self, width, height, title, desc):
        self.w = width
        self.h = height
        self.parts = [
            f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
            f'width="{width}" height="{height}" viewBox="0 0 {width} {height}" '
            f'role="img" aria-labelledby="title description">'
        ]
        self.parts.append(
            f'<title id="title">{escape(title)}</title>'
            f'<desc id="description">{escape(desc)}</desc>'
        )
        self.parts.append(
            '<defs>'
            '<linearGradient id="camera-floor" x1="0" y1="0" x2="0" y2="1">'
            '<stop stop-color="#606e79"/><stop offset="1" stop-color="#22303c"/>'
            '</linearGradient>'
            '<linearGradient id="cost-scale">'
            '<stop stop-color="#8bb1db"/><stop offset="1" stop-color="#2f527c"/>'
            '</linearGradient>'
        )
        for name, path in ICONS.items():
            self.parts.append(
                f'<symbol id="i-{name}" viewBox="0 0 24 24">'
                f'<path d="{path}" fill="none" stroke="currentColor" stroke-width="1.7" '
                f'stroke-linecap="round" stroke-linejoin="round"/></symbol>'
            )
        self.parts.append('</defs><g font-family="Noto Sans CJK SC, sans-serif">')

    def add(self, tag, body=None, **attrs):
        packed = " ".join(
            f'{key.replace("_", "-")}="{escape(fmt(value), quote=True)}"'
            for key, value in attrs.items()
            if value is not None
        )
        self.parts.append(f'<{tag} {packed}/>' if body is None else f'<{tag} {packed}>{body}</{tag}>')

    @contextmanager
    def group(self, **attrs):
        packed = " ".join(
            f'{key.replace("_", "-")}="{escape(fmt(value), quote=True)}"'
            for key, value in attrs.items()
        )
        self.parts.append(f'<g {packed}>')
        yield
        self.parts.append('</g>')

    def rect(self, x, y, w, h, fill, radius=0, stroke=None, **attrs):
        self.add("rect", x=x, y=y, width=w, height=h, fill=fill, rx=radius, stroke=stroke, **attrs)

    def line(self, x1, y1, x2, y2, color=None, width=1, **attrs):
        self.add("line", x1=x1, y1=y1, x2=x2, y2=y2, stroke=color or C["border"], stroke_width=width, stroke_linecap="round", **attrs)

    def text(self, x, y, value, size=12, color=None, weight=400, anchor="start", mono=False, **attrs):
        self.add(
            "text",
            escape(str(value)),
            x=x,
            y=y,
            fill=color or C["text"],
            font_size=size,
            font_weight=weight,
            text_anchor=anchor,
            font_family="JetBrains Mono, DejaVu Sans Mono, Noto Sans CJK SC, monospace" if mono else None,
            **attrs,
        )

    def circle(self, x, y, r, fill, stroke=None, **attrs):
        self.add("circle", cx=x, cy=y, r=r, fill=fill, stroke=stroke, **attrs)

    def polygon(self, points, fill, stroke=None, **attrs):
        self.add("polygon", points=" ".join(f"{fmt(x)},{fmt(y)}" for x, y in points), fill=fill, stroke=stroke, **attrs)

    def path(self, points, color, width=1, **attrs):
        self.add("polyline", points=" ".join(f"{fmt(x)},{fmt(y)}" for x, y in points), fill="none", stroke=color, stroke_width=width, stroke_linejoin="round", stroke_linecap="round", **attrs)

    def icon(self, name, x, y, size=16, color=None):
        self.add("use", href=f"#i-{name}", x=x, y=y, width=size, height=size, color=color or C["secondary"])

    def panel(self, x, y, w, h, radius=8, fill=None, stroke=None):
        self.rect(x, y, w, h, fill or C["panel"], radius, stroke or C["border"])

    def badge(self, x, y, w, label, kind="neutral", height=22, size=10):
        styles = {
            "accent": (C["accent_bg"], C["accent_bd"], C["accent"]),
            "warning": (C["warn_bg"], C["warn_bd"], C["warning"]),
            "danger": (C["danger_bg"], C["danger_bd"], C["danger"]),
            "neutral": (C["raised"], C["border"], C["secondary"]),
        }
        fill, border, ink = styles.get(kind, styles["neutral"])
        self.rect(x, y, w, height, fill, 5, border)
        self.text(x + w / 2, y + height / 2 + size * 0.35, label, size, ink, 500, "middle")

    def button(self, x, y, w, label, icon=None, active=False, disabled=False, height=32, size=11.5, kind=None):
        if kind == "danger":
            fill, border, ink = C["danger_bg"], C["danger_bd"], "#f0b4ba"
        elif active:
            fill, border, ink = C["accent"], "#83dfd5", C["accent_ink"]
        elif disabled:
            fill, border, ink = C["field"], C["border"], C["dim"]
        else:
            fill, border, ink = C["raised"], C["border"], C["text"]
        self.rect(x, y, w, height, fill, 5, border)
        if icon:
            icon_sz = 14 if height <= 30 else 15
            self.icon(icon, x + 10, y + (height - icon_sz) / 2, icon_sz, ink)
            self.text(x + (w + 18) / 2, y + height / 2 + size * 0.35, label, size, ink, 500, "middle")
        else:
            self.text(x + w / 2, y + height / 2 + size * 0.35, label, size, ink, 500, "middle")

    def field(self, x, y, w, value, height=32, chevron=True, mono=False, size=11.5, muted=False):
        self.rect(x, y, w, height, C["field"], 5, C["border"])
        self.text(x + 10, y + height / 2 + size * 0.35, value, size, C["muted"] if muted else C["text"], mono=mono)
        if chevron:
            self.icon("down", x + w - 22, y + (height - 14) / 2, 14, C["muted"])

    def toggle(self, x, y, on=True):
        self.rect(x, y, 38, 20, C["accent"] if on else C["field"], 10, C["accent"] if on else C["border_hi"])
        self.circle(x + (28 if on else 10), y + 10, 7, C["accent_ink"] if on else C["muted"])

    def finish(self):
        return "\n".join(self.parts) + "</g></svg>\n"


# ---------------------------------------------------------------------------
# Top bar (sleek 56px on 1920, 52px on 1440)
# ---------------------------------------------------------------------------
def draw_topbar(d, compact=False):
    h = 52 if compact else 56
    with d.group(id="hardware"):
        d.rect(0, 0, d.w, h, C["bar"])
        d.line(0, h - 1, d.w, h - 1)
        cy = h / 2

        # Brand
        d.rect(14, cy - 15, 30, 30, C["accent_bg"], 7, C["accent_bd"])
        d.icon("cube", 20, cy - 9, 18, C["accent"])
        d.text(52, cy + 5, "ROS Console", 15.5 if compact else 16.5, weight=650)
        if not compact:
            d.text(158, cy + 4, "工作台 v2", 11, C["muted"])
            div1 = 224
        else:
            div1 = 160
        d.line(div1, 13, div1, h - 13)

        # Device selector + Connection manager + Domain pill
        dx = div1 + 12
        dev_w = 212 if compact else 248
        d.rect(dx, cy - 17, dev_w, 34, C["field"], 6, C["border"])
        d.circle(dx + 14, cy, 4, C["accent"])
        d.text(dx + 25, cy - 2, "Rover-01", 12, weight=600)
        d.text(dx + 25, cy + 12, "192.0.2.10 · 差速示例", 9.5, C["muted"], mono=True)
        d.icon("down", dx + dev_w - 22, cy - 7, 14, C["muted"])

        btn_x = dx + dev_w + 8
        d.button(btn_x, cy - 16, 98, "连接管理", "wifi", height=32, size=11)

        dom_x = btn_x + 106
        d.rect(dom_x, cy - 16, 94, 32, C["field"], 5, C["border"])
        d.text(dom_x + 10, cy + 4, "Domain", 10, C["muted"])
        d.text(dom_x + 58, cy + 4.5, "0", 12.5, C["text"], 600, mono=True)
        d.icon("down", dom_x + 74, cy - 7, 13, C["muted"])

        div2 = dom_x + 106
        d.line(div2, 13, div2, h - 13)

        # Hardware metrics (compact inline single row)
        mx = div2 + 14
        # CPU
        d.icon("cpu", mx, cy - 8, 16, C["secondary"])
        d.text(mx + 22, cy - 2, "CPU", 9.5, C["muted"])
        d.text(mx + 22, cy + 12, "32.6%", 12.5, weight=600, mono=True)
        bar_w = 46 if compact else 64
        d.rect(mx + 74, cy + 2, bar_w, 5, "#253444", 2.5)
        d.rect(mx + 74, cy + 2, int(bar_w * 0.33), 5, C["accent"], 2.5)

        # Memory
        mx2 = mx + (132 if compact else 156)
        d.line(mx2 - 10, 15, mx2 - 10, h - 15)
        d.icon("memory", mx2, cy - 8, 16, C["secondary"])
        d.text(mx2 + 22, cy - 2, "内存", 9.5, C["muted"])
        d.text(mx2 + 22, cy + 12, "6.2 / 16 GB", 12, weight=600, mono=True)
        if not compact:
            d.badge(mx2 + 114, cy - 10, 48, "39%", "neutral", height=20, size=9.5)

        # Temp
        mx3 = mx2 + (122 if compact else 182)
        d.line(mx3 - 10, 15, mx3 - 10, h - 15)
        d.icon("thermo", mx3, cy - 8, 16, C["secondary"])
        d.text(mx3 + 20, cy - 2, "CPU 温度", 9.5, C["muted"])
        d.text(mx3 + 20, cy + 12, "48.2°C", 12.5, weight=600, mono=True)

        # Right side: Demo badge + Timestamp + Help/Settings
        rx = d.w - 14
        d.icon("gear", rx - 20, cy - 9, 18, C["secondary"])
        d.icon("help", rx - 50, cy - 9, 18, C["secondary"])
        if not compact:
            d.text(rx - 70, cy + 4, "14:32:08 · 示例快照", 10, C["muted"], anchor="end", mono=True)
            d.badge(rx - 332, cy - 12, 136, "DEMO · 未连接真机", "warning", height=24, size=10)
        else:
            d.badge(rx - 196, cy - 12, 134, "DEMO · 未连接真机", "warning", height=24, size=10)


# ---------------------------------------------------------------------------
# Teleop Panel (v2: Toggle + Gear settings + U I O J K L M + Differential filter)
# ---------------------------------------------------------------------------
def draw_teleop_panel(d, x, y, w, h, gear_active=False):
    with d.group(id="operator"):
        d.panel(x, y, w, h)
        # Header: title + master toggle + gear button
        d.icon("keyboard", x + 14, y + 14, 17, C["accent"])
        d.text(x + 38, y + 27, "键盘遥控", 14, weight=600)
        d.toggle(x + w - 84, y + 12, on=True)
        # Gear button right next to master toggle
        gx, gy = x + w - 38, y + 8
        d.rect(gx, gy, 28, 28, C["accent_bg"] if gear_active else C["raised"], 6, C["accent"] if gear_active else C["border_hi"])
        d.icon("gear", gx + 6, gy + 6, 16, C["accent"] if gear_active else C["text"])
        d.line(x + 12, y + 44, x + w - 12, y + 44)

        # Status & chassis filter strip
        d.badge(x + 14, y + 54, 78, "已启用 · 演示", "accent", height=22, size=9.5)
        d.badge(x + 98, y + 54, w - 112, "差速底盘 · 过滤平移", "neutral", height=22, size=9.5)

        # Current Pose
        py = y + 92
        d.text(x + 14, py, "当前位姿", 11, C["secondary"], 500)
        d.text(x + w - 14, py, "frame: map", 9.5, C["muted"], anchor="end", mono=True)
        cw = (w - 40) / 3
        for idx, (label, val) in enumerate((("X / m", "11.00"), ("Y / m", "12.00"), ("Yaw / °", "32.0"))):
            cx = x + 14 + idx * (cw + 6)
            d.rect(cx, py + 10, cw, 54, C["field"], 5, C["border"])
            d.text(cx + 8, py + 27, label, 9, C["muted"], mono=True)
            d.text(cx + 8, py + 50, val, 14, C["text"], 600, mono=True)

        # 7-key keyboard pad: U I O / J K L / M
        ky = py + 84
        d.text(x + 14, ky, "默认键位（可点击按住）", 11, C["secondary"], 500)
        d.icon("gear", x + w - 58, ky - 11, 12, C["accent"])
        d.text(x + w - 14, ky, "可改键", 9.5, C["accent"], anchor="end")

        kw, kh, gap = 62, 50, 8
        start_x = x + (w - (kw * 3 + gap * 2)) / 2
        keys = [
            # row 0
            (0, 0, "U", "左转 ↶", "normal"),
            (0, 1, "I", "前进 ↑", "normal"),
            (0, 2, "O", "右转 ↷", "normal"),
            # row 1
            (1, 0, "J", "左平移", "filtered"),
            (1, 1, "K", "停止 ■", "stop"),
            (1, 2, "L", "右平移", "filtered"),
            # row 2
            (2, 1, "M", "后退 ↓", "normal"),
        ]
        for row, col, letter, sub, state in keys:
            bx = start_x + col * (kw + gap)
            by = ky + 14 + row * (kh + gap)
            if state == "filtered":
                d.rect(bx, by, kw, kh, C["field"], 6, C["border"], stroke_dasharray="4 3")
                d.text(bx + kw / 2, by + 22, letter, 15, C["dim"], 600, "middle", mono=True)
                d.text(bx + kw / 2, by + 39, "已过滤", 9, C["dim"], 400, "middle")
            elif state == "stop":
                d.rect(bx, by, kw, kh, C["danger_bg"], 6, C["danger_bd"])
                d.text(bx + kw / 2, by + 22, letter, 15, "#f4b2b8", 700, "middle", mono=True)
                d.text(bx + kw / 2, by + 39, sub, 9.5, "#d8949b", 500, "middle")
            else:
                d.rect(bx, by, kw, kh, C["raised"], 6, C["border_hi"])
                d.text(bx + kw / 2, by + 22, letter, 15, C["text"], 600, "middle", mono=True)
                d.text(bx + kw / 2, by + 39, sub, 9.5, C["secondary"], 400, "middle")

        # Filtered hint note
        hy = ky + 14 + 3 * (kh + gap) + 4
        d.rect(x + 14, hy, w - 28, 38, C["field"], 5, C["border"])
        d.icon("ban", x + 22, hy + 11, 14, C["muted"])
        d.text(x + 42, hy + 16, "J / L 左右平移指令已自动过滤", 9.5, C["secondary"])
        d.text(x + 42, hy + 30, "切至全向车 Rover-02 自动生效", 9, C["muted"])

        # Speed limits summary (editable via gear)
        ly = hy + 52
        d.text(x + 14, ly, "当前速度上限", 10.5, C["secondary"], 500)
        d.icon("gear", x + w - 68, ly - 10, 12, C["accent"])
        d.text(x + w - 14, ly, "齿轮可调", 9.5, C["accent"], anchor="end")
        d.rect(x + 14, ly + 10, w - 28, 74, C["field"], 5, C["border"])
        d.text(x + 24, ly + 29, "线速度 max_vx", 10, C["muted"])
        d.text(x + w - 24, ly + 29, "0.30 m/s", 10.5, C["accent"], 600, "end", mono=True)
        d.line(x + 24, ly + 37, x + w - 24, ly + 37, C["border"], 0.8)
        d.text(x + 24, ly + 52, "平移限速 max_vy", 10, C["muted"])
        d.text(x + w - 24, ly + 52, "已过滤 (0)", 10, C["dim"], 500, "end", mono=True)
        d.line(x + 24, ly + 60, x + w - 24, ly + 60, C["border"], 0.8)
        d.text(x + 24, ly + 75, "角速度 max_ωz", 10, C["muted"])
        d.text(x + w - 24, ly + 75, "0.60 rad/s", 10.5, C["accent"], 600, "end", mono=True)

        # Live velocity output
        vy = ly + 100
        d.text(x + 14, vy, "实时速度指令", 11, C["secondary"], 500)
        d.text(x + w - 14, vy, "m/s · rad/s", 9, C["muted"], anchor="end", mono=True)
        d.rect(x + 14, vy + 10, w - 28, 36, C["field"], 5, C["border"])
        d.text(x + 24, vy + 32, "vx 0.00", 10.5, C["text"], mono=True)
        d.text(x + w / 2, vy + 32, "vy 0.00", 10.5, C["dim"], anchor="middle", mono=True)
        d.text(x + w - 24, vy + 32, "ω 0.00", 10.5, C["text"], anchor="end", mono=True)

        # Stop teleop button
        sy = vy + 58
        d.button(x + 14, sy, w - 28, "停止遥控 (K)", "stop", height=36, size=12, kind="danger")

        # Chassis capability & session card (fills column cleanly)
        cy = sy + 52
        d.rect(x + 14, cy, w - 28, 108, C["field"], 6, C["border"])
        d.icon("sliders", x + 24, cy + 12, 15, C["secondary"])
        d.text(x + 45, cy + 23, "底盘与控制会话", 11, C["text"], 600)
        rows = (
            ("运动学模型", "差速底盘 (2WD)"),
            ("横向平移", "前端已过滤"),
            ("模拟频率", "20 Hz · 本地"),
            ("控制权租约", "演示模式免锁"),
        )
        for idx, (k, v) in enumerate(rows):
            ry = cy + 44 + idx * 18
            d.text(x + 24, ry, k, 9.5, C["muted"])
            d.text(x + w - 24, ry, v, 9.5, C["secondary"], anchor="end", mono=(idx == 2))

        # Safety card at bottom of panel
        sfy = y + h - 86
        d.rect(x + 14, sfy, w - 28, 72, C["field"], 6, C["border"])
        d.icon("shield", x + 24, sfy + 12, 16, C["accent"])
        d.text(x + 46, sfy + 24, "安全边界提示", 11, C["text"], 600)
        d.text(x + 24, sfy + 44, "失焦 / 切页 / 断连自动归零并关闭开关", 9.5, C["secondary"])
        d.text(x + 24, sfy + 60, "网页停止不等同于硬件物理急停", 9.5, C["muted"])


# ---------------------------------------------------------------------------
# Layer Panel (v2: Image layer explicitly scoped to calibrated 3D projection)
# ---------------------------------------------------------------------------
def draw_layer_row(d, x, y, w, title, topic, icon, checked=True, selected=False, tag=None):
    if selected:
        d.rect(x + 8, y, w - 16, 46, "#173142", 5)
        d.rect(x + 8, y + 8, 3, 30, C["accent"], 1)
    d.rect(x + 16, y + 14, 15, 15, C["accent"] if checked else C["field"], 3, C["accent"] if checked else C["border_hi"])
    if checked:
        d.icon("check", x + 17, y + 15, 13, C["accent_ink"])
    d.icon(icon, x + 40, y + 13, 16, C["accent"] if selected else C["secondary"] if checked else C["dim"])
    d.text(x + 64, y + 21, title, 11.5, C["text"] if checked else C["secondary"], 500)
    d.text(x + 64, y + 37, topic, 9, C["muted"], mono=True)
    if tag:
        d.badge(x + w - 58, y + 11, 46, tag, "neutral", height=18, size=8.5)
    else:
        d.icon("down" if selected else "chevron", x + w - 26, y + 16, 12, C["muted"])


def draw_layer_panel(d, x, y, w, h, tabbed=False):
    with d.group(id="layers"):
        d.panel(x, y, w, h)
        top = y + 10
        if tabbed:
            # 1440px laptop mode: [显示图层] | [键盘遥控] segmented tab
            d.rect(x + 10, top, w - 20, 32, C["field"], 6, C["border"])
            half = (w - 26) / 2
            d.rect(x + 13, top + 3, half, 26, C["raised"], 4, C["border_hi"])
            d.text(x + 13 + half / 2, top + 20, "显示图层", 11.5, C["text"], 600, "middle")
            d.text(x + 13 + half * 1.5, top + 20, "键盘遥控", 11.5, C["muted"], 500, "middle")
            cur = top + 44
        else:
            d.icon("layers", x + 14, y + 14, 17, C["accent"])
            d.text(x + 38, y + 27, "显示图层", 14, weight=600)
            d.icon("plus", x + w - 30, y + 15, 16, C["secondary"])
            d.line(x + 12, y + 44, x + w - 12, y + 44)
            cur = y + 56

        # Search + Fixed frame
        d.field(x + 12, cur, w - 24, "", 28, False)
        d.icon("search", x + 21, cur + 7, 14, C["muted"])
        d.text(x + 42, cur + 18, "搜索图层或话题", 10, C["muted"])
        cur += 38
        d.text(x + 14, cur + 18, "固定坐标系", 10.5, C["secondary"])
        d.field(x + w - 108, cur, 96, "map", 28, True, True, size=11)
        cur += 38

        # Rows
        draw_layer_row(d, x, cur, w, "机器人模型", "demo_rover", "cube", True)
        cur += 48
        draw_layer_row(d, x, cur, w, "TF 坐标系", "/tf · /tf_static", "tf", True)
        cur += 48
        draw_layer_row(d, x, cur, w, "点云", "/points", "cloud", True, selected=True)
        cur += 48

        # Expanded point cloud properties
        prop_h = 148 if tabbed else 166
        d.rect(x + 12, cur, w - 24, prop_h, "#0f1924", 5, "#283e52")
        d.text(x + 22, cur + 19, "话题来源", 10, C["secondary"])
        d.field(x + 22, cur + 26, w - 44, "/points", 26, True, True, size=10.5)
        d.text(x + 22, cur + 66, "sensor_msgs/PointCloud2", 8.5, C["muted"], mono=True)
        d.text(x + 22, cur + 88, "点尺寸", 10, C["secondary"])
        d.text(x + w - 22, cur + 88, "2.0 px", 10, C["text"], 500, "end", mono=True)
        d.line(x + 24, cur + 102, x + w - 24, cur + 102, "#2f4458", 3)
        d.line(x + 24, cur + 102, x + 78, cur + 102, C["accent"], 3)
        d.circle(x + 78, cur + 102, 4.5, C["text"], C["accent"], stroke_width=2)
        d.text(x + 22, cur + 128, "颜色 / 不透明度", 10, C["secondary"])
        d.rect(x + w - 82, cur + 116, 16, 14, C["blue"], 3)
        d.text(x + w - 22, cur + 128, "100%", 10, C["text"], 500, "end", mono=True)
        if not tabbed:
            d.text(x + 22, cur + 150, "示例点云 · 约 20,000 点", 9, C["muted"])
        cur += prop_h + 8

        draw_layer_row(d, x, cur, w, "占据地图", "/map", "map", True)
        cur += 46
        draw_layer_row(d, x, cur, w, "全局代价地图", "/global_costmap", "map", True)
        cur += 46
        draw_layer_row(d, x, cur, w, "局部代价地图", "/local_costmap", "map", False)
        cur += 46
        draw_layer_row(d, x, cur, w, "规划路径", "/plan", "route", True)
        cur += 46
        # Image layer explicitly scoped to calibrated 3D projection
        draw_layer_row(d, x, cur, w, "图像(3D投影)", "未标定 · 默认关闭", "image", False, tag="仅标定")
        cur += 54

        # Footer info
        if cur + 66 < y + h:
            fy = y + h - 76
            d.line(x + 12, fy - 12, x + w - 12, fy - 12)
            d.rect(x + 12, fy, w - 24, 62, C["field"], 5, C["border"])
            d.icon("info", x + 22, fy + 11, 14, C["accent"])
            d.text(x + 42, fy + 22, "图像图层仅做 3D 投影", 9.5, C["secondary"], 500)
            d.text(x + 22, fy + 40, "普通实时画面请在场景右下角", 9, C["muted"])
            d.text(x + 22, fy + 53, "“视频画中画”小窗中查看", 9, C["muted"])


# ---------------------------------------------------------------------------
# Central Toolbar (v2: NO duplicate "保存地图" button!)
# ---------------------------------------------------------------------------
def draw_toolbar(d, x, y, w, h, topdown=False, right_collapsed=False):
    with d.group(id="scene-toolbar"):
        d.panel(x, y, w, h)
        cy = y + h / 2
        d.icon("cube", x + 14, cy - 8, 16, C["accent"])
        d.text(x + 36, cy + 4.5, "场景", 12.5, weight=600)
        d.line(x + 76, y + 9, x + 76, y + h - 9)

        # Camera tools
        bx = x + 86
        for label, icon, active, dis in (
            ("平移", "move", not topdown, False),
            ("旋转", "rotate", False, topdown),
            ("缩放", "search", False, False),
        ):
            d.button(bx, cy - 14, 68, label, icon, active=active, disabled=dis, height=28, size=11)
            bx += 74
        d.button(bx, cy - 14, 68, "复位", "reset", height=28, size=11)
        bx += 78
        d.line(bx, y + 9, bx, y + h - 9)
        bx += 10

        # Pose picking tools (Save Map is REMOVED here — unified in right Task Panel!)
        d.button(bx, cy - 14, 108, "设置初始位姿", "target", height=28, size=11)
        bx += 116
        d.button(bx, cy - 14, 96, "导航目标点", "pin", active=topdown, height=28, size=11)

        # Right side of toolbar: 2D/3D switch + Follow + Toggle right panel
        rx = x + w - 12
        if right_collapsed:
            d.button(rx - 96, cy - 14, 96, "展开任务栏", "panel", height=28, size=10.5)
            rx -= 104
        else:
            d.icon("expand", rx - 18, cy - 8, 16, C["secondary"])
            rx -= 28

        d.button(rx - 108, cy - 14, 108, "跟随机器人", "target", height=28, size=11)
        rx -= 118

        # 2D / 3D segmented toggle
        sw = 96
        sx = rx - sw
        d.rect(sx, cy - 14, sw, 28, C["field"], 5, C["border"])
        d.rect(sx + (3 if topdown else 49), cy - 11, 44, 22, C["accent"] if topdown else C["raised"], 4)
        d.text(sx + 25, cy + 4, "2D", 10.5, C["accent_ink"] if topdown else C["muted"], 600, "middle", mono=True)
        d.text(sx + 71, cy + 4, "3D", 10.5, C["muted"] if topdown else C["text"], 600, "middle", mono=True)


# ---------------------------------------------------------------------------
# Simulated Camera Art + Floating PiP Video Window
# ---------------------------------------------------------------------------
def draw_camera_art(d, x, y, w, h):
    with d.group(transform=f"translate({fmt(x)} {fmt(y)}) scale({fmt(w / 220)} {fmt(h / 124)})"):
        d.rect(0, 0, 220, 124, "#3f4d57", 4)
        d.polygon([(0, 0), (220, 0), (142, 46), (79, 46)], "#2f3d47")
        d.polygon([(0, 124), (220, 124), (142, 46), (79, 46)], "url(#camera-floor)")
        for bx in (-40, 12, 65, 115, 165, 220, 280):
            d.line(bx, 124, 110 + (bx - 110) * 0.16, 46, "#87909a", 0.7, opacity=0.35)
        for yy in (59, 75, 98):
            d.line(0, yy, 220, yy, "#7c8791", 0.7, opacity=0.25)
        for left in (True, False):
            for i in range(4):
                t = i / 4
                outside = 8 + t * 66
                inside = outside + (1 - t) * 26
                ya = 13 + t * 32
                yb = 119 - t * 62
                if not left:
                    outside, inside = 220 - outside, 220 - inside
                d.polygon(
                    [(outside, ya), (inside, ya + 8), (inside, yb - 11), (outside, yb)],
                    "#253542",
                    "#607280",
                    stroke_width=0.6,
                )
                for band in (0.22, 0.53, 0.8):
                    y1 = ya + (yb - ya) * band
                    d.line(outside, y1, inside, y1 + (4 if band < 0.5 else -4), "#b29872", 2.2 * (1 - t))
                d.line(outside, ya, outside, yb, "#607b8d", 2 * (1 - t))
        d.polygon([(103, 124), (117, 124), (113, 48), (108, 48)], "#bfa960", opacity=0.55)
        d.line(102, 62, 118, 62, "#dbe7e8", 0.8, opacity=0.65)
        d.line(110, 54, 110, 70, "#dbe7e8", 0.8, opacity=0.65)
        d.rect(7, 7, 94, 16, "#0d141d", 3, opacity=0.82)
        d.text(13, 18, "FRONT / SIM", 8, C["text"], 600, mono=True)
        d.text(9, 116, "14:32:08", 8, "#dae4e9", mono=True)
        d.rect(175, 102, 38, 15, "#2d2515", 3, "#634f25", opacity=0.92)
        d.text(194, 113, "模拟", 8, C["warning"], 600, "middle")


def draw_pip_video(d, vx, vy, vw, vh, collapsed=False):
    with d.group(id="video-pip"):
        if collapsed:
            pw, ph = 204, 34
            px, py = vx + vw - pw - 16, vy + vh - ph - 14
            d.rect(px, py, pw, ph, "#0e1722", 17, C["accent_bd"], opacity=0.95)
            d.circle(px + 18, py + 17, 4, C["accent"])
            d.icon("camera", px + 29, py + 9, 15, C["text"])
            d.text(px + 50, py + 21, "视频画中画 · 展开", 11, C["text"], 500)
            d.icon("expand", px + pw - 26, py + 10, 14, C["accent"])
            return

        pw, ph = 296, 224
        px, py = vx + vw - pw - 16, vy + vh - ph - 14
        # Drop shadow + floating card
        d.rect(px + 3, py + 6, pw, ph, "#000000", 8, opacity=0.45)
        d.rect(px, py, pw, ph, "#101924", 8, C["border_hi"])
        # PiP Header
        d.rect(px + 1, py + 1, pw - 2, 30, "#152130", 7)
        d.circle(px + 14, py + 16, 3.5, C["accent"])
        d.text(px + 24, py + 20, "视频画中画 · 前视相机", 11, C["text"], 600)
        d.badge(px + 148, py + 7, 56, "模拟画面", "warning", height=18, size=8.5)
        d.icon("pause", px + pw - 68, py + 9, 14, C["secondary"])
        d.icon("expand", px + pw - 46, py + 9, 14, C["secondary"])
        d.icon("minimize", px + pw - 24, py + 9, 14, C["secondary"])
        # Video Canvas (16:9)
        draw_camera_art(d, px + 10, py + 38, pw - 20, 148)
        # Footer metadata
        d.text(px + 12, py + 203, "CAM 01 · 1280×720 · 15 FPS", 9.5, C["secondary"], mono=True)
        d.text(px + pw - 12, py + 203, "WebRTC / ROS 图像", 9, C["muted"], anchor="end")
        d.text(px + 12, py + 217, "独立监看窗口（不与 3D 图像投影图层冲突）", 8.5, C["dim"])


# ---------------------------------------------------------------------------
# Central 3D / 2D Robot Scene
# ---------------------------------------------------------------------------
def draw_scene(d, sx, sy, sw, sh, topdown=False, pip_collapsed=False):
    with d.group(id="viewport"):
        d.rect(sx, sy, sw, sh, C["scene"], 8, C["border"])
        clip_id = f"scene-clip-{sx}-{sy}"
        d.parts.append(
            f'<defs><clipPath id="{clip_id}">'
            f'<rect x="{sx + 1}" y="{sy + 1}" width="{sw - 2}" height="{sh - 2}" rx="8"/>'
            f'</clipPath></defs>'
        )

        # Projection tuned to fill viewport generously
        cx = sx + sw * 0.48
        cy = sy + sh * 0.52
        if topdown:
            scale_x = min(sw / 26.5, sh / 19.5)
            scale_y = scale_x
            ox = cx - 11.0 * scale_x
            oy = cy + 8.0 * scale_y

            def p(x, y, z=0):
                return (ox + x * scale_x, oy - y * scale_y - z * 0.4)
        else:
            sc = min(sw / 42.0, sh / 26.0)
            ox = sx + sw * 0.46
            oy = sy + sh * 0.21

            def p(x, y, z=0):
                return (ox + (x - y) * sc, oy + (x + y) * (sc * 0.48) - z * (sc * 1.12))

        def ground_box(x, y, w, h, fill, stroke=None, **attrs):
            d.polygon([p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)], fill, stroke, **attrs)

        def box(x, y, w, h, z, top="#667988", side="#334554", front="#3f5463"):
            if topdown:
                ground_box(x, y, w, h, top, "#889ca8", stroke_width=0.7)
                d.path([p(x + 0.12, y + 0.12), p(x + w - 0.12, y + 0.12)], "#b2c3cc", 0.7, opacity=0.45)
                return
            pts = [p(x, y, z), p(x + w, y, z), p(x + w, y + h, z), p(x, y + h, z)]
            d.polygon([p(x + w, y), p(x + w, y + h), pts[2], pts[1]], side, "#435968", stroke_width=0.6)
            d.polygon([p(x, y + h), p(x + w, y + h), pts[2], pts[3]], front, "#435968", stroke_width=0.6)
            d.polygon(pts, top, "#8294a0", stroke_width=0.65)

        racks = [(x, y, 4, 1.55, 1.05) for y in (2, 7) for x in (2, 9, 16)] + [
            (2, 12.4, 3, 1.4, 0.7),
            (17, 12.4, 3, 1.4, 0.7),
        ]

        with d.group(clip_path=f"url(#{clip_id})"):
            for gx in range(-12, 38):
                d.path([p(gx, -14), p(gx, 32)], "#1e2833", 0.6)
            for gy in range(-14, 33):
                d.path([p(-12, gy), p(38, gy)], "#1e2833", 0.6)

            # Occupancy map floor
            ground_box(0, 0, 22, 16, "#1f2b35", "#4a5c6b", stroke_width=1)
            for gx in range(23):
                d.path([p(gx, 0), p(gx, 16)], "#33434f", 0.65, opacity=0.7)
            for gy in range(17):
                d.path([p(0, gy), p(22, gy)], "#33434f", 0.65, opacity=0.7)

            # Costmap inflation rings (Z-offset conceptually layered above map)
            for rx, ry, rw, rh, _ in racks:
                for margin, color in ((0.65, "#2f4766"), (0.42, "#3b597e"), (0.22, "#4f729c")):
                    ground_box(rx - margin, ry - margin, rw + 2 * margin, rh + 2 * margin, color, opacity=0.35)

            walls = [
                (0, 0, 22, 0.16, 0.65),
                (0, 0, 0.16, 16, 0.65),
                (21.84, 0, 0.16, 7, 0.65),
                (21.84, 10, 0.16, 6, 0.65),
                (0, 15.84, 7, 0.16, 0.4),
                (15, 15.84, 7, 0.16, 0.4),
            ]
            for data in sorted(walls + racks, key=lambda item: item[0] + item[1]):
                box(*data)
                x0, y0, w0, h0, z0 = data
                if w0 > 1 and h0 > 1:
                    for i in range(1, int(w0)):
                        d.path([p(x0 + i, y0, z0 + 0.01), p(x0 + i, y0 + h0, z0 + 0.01)], "#495d6b", 0.7)

            # Deterministic 3D PointCloud
            rng = random.Random(2026)
            for x0, y0, w0, h0, z0 in racks + walls[:4]:
                for j in range(100 if w0 > 10 else 44):
                    edge = j % 4
                    px0 = x0 + rng.random() * w0 if edge < 2 else x0 + (w0 if edge == 2 else 0)
                    py0 = y0 + (h0 if edge == 1 else 0) if edge < 2 else y0 + rng.random() * h0
                    px0 += rng.uniform(-0.08, 0.08)
                    py0 += rng.uniform(-0.08, 0.08)
                    qx, qy = p(px0, py0, rng.uniform(0.1, z0 + 0.12))
                    d.circle(qx, qy, rng.uniform(0.95, 1.6), C["blue"], opacity=rng.uniform(0.45, 0.92))

            # Global path (orange) + Local path (aqua dashed)
            route = [(11, 12), (14.5, 12), (14.5, 5.2), (7.5, 5.2), (7.5, 4.6)]
            pts = [p(x0, y0, 0.06) for x0, y0 in route]
            d.path(pts, "#0e171f", 7.5)
            d.path(pts, C["orange"], 3.4)
            for a, b in zip(pts, pts[1:]):
                mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                ang = math.atan2(b[1] - a[1], b[0] - a[0])
                arrow = [
                    (mx + math.cos(ang) * 6.5, my + math.sin(ang) * 6.5),
                    (mx + math.cos(ang + 2.4) * 5.2, my + math.sin(ang + 2.4) * 5.2),
                    (mx + math.cos(ang - 2.4) * 5.2, my + math.sin(ang - 2.4) * 5.2),
                ]
                d.polygon(arrow, C["orange"])

            d.path([p(11, 12.18, 0.08), p(13.8, 12.18, 0.08), p(14.68, 11.7, 0.08), p(14.68, 10.3, 0.08)], C["aqua"], 2.4, stroke_dasharray="7 5")

            # Robot model + TF axes
            rx, ry = p(11, 12)
            d.add("ellipse", cx=rx, cy=ry + 3, rx=34, ry=17 if not topdown else 30, fill="none", stroke="#6e9b9d", stroke_width=1.1, stroke_dasharray="4 5", opacity=0.7)
            if not topdown:
                for wx, wy in ((10.45, 11.55), (11.3, 11.55), (10.45, 12.3), (11.3, 12.3)):
                    box(wx, wy, 0.22, 0.4, 0.24, "#17242e", "#101822", "#263846")
                box(10.5, 11.45, 1.0, 1.2, 0.42, "#bcd3d8", "#617f8b", "#7f9ca6")
                bx, by = p(11, 12, 0.65)
                d.add("ellipse", cx=bx, cy=by + 2, rx=8.5, ry=4.8, fill="#153b45", stroke=C["accent"], stroke_width=1.5)
                d.add("ellipse", cx=bx, cy=by - 2, rx=7.5, ry=3.6, fill="#8bd6d2")
            else:
                d.rect(rx - 15, ry - 19, 30, 38, "#bfd2d6", 7, "#ecf4f5", transform=f"rotate(-32 {fmt(rx)} {fmt(ry)})")
                d.circle(rx, ry, 6.5, "#1f4956", C["accent"], stroke_width=2)
                d.path([(rx, ry), (rx + 18, ry - 11)], C["accent"], 3)

            # Robot callout tag
            rlx, rly = rx - 160, ry - 72
            d.path([(rx - 10, ry - 10), (rlx + 142, rly + 32), (rlx + 132, rly + 32)], "#68899c", 1)
            d.rect(rlx, rly, 142, 42, "#132230", 5, "#3d6173")
            d.text(rlx + 11, rly + 18, "ROVER-01", 11, weight=650, mono=True)
            d.text(rlx + 11, rly + 34, "base_link · 简化模型", 9.5, C["secondary"])

            # TF triad on robot
            origin = p(11, 12, 0.1)
            for end, col, lbl in ((p(12.7, 12, 0.1), "#e67e7e", "X"), (p(11, 13.7, 0.1), "#8bc99f", "Y"), (p(11, 12, 1.7), "#74a8e6", "Z")):
                if topdown and lbl == "Z":
                    continue
                d.line(*origin, *end, col, 1.6)
                d.text(end[0] + 5, end[1] - 2, lbl, 9, col, 600, mono=True)

            # Goal draft marker
            gx, gy = p(7.5, 4.6)
            d.circle(gx, gy, 16, "#232f39", C["orange"], stroke_width=1.6)
            d.circle(gx, gy, 5, C["orange"])
            direction = p(7.5, 3.3)
            d.line(gx, gy, *direction, C["orange"], 2.2)
            ang = math.atan2(direction[1] - gy, direction[0] - gx)
            d.polygon(
                [
                    direction,
                    (direction[0] - math.cos(ang - 0.45) * 9, direction[1] - math.sin(ang - 0.45) * 9),
                    (direction[0] - math.cos(ang + 0.45) * 9, direction[1] - math.sin(ang + 0.45) * 9),
                ],
                C["orange"],
            )
            lx, ly = gx + 24, gy - 60
            d.path([(gx + 12, gy - 8), (lx, ly + 32)], "#98745c", 1)
            d.rect(lx, ly, 160, 48, "#251e1c", 5, "#7c5545")
            d.text(lx + 11, ly + 19, "导航目标 · 草稿", 11.5, weight=500)
            d.text(lx + 11, ly + 37, "X 7.50  Y 4.60  -90°", 9.5, C["secondary"], mono=True)

            # Rack labels
            for label, x0, y0 in (("A-01", 4, 3), ("A-02", 11, 3), ("B-01", 4, 8), ("B-03", 18, 8)):
                xx, yy = p(x0, y0, 1.12)
                d.text(xx, yy, label, 9, "#c4d1da", anchor="middle", mono=True)

        # HUD Top-left: Scene info chip
        d.rect(sx + 14, sy + 14, 232, 52, "#101a25", 6, C["border"], opacity=0.94)
        d.icon("map", sx + 26, sy + 24, 15, C["accent"])
        d.text(sx + 48, sy + 36, "Warehouse / 室内演示场景", 11.5, weight=500)
        d.text(sx + 26, sy + 54, "map · 0.05 m/px · Z-up 分层防闪烁", 9.5, C["muted"])

        # HUD Top-right: View & Demo badges + 3D cube gizmo
        d.badge(sx + sw - 186, sy + 14, 74, "2D 俯视" if topdown else "3D 透视", "neutral", height=24, size=10)
        d.badge(sx + sw - 104, sy + 14, 90, "示例数据", "warning", height=24, size=10)

        if topdown:
            bw = 416
            bx = sx + (sw - bw) / 2
            d.rect(bx, sy + 14, bw, 36, "#182d38", 6, C["accent_bd"], opacity=0.95)
            d.icon("pin", bx + 12, sy + 24, 16, C["accent"])
            d.text(bx + 36, sy + 36, "导航选点模式：单击定位置，拖动定朝向，按 Esc 取消", 11.5, C["text"])
        else:
            # 3D Cube gizmo
            gx0, gy0 = sx + sw - 64, sy + 64
            d.polygon([(gx0, gy0), (gx0 + 24, gy0 - 12), (gx0 + 48, gy0), (gx0 + 24, gy0 + 12)], "#3e5160", "#6c8090")
            d.polygon([(gx0, gy0), (gx0 + 24, gy0 + 12), (gx0 + 24, gy0 + 36), (gx0, gy0 + 24)], "#263846", "#6c8090")
            d.polygon([(gx0 + 24, gy0 + 12), (gx0 + 48, gy0), (gx0 + 48, gy0 + 24), (gx0 + 24, gy0 + 36)], "#314552", "#6c8090")
            d.text(gx0 + 24, gy0 + 3, "TOP", 8, C["text"], 600, "middle", mono=True)

        # Zoom/center floating toolbar on right edge
        zy = sy + (116 if not topdown else 64)
        d.rect(sx + sw - 46, zy, 32, 98, "#101a25", 5, C["border"], opacity=0.92)
        for idx, ic in enumerate(("plus", "minus", "target")):
            d.icon(ic, sx + sw - 38, zy + 8 + idx * 32, 16, C["secondary"])
            if idx < 2:
                d.line(sx + sw - 40, zy + 32 + idx * 32, sx + sw - 20, zy + 32 + idx * 32)

        # HUD Bottom-left: Legend + Scale bar
        d.rect(sx + 14, sy + sh - 76, 370, 44, "#101a25", 6, C["border"], opacity=0.93)
        d.circle(sx + 28, sy + sh - 60, 3.2, C["blue"])
        d.text(sx + 38, sy + sh - 56, "点云", 9.5, C["secondary"])
        d.line(sx + 78, sy + sh - 60, sx + 98, sy + sh - 60, C["orange"], 2.5)
        d.text(sx + 106, sy + sh - 56, "全局路径", 9.5, C["secondary"])
        d.line(sx + 168, sy + sh - 60, sx + 190, sy + sh - 60, C["aqua"], 2, stroke_dasharray="4 4")
        d.text(sx + 198, sy + sh - 56, "局部路径", 9.5, C["secondary"])
        d.text(sx + 28, sy + sh - 40, "代价", 9, C["muted"])
        d.rect(sx + 56, sy + sh - 48, 72, 6, "url(#cost-scale)", 2)
        d.text(sx + 136, sy + sh - 40, "低 → 高", 9, C["muted"])
        d.text(sx + 266, sy + sh - 40, "未知区域不着色", 9, C["muted"])

        # Scale bar
        d.line(sx + 16, sy + sh - 16, sx + 92, sy + sh - 16, C["secondary"], 1.5)
        d.line(sx + 16, sy + sh - 20, sx + 16, sy + sh - 12, C["secondary"], 1.5)
        d.line(sx + 92, sy + sh - 20, sx + 92, sy + sh - 12, C["secondary"], 1.5)
        d.text(sx + 100, sy + sh - 12, "2 m  ·  示例路径 17.9 m  ·  坐标系 map", 9.5, C["muted"], mono=True)

        # Floating PiP Video Window inside viewport bottom-right
        draw_pip_video(d, sx, sy, sw, sh, collapsed=pip_collapsed)


# ---------------------------------------------------------------------------
# Bottom Topic Inspector (Collapsed 36px summary bar OR Expanded with real ROS 2 JSON)
# ---------------------------------------------------------------------------
def draw_topic_bar_collapsed(d, x, y, w, h=36):
    with d.group(id="topic-inspector"):
        d.panel(x, y, w, h, radius=7)
        cy = y + h / 2
        d.icon("up", x + 14, cy - 7, 14, C["accent"])
        d.icon("braces", x + 36, cy - 8, 15, C["secondary"])
        d.text(x + 58, cy + 4, "话题与数据检查器", 12, C["text"], 600)
        d.badge(x + 174, cy - 10, 96, "24 个话题 · 示例", "neutral", height=20, size=9.5)
        d.text(x + 286, cy + 4, "活跃示例: /odom (20 Hz) · /points (10 Hz) · /map (1 Hz)", 10.5, C["muted"], mono=True)
        d.text(x + w - 16, cy + 4, "点击展开实时消息 ▲", 10.5, C["accent"], 500, "end")


def draw_topic_inspector_expanded(d, x, y, w, h):
    with d.group(id="topic-inspector"):
        d.panel(x, y, w, h, radius=8)
        # Header
        d.icon("braces", x + 14, y + 11, 16, C["accent"])
        d.text(x + 38, y + 24, "话题数据", 12.5, C["text"], 600)
        d.text(x + 112, y + 24, "TF 树", 11.5, C["muted"])
        d.text(x + 168, y + 24, "事件", 11.5, C["muted"])
        d.line(x + 14, y + 36, x + 90, y + 36, C["accent"], 2)
        d.line(x, y + 37, x + w, y + 37)

        d.badge(x + 224, y + 8, 96, "24 个话题 · 示例", "neutral", height=21, size=9.5)
        d.icon("search", x + 338, y + 11, 15, C["secondary"])
        d.icon("pause", x + 368, y + 11, 15, C["secondary"])
        d.icon("copy", x + w - 58, y + 11, 15, C["secondary"])
        d.icon("down", x + w - 28, y + 11, 15, C["accent"])

        # Split column
        split = x + int(w * 0.46)
        d.line(split, y + 38, split, y + h - 4)

        # Left topic table
        d.text(x + 18, y + 57, "话题名称", 9.5, C["muted"])
        d.text(x + 206, y + 57, "消息类型", 9.5, C["muted"])
        d.text(split - 16, y + 57, "频率", 9.5, C["muted"], anchor="end")

        rows = [
            ("/odom", "nav_msgs/msg/Odometry", "20 Hz"),
            ("/points", "sensor_msgs/msg/PointCloud2", "10 Hz"),
            ("/map", "nav_msgs/msg/OccupancyGrid", "1 Hz"),
            ("/plan", "nav_msgs/msg/Path", "5 Hz"),
            ("/camera/compressed", "sensor_msgs/CompressedImage", "15 Hz"),
        ]
        for idx, (topic, kind, freq) in enumerate(rows):
            ry = y + 72 + idx * 27
            if ry + 18 > y + h:
                break
            if idx == 0:
                d.rect(x + 8, ry - 9, split - x - 16, 25, "#173142", 4)
            d.circle(x + 20, ry + 3, 2.5, C["accent"] if idx == 0 else C["dim"])
            d.text(x + 31, ry + 7, topic, 10, C["text"], mono=True)
            d.text(x + 206, ry + 7, kind, 8.8, C["secondary"], mono=True)
            d.text(split - 16, ry + 7, freq, 9.5, C["secondary"], anchor="end", mono=True)

        # Right JSON inspector (REAL standard ROS 2 nav_msgs/msg/Odometry with crisp indentation!)
        jx = split + 16
        d.text(jx, y + 57, "/odom  (nav_msgs/msg/Odometry)", 10.5, C["accent"], 600, mono=True)
        d.text(x + w - 16, y + 57, "标准 ROS 2 结构 · 示例", 9.5, C["muted"], anchor="end")
        lines = [
            (0, '{ "header": { "frame_id": "map", "stamp": { "sec": 1732285928 } },'),
            (12, '"child_frame_id": "base_link",'),
            (12, '"pose": { "pose": { "position": { "x": 11.00, "y": 12.00, "z": 0.0 },'),
            (124, '"orientation": { "x": 0.0, "y": 0.0, "z": 0.2756, "w": 0.9613 } } },'),
            (12, '"twist": { "twist": { "linear": { "x": 0.00, "y": 0.00, "z": 0.0 },'),
            (136, '"angular": { "x": 0.0, "y": 0.0, "z": 0.00 } } } }'),
        ]
        for idx, (indent, line) in enumerate(lines):
            d.text(jx + indent, y + 79 + idx * 18.5, line, 9.3, C["secondary"], mono=True)
        d.text(x + w - 16, y + h - 10, "点云 / 图像大数组自动折叠摘要，避免卡顿", 9, C["muted"], anchor="end")


# ---------------------------------------------------------------------------
# Right Task Panel (v2: Unified "保存地图" home, collapsible rail on 1440px)
# ---------------------------------------------------------------------------
def draw_task_panel(d, x, y, w, h, collapsed=False):
    with d.group(id="task-panel"):
        if collapsed:
            d.panel(x, y, w, h)
            d.icon("chevron_left", x + (w - 16) / 2, y + 14, 16, C["accent"])
            for idx, ch in enumerate("任务控制"):
                d.text(x + w / 2, y + 56 + idx * 20, ch, 12, C["secondary"], 500, "middle")
            d.line(x + 8, y + 142, x + w - 8, y + 142)
            for idx, ic in enumerate(("pin", "map", "save", "play")):
                d.icon(ic, x + (w - 16) / 2, y + 162 + idx * 38, 16, C["muted"])
            return

        d.panel(x, y, w, h)
        # Header
        d.icon("route", x + 14, y + 14, 17, C["accent"])
        d.text(x + 38, y + 27, "任务控制", 14, weight=600)
        d.icon("panel", x + w - 30, y + 14, 17, C["secondary"])

        # Tabs
        d.rect(x + 12, y + 46, w - 24, 30, C["field"], 5, C["border"])
        tw = (w - 30) / 3
        d.rect(x + 15, y + 49, tw, 24, C["raised"], 4)
        for idx, (lbl, act) in enumerate((("任务", True), ("参数", False), ("历史", False))):
            d.text(x + 15 + tw * (idx + 0.5), y + 65, lbl, 11, C["text"] if act else C["muted"], 500, "middle")

        # Pose / Goal Section
        cy = y + 96
        d.icon("pin", x + 14, cy - 12, 16, C["orange"])
        d.text(x + 36, cy + 1, "导航目标", 12.5, weight=600)
        d.badge(x + w - 62, cy - 13, 48, "草稿", "warning", height=20, size=9.5)
        cy += 24
        d.text(x + 14, cy + 4, "参考坐标系", 10.5, C["secondary"])
        d.field(x + 102, cy - 12, w - 116, "map", 28, True, True, size=11)
        cy += 34
        fw = (w - 40) / 3
        for idx, (lbl, val) in enumerate((("X / m", "7.50"), ("Y / m", "4.60"), ("Yaw / °", "-90.0"))):
            fx = x + 14 + idx * (fw + 6)
            d.text(fx, cy, lbl, 9.5, C["muted"], mono=True)
            d.field(fx, cy + 8, fw, val, 32, False, True, size=11.5)
        cy += 58
        d.text(x + 14, cy, "地图单击定位置，拖动定朝向，Esc 取消", 9.5, C["muted"])
        cy += 14
        d.button(x + 14, cy, w - 28, "在地图上选点", "pin", active=True, height=32, size=11.5)
        cy += 40
        d.button(x + 14, cy, w - 28, "发送导航目标", "arrow", disabled=True, height=32, size=11.5)
        cy += 42
        d.icon("lock", x + 14, cy - 8, 12, C["muted"])
        d.text(x + 32, cy + 2, "需接入第三阶段 Nav2 Action 接口", 9.5, C["muted"])

        # Initial Pose quick link
        cy += 18
        d.line(x + 14, cy, x + w - 14, cy)
        cy += 22
        d.icon("target", x + 14, cy - 12, 15, C["accent"])
        d.text(x + 36, cy + 1, "初始位姿设置", 12, weight=600)
        d.button(x + w - 104, cy - 14, 90, "应用到演示车", None, height=24, size=9.5)

        # Mapping & Map Saving (UNIFIED SINGLE ENTRY POINT!)
        cy += 24
        d.line(x + 14, cy, x + w - 14, cy)
        cy += 24
        d.text(x + 14, cy, "建图与地图管理", 12.5, weight=600)
        d.badge(x + w - 82, cy - 14, 68, "唯一保存入口", "accent", height=19, size=8.5)
        cy += 14
        d.rect(x + 14, cy, w - 28, 30, C["field"], 5, C["border"])
        half = (w - 34) / 2
        d.rect(x + 17, cy + 3, half, 24, C["raised"], 4)
        d.text(x + 17 + half * 0.5, cy + 19, "2D 建图", 11, C["text"], 500, "middle")
        d.text(x + 17 + half * 1.5, cy + 19, "3D 建图", 11, C["muted"], 500, "middle")

        cy += 48
        d.text(x + 14, cy, "SLAM 算法", 10, C["secondary"])
        d.text(x + w - 14, cy, "示例配置", 9.5, C["muted"], anchor="end")
        d.field(x + 14, cy + 8, w - 28, "slam_toolbox", 32, True, True, size=11)

        cy += 58
        d.text(x + 14, cy, "导航规划器", 10, C["secondary"])
        d.field(x + 14, cy + 8, w - 28, "Nav2 · SmacPlanner2D", 32, True, False, size=11)

        cy += 54
        bw = (w - 36) / 2
        d.button(x + 14, cy, bw, "开始建图", "play", disabled=True, height=32, size=11)
        d.button(x + 22 + bw, cy, bw, "保存地图", "save", disabled=True, height=32, size=11)
        cy += 46
        d.text(x + 14, cy, "保存地图已收口至此（三期区分 2D/3D 产物）", 9, C["muted"])

        # Task status card at bottom
        cy += 18
        d.line(x + 14, cy, x + w - 14, cy)
        cy += 24
        d.text(x + 14, cy, "任务状态", 12, weight=600)
        d.circle(x + w / 2, cy + 40, 16, C["field"], C["border"])
        d.icon("pause", x + w / 2 - 7, cy + 33, 14, C["muted"])
        d.text(x + w / 2, cy + 74, "当前无运行中的任务", 10.5, C["secondary"], anchor="middle")

        iy = y + h - 76
        d.rect(x + 14, iy, w - 28, 62, C["field"], 6, C["border"])
        d.icon("info", x + 24, iy + 12, 14, C["accent"])
        d.text(x + 44, iy + 23, "按后端能力声明开放操作", 10, C["secondary"], 500)
        d.text(x + 24, iy + 41, "选择示例配置不会启动真实机器人程序", 9.5, C["muted"])
        d.text(x + 24, iy + 54, "不以假提示框冒充任务执行成功", 9, C["dim"])


# ---------------------------------------------------------------------------
# Footer
# ---------------------------------------------------------------------------
def draw_footer(d, label):
    fh = 24
    y = d.h - fh
    d.rect(0, y, d.w, fh, C["bar"])
    d.line(0, y, d.w, y)
    d.circle(16, y + 12, 3, C["warning"])
    d.text(28, y + 16, "演示模式 · 未连接真实机器人", 9.5, C["secondary"])
    d.text(230, y + 16, "Fixed frame: map  ·  单位 m / rad / °  ·  全部为示例数据", 9.5, C["muted"])
    d.text(d.w - 16, y + 16, label, 9.5, C["muted"], anchor="end", mono=True)


# ---------------------------------------------------------------------------
# Modal 1: Teleop Keybinding & Speed Limit Settings (triggered by Gear icon)
# ---------------------------------------------------------------------------
def draw_teleop_settings_modal(d):
    with d.group(id="teleop-settings-dialog"):
        d.rect(0, 0, d.w, d.h, "#04080e", opacity=0.76)
        w, h = 920, 650
        x, y = (d.w - w) / 2, (d.h - h) / 2
        d.rect(x + 4, y + 12, w, h, "#000000", 12, opacity=0.4)
        d.panel(x, y, w, h, radius=12, stroke=C["border_hi"])
        d.rect(x, y, w, 4, C["accent"], 2)

        # Header
        d.icon("gear", x + 24, y + 26, 24, C["accent"])
        d.text(x + 60, y + 40, "键盘遥控设置（键位绑定与速度上限）", 19, weight=650)
        d.text(x + 60, y + 61, "点击任意动作右侧按键即可重新绑定；差速底盘会自动过滤左右平移指令", 11, C["secondary"])
        d.icon("cross", x + w - 40, y + 28, 20, C["secondary"])
        d.line(x, y + 80, x + w, y + 80)

        # Left column: Keybinding list
        lx = x + 28
        lw = 436
        d.text(lx, y + 110, "键位绑定（7 个运动动作）", 13.5, weight=600)
        d.badge(lx + 178, y + 94, 92, "✓ 无按键冲突", "accent", height=22, size=9.5)
        d.button(lx + lw - 96, y + 91, 96, "恢复默认", "reset", height=26, size=10)

        bindings = [
            ("左转", "角速度 +ωz", "U", False, False),
            ("前进", "线速度 +vx", "I", True, False),
            ("右转", "角速度 -ωz", "O", False, False),
            ("左平移", "横向速度 +vy", "J", False, True),
            ("停止", "立即归零停车", "K", False, False),
            ("右平移", "横向速度 -vy", "L", False, True),
            ("后退", "线速度 -vx", "M", False, False),
        ]
        for idx, (act, desc, key, editing, filtered) in enumerate(bindings):
            ry = y + 132 + idx * 56
            fill = "#162f3b" if editing else C["field"]
            bd = C["accent"] if editing else C["border"]
            d.rect(lx, ry, lw, 48, fill, 6, bd)
            d.text(lx + 14, ry + 21, act, 12.5, C["text"] if not filtered else C["secondary"], 600)
            d.text(lx + 14, ry + 38, desc, 9.5, C["muted"], mono=True)
            if filtered:
                d.badge(lx + 136, ry + 14, 114, "差速底盘自动过滤", "neutral", height=20, size=9)
            elif editing:
                d.badge(lx + 136, ry + 14, 134, "请按下新按键… (Esc取消)", "accent", height=20, size=9)

            # Key cap box on right
            kx = lx + lw - 68
            d.rect(kx, ry + 8, 54, 32, C["accent"] if editing else C["raised"], 5, C["accent"] if editing else C["border_hi"])
            d.text(kx + 27, ry + 29, key, 14, C["accent_ink"] if editing else C["text"], 700, "middle", mono=True)

        # Divider
        d.line(x + 488, y + 96, x + 488, y + h - 78)

        # Right column: Speed Limits & Safety rules
        rx = x + 514
        rw = 378
        d.text(rx, y + 110, "速度上限设置", 13.5, weight=600)
        d.badge(rx + rw - 110, y + 94, 110, "当前: 差速底盘", "neutral", height=22, size=9.5)

        sliders = [
            ("前后线速度上限 (max_vx)", "0.30", "m/s", 0.30, "演示范围 0.05 – 1.00 m/s", False),
            ("左右平移上限 (max_vy)", "0.25", "m/s", 0.25, "当前为差速底盘，运行时强制过滤为 0", True),
            ("旋转角速度上限 (max_ωz)", "0.60", "rad/s", 0.40, "演示范围 0.10 – 1.50 rad/s", False),
        ]
        for idx, (label, val, unit, ratio, hint, muted) in enumerate(sliders):
            sy = y + 138 + idx * 96
            d.text(rx, sy, label, 11.5, C["muted"] if muted else C["text"], 500)
            # Numeric input box
            d.rect(rx + rw - 108, sy - 16, 68, 26, C["field"], 5, C["border"])
            d.text(rx + rw - 74, sy + 1, val, 11.5, C["muted"] if muted else C["accent"], 600, "middle", mono=True)
            d.text(rx + rw - 34, sy + 1, unit, 10, C["muted"], mono=True)
            # Slider track
            ty = sy + 24
            d.line(rx + 2, ty, rx + rw - 2, ty, "#293a4c", 4)
            pos = rx + 2 + (rw - 4) * ratio
            d.line(rx + 2, ty, pos, ty, C["dim"] if muted else C["accent"], 4)
            d.circle(pos, ty, 6, C["secondary"] if muted else C["text"], C["dim"] if muted else C["accent"], stroke_width=2)
            d.text(rx, sy + 46, hint, 9.5, C["muted"])

        # Safety boundary box
        sby = y + 434
        d.rect(rx, sby, rw, 118, C["field"], 6, C["border"])
        d.icon("shield", rx + 14, sby + 14, 17, C["accent"])
        d.text(rx + 38, sby + 27, "底盘过滤与硬件安全约束", 11.5, C["text"], 600)
        d.text(rx + 14, sby + 50, "• 差速底盘直接过滤 J / L 左右平移指令，确保 vy = 0", 10, C["secondary"])
        d.text(rx + 14, sby + 70, "• 三期真机模式下，前端上限不能超过后端硬件安全上限", 10, C["secondary"])
        d.text(rx + 14, sby + 90, "• 键位与限速存本地偏好；总开关刷新后始终默认关闭", 10, C["muted"])

        # Footer
        d.line(x, y + h - 66, x + w, y + h - 66)
        d.text(lx, y + h - 29, "提示：快捷键支持字母与数字键，自动屏蔽与输入框冲突", 10.5, C["muted"])
        d.button(x + w - 230, y + h - 49, 88, "取消", height=34, size=11.5)
        d.button(x + w - 130, y + h - 49, 104, "保存设置", "check", active=True, height=34, size=11.5)


# ---------------------------------------------------------------------------
# Modal 2: Device Connection & Phase 2 Primary/Alternative Channel Preview
# ---------------------------------------------------------------------------
def draw_connection_modal(d):
    with d.group(id="device-dialog"):
        d.rect(0, 0, d.w, d.h, "#04080e", opacity=0.76)
        w, h = 980, 726
        x, y = (d.w - w) / 2, (d.h - h) / 2
        d.rect(x + 4, y + 12, w, h, "#000000", 12, opacity=0.4)
        d.panel(x, y, w, h, radius=12, stroke=C["border_hi"])
        d.rect(x, y, w, 4, C["accent"], 2)

        # Header
        d.icon("wifi", x + 26, y + 26, 24, C["accent"])
        d.text(x + 62, y + 42, "连接机器人", 20, weight=650)
        d.text(x + 62, y + 64, "发现局域网设备或手动输入地址；二期支持主选与备选通信通道切换", 11.5, C["secondary"])
        d.badge(x + w - 216, y + 28, 160, "原型示例 · 未探测网络", "warning", height=24, size=10)
        d.icon("cross", x + w - 42, y + 30, 20, C["secondary"])
        d.line(x, y + 84, x + w, y + 84)

        # Left side: LAN discovery (Primary + mDNS alternative)
        lx = x + 28
        lw = 532
        d.text(lx, y + 114, "局域网设备发现", 13.5, weight=600)
        d.badge(lx + 116, y + 98, 92, "3 台示例设备", "neutral", height=22, size=9.5)

        # Discovery mode tabs: Controlled subnet scan (primary) vs mDNS (alternative)
        d.rect(lx, y + 130, lw, 32, C["field"], 6, C["border"])
        d.rect(lx + 3, y + 133, 258, 26, C["raised"], 4, C["border_hi"])
        d.text(lx + 132, y + 150, "受控子网探测（主选）", 11, C["text"], 500, "middle")
        d.icon("radio", lx + 288, y + 139, 14, C["accent"])
        d.text(lx + 402, y + 150, "mDNS 广播发现（备选）", 11, C["accent"], 500, "middle")

        d.field(lx, y + 172, 376, "eth0 · 192.0.2.0/24（示例受控网段）", 34, True, False, size=11)
        d.button(lx + 386, y + 172, 146, "扫描局域网", "wifi", disabled=True, height=34, size=11)

        d.rect(lx, y + 216, lw, 36, C["warn_bg"], 5, C["warn_bd"])
        d.icon("info", lx + 12, y + 226, 15, C["warning"])
        d.text(lx + 36, y + 238, "一期仅展示内置虚拟设备，不会向真实局域网发包。", 10.5, C["secondary"])

        devices = [
            ("Rover-01", "192.0.2.10", "差速底盘 · 自动过滤平移 · Domain 0", "Agent 就绪 · 示例", True, True),
            ("Rover-02", "192.0.2.21", "全向底盘 · 支持 J/L 平移 · Domain 0", "Agent 就绪 · 示例", False, True),
            ("DepthCam-01", "192.0.2.40", "深度相机节点 · 仅 ROS 图像话题", "未安装 Agent", False, False),
        ]
        for idx, (name, ip, desc, state, selected, ready) in enumerate(devices):
            dy = y + 266 + idx * 102
            d.rect(lx, dy, lw, 90, "#162f3b" if selected else C["field"], 7, C["accent"] if selected else C["border"])
            d.rect(lx + 14, dy + 18, 46, 46, "#203b48" if selected else C["raised"], 8)
            d.icon("cube" if ready else "camera", lx + 25, dy + 29, 24, C["accent"] if selected else C["secondary"])
            d.text(lx + 74, dy + 28, name, 13.5, weight=600)
            d.text(lx + 74, dy + 48, ip, 11.5, C["secondary"], mono=True)
            d.text(lx + 74, dy + 70, desc, 10, C["muted"])
            d.badge(lx + lw - 156, dy + 49, 142, state, "accent" if ready else "neutral", height=22, size=9.5)
            d.circle(lx + lw - 24, dy + 23, 8, C["accent"] if selected else C["field"], C["accent"] if selected else C["dim"])
            if selected:
                d.icon("check", lx + lw - 30, dy + 17, 12, C["accent_ink"])

        d.icon("shield", lx + 2, y + 586, 15, C["muted"])
        d.text(lx + 24, y + 598, "备选 mDNS 广播可在允许组播的局域网免扫网段、秒级发现已装 Agent 设备。", 10, C["muted"])

        # Vertical divider
        d.line(x + 582, y + 100, x + 582, y + 638)

        # Right side: Manual IP + Primary/Alternative Protocol preview
        rx = x + 606
        rw = 346
        d.text(rx, y + 114, "手动连接与二期通道配置", 13.5, weight=600)

        d.text(rx, y + 144, "机器人 / 网关 IP", 10.5, C["secondary"])
        d.field(rx, y + 154, rw, "192.0.2.10", 34, False, True, size=11.5)

        d.text(rx, y + 208, "端口", 10.5, C["secondary"])
        d.text(rx + 178, y + 208, "ROS Domain (0–232)", 10.5, C["secondary"])
        d.field(rx, y + 218, 162, "8765", 34, False, True, size=11.5)
        d.field(rx + 178, y + 218, 168, "0  (默认上报)", 34, True, True, size=11)

        # Protocol options (Primary + Alternatives explicitly visible!)
        d.text(rx, y + 276, "ROS 数据桥（二期契约可选）", 10.5, C["secondary"])
        d.field(rx, y + 286, rw, "rosbridge_suite (主选)", 34, True, True, size=10.8)
        d.text(rx, y + 335, "备选：foxglove_bridge (C++二进制) / Agent 降采样流", 9.3, C["accent"])

        d.text(rx, y + 362, "视频通道（二期契约可选）", 10.5, C["secondary"])
        d.field(rx, y + 372, rw, "go2rtc · RTSP → WebRTC (主选)", 34, True, False, size=10.8)
        d.text(rx, y + 421, "备选：ROS 图像话题转流 / 降频 CompressedImage", 9.3, C["accent"])

        d.button(rx, y + 448, rw, "保存地址草稿", "save", height=34, size=11.5)
        d.button(rx, y + 492, rw, "连接真实设备（二期开放）", "link", disabled=True, height=34, size=11.5)

        d.rect(rx, y + 542, rw, 86, C["field"], 6, C["border"])
        d.icon("lock", rx + 14, y + 556, 16, C["muted"])
        d.text(rx + 38, y + 568, "二期只读接入 · 后端统一鉴权", 11, C["text"], 500)
        d.text(rx + 14, y + 590, "• 支持模式 A 单机直连 / 模式 B 中控网关", 10, C["secondary"])
        d.text(rx + 14, y + 609, "• 实际协议与视频源在真机对接清单中拍板", 10, C["muted"])

        # Footer
        d.line(x, y + h - 66, x + w, y + h - 66)
        d.text(lx, y + h - 29, "未连接真实机器人 · 本次为 v2 产品交互原型", 10.5, C["muted"])
        d.button(x + w - 266, y + h - 49, 90, "取消", height=34, size=11.5)
        d.button(x + w - 164, y + h - 49, 138, "切换该演示设备", "check", active=True, height=34, size=11.5)


# ---------------------------------------------------------------------------
# Screen builders
# ---------------------------------------------------------------------------
def build_screen_01_wide():
    d = Drawing(
        1920,
        1080,
        "ROS Console v2 · 1920×1080 大屏 3D 主工作台",
        "ROS 2 网页机器人工作台 v2 原型（1920×1080）。展示大屏双左栏、U/I/O/J/K/L/M 键盘遥控与差速过滤、齿轮设置入口、视频画中画、3D 标定图像图层分工、统一保存地图入口与折叠话题栏。全部为示例数据，未连接真实机器人。",
    )
    d.rect(0, 0, d.w, d.h, C["bg"])
    draw_topbar(d, compact=False)
    draw_teleop_panel(d, 12, 64, 232, 984, gear_active=False)
    draw_layer_panel(d, 252, 64, 216, 984, tabbed=False)
    draw_toolbar(d, 476, 64, 1152, 42, topdown=False, right_collapsed=False)
    draw_scene(d, 476, 114, 1152, 892, topdown=False, pip_collapsed=False)
    draw_topic_bar_collapsed(d, 476, 1012, 1152, 36)
    draw_task_panel(d, 1636, 64, 272, 984, collapsed=False)
    draw_footer(d, "产品原型 v2.0  /  1920 × 1080 (大屏展开态)")
    return d.finish()


def build_screen_02_laptop():
    d = Drawing(
        1440,
        900,
        "ROS Console v2 · 1440×900 笔记本屏 2D 选点与话题检查",
        "ROS 2 网页机器人工作台 v2 原型（1440×900 常规笔记本适配）。展示左侧图层/遥控 Tab 合并、右侧任务栏默认收起、画中画收起为药丸、核心 2D 地图区最大化以及展开的标准 ROS 2 Odometry 话题检查器。全部为示例数据，未连接真实机器人。",
    )
    d.rect(0, 0, d.w, d.h, C["bg"])
    draw_topbar(d, compact=True)
    draw_layer_panel(d, 10, 60, 240, 808, tabbed=True)
    draw_toolbar(d, 258, 60, 1130, 40, topdown=True, right_collapsed=True)
    draw_scene(d, 258, 108, 1130, 538, topdown=True, pip_collapsed=True)
    draw_topic_inspector_expanded(d, 258, 654, 1130, 214)
    draw_task_panel(d, 1396, 60, 34, 808, collapsed=True)
    draw_footer(d, "产品原型 v2.0  /  1440 × 900 (笔记本自适应态)")
    return d.finish()


def build_screen_03_teleop_settings():
    d = Drawing(
        1920,
        1080,
        "ROS Console v2 · 遥控键位与速度上限设置",
        "ROS 2 网页机器人工作台 v2 原型（1920×1080）。展示点击遥控总开关旁齿轮图标后的自定义键位绑定（U/I/O/J/K/L/M）、差速底盘左右平移过滤与速度上限设置弹窗。全部为示例数据，未连接真实机器人。",
    )
    d.rect(0, 0, d.w, d.h, C["bg"])
    draw_topbar(d, compact=False)
    draw_teleop_panel(d, 12, 64, 232, 984, gear_active=True)
    draw_layer_panel(d, 252, 64, 216, 984, tabbed=False)
    draw_toolbar(d, 476, 64, 1152, 42, topdown=False, right_collapsed=False)
    draw_scene(d, 476, 114, 1152, 892, topdown=False, pip_collapsed=False)
    draw_topic_bar_collapsed(d, 476, 1012, 1152, 36)
    draw_task_panel(d, 1636, 64, 272, 984, collapsed=False)
    draw_footer(d, "产品原型 v2.0  /  1920 × 1080 (遥控齿轮设置)")
    draw_teleop_settings_modal(d)
    return d.finish()


def build_screen_04_connection():
    d = Drawing(
        1920,
        1080,
        "ROS Console v2 · 设备连接与备选通道配置",
        "ROS 2 网页机器人工作台 v2 原型（1920×1080）。展示受控子网探测与 mDNS 广播备选发现、手动连接，以及二期主选/备选 ROS 数据桥（rosbridge / foxglove_bridge）与视频通道（go2rtc / ROS 图像话题）。全部为示例数据，未连接真实机器人。",
    )
    d.rect(0, 0, d.w, d.h, C["bg"])
    draw_topbar(d, compact=False)
    draw_teleop_panel(d, 12, 64, 232, 984, gear_active=False)
    draw_layer_panel(d, 252, 64, 216, 984, tabbed=False)
    draw_toolbar(d, 476, 64, 1152, 42, topdown=False, right_collapsed=False)
    draw_scene(d, 476, 114, 1152, 892, topdown=False, pip_collapsed=False)
    draw_topic_bar_collapsed(d, 476, 1012, 1152, 36)
    draw_task_panel(d, 1636, 64, 272, 984, collapsed=False)
    draw_footer(d, "产品原型 v2.0  /  1920 × 1080 (连接与备选通道)")
    draw_connection_modal(d)
    return d.finish()


def rasterize(svg, target, width, height):
    import gi

    gi.require_version("Rsvg", "2.0")
    gi.require_foreign("cairo")
    from gi.repository import Rsvg
    import cairo

    handle = Rsvg.Handle.new_from_data(svg.encode("utf-8"))
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
    context = cairo.Context(surface)
    viewport = Rsvg.Rectangle()
    viewport.x, viewport.y, viewport.width, viewport.height = 0, 0, width, height
    handle.render_document(context, viewport)
    surface.write_to_png(str(target))
    surface.finish()


def build_gallery_html(items):
    cards = []
    for name, title, size, summary in items:
        cards.append(
            f"""
    <section class="card" id="{name}">
      <div class="card-head">
        <div>
          <h2>{escape(title)}</h2>
          <p>{escape(summary)}</p>
        </div>
        <div class="links">
          <span class="pill">{escape(size)}</span>
          <a href="{name}.png" target="_blank">打开 PNG</a>
          <a href="{name}.svg" target="_blank">打开 SVG 矢量</a>
        </div>
      </div>
      <a class="preview" href="{name}.png" target="_blank">
        <img src="{name}.png" alt="{escape(title)}" loading="lazy" />
      </a>
    </section>"""
        )

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ROS 2 网页机器人工作台 · 产品原型 v2</title>
  <style>
    :root {{
      color-scheme: dark;
      --bg: #0b1118;
      --panel: #131d29;
      --border: #273748;
      --text: #e7eef5;
      --muted: #93a4b8;
      --accent: #64d2c7;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      padding: 28px 32px 64px;
      background: var(--bg);
      color: var(--text);
      font-family: "Noto Sans CJK SC", system-ui, -apple-system, sans-serif;
      line-height: 1.6;
    }}
    header {{
      max-width: 1440px;
      margin: 0 auto 28px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 20px;
      flex-wrap: wrap;
    }}
    h1 {{ margin: 0 0 6px; font-size: 24px; }}
    .sub {{ margin: 0; color: var(--muted); font-size: 14px; }}
    .nav {{ display: flex; gap: 8px; flex-wrap: wrap; }}
    .nav a {{
      color: var(--text);
      text-decoration: none;
      font-size: 13px;
      padding: 6px 12px;
      border-radius: 6px;
      background: var(--panel);
      border: 1px solid var(--border);
    }}
    .nav a:hover {{ border-color: var(--accent); color: var(--accent); }}
    main {{ max-width: 1440px; margin: 0 auto; display: grid; gap: 28px; }}
    .card {{
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
    }}
    .card-head {{
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }}
    .card-head h2 {{ margin: 0 0 4px; font-size: 17px; }}
    .card-head p {{ margin: 0; font-size: 13px; color: var(--muted); }}
    .links {{ display: flex; align-items: center; gap: 10px; }}
    .pill {{
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      padding: 3px 9px;
      border-radius: 5px;
      background: #0f1722;
      border: 1px solid var(--border);
      color: var(--accent);
    }}
    .links a {{
      color: var(--text);
      text-decoration: none;
      font-size: 12.5px;
      padding: 5px 11px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #1b2838;
    }}
    .links a:hover {{ border-color: var(--accent); color: var(--accent); }}
    .preview {{ display: block; padding: 14px; background: #090e14; }}
    .preview img {{ width: 100%; height: auto; display: block; border-radius: 6px; border: 1px solid #1e2c3b; }}
  </style>
</head>
<body>
  <header>
    <div>
      <h1>ROS 2 网页机器人工作台 · 产品原型 v2</h1>
      <p class="sub">依据 ros2-workbench-plan-v2.md 重新绘制 · 全部为示例数据，未连接真实机器人</p>
    </div>
    <nav class="nav">
      <a href="#01-workbench-3d-wide">01 大屏 3D 主界面</a>
      <a href="#02-laptop-2d-topics">02 笔记本 2D 与话题</a>
      <a href="#03-teleop-settings">03 遥控齿轮设置</a>
      <a href="#04-device-connection">04 连接与备选通道</a>
      <a href="../ros2-workbench-plan-v2.md">查看 v2 方案文档</a>
    </nav>
  </header>
  <main>{"".join(cards)}
  </main>
</body>
</html>
"""


def main():
    destination = Path(__file__).resolve().parents[1]
    specs = [
        (
            "01-workbench-3d-wide",
            1920,
            1080,
            "01 · 大屏 3D 工作台主视图",
            "1920×1080 展开态：56px 精简顶栏、U/I/O/J/K/L/M 键盘遥控（差速过滤 J/L + 总开关旁齿轮）、视频画中画、图像图层仅限 3D 标定投影、保存地图统一收口右侧任务栏、底部话题默认折叠。",
            build_screen_01_wide,
        ),
        (
            "02-laptop-2d-topics",
            1440,
            900,
            "02 · 笔记本屏 2D 选点与话题检查",
            "1440×900 适配态：左侧合并为[显示图层 | 键盘遥控] Tab、右侧任务栏收起为窄边栏、画中画收起为药丸，为 2D 导航选点留出宽敞画布，底部展开标准 ROS 2 Odometry JSON。",
            build_screen_02_laptop,
        ),
        (
            "03-teleop-settings",
            1920,
            1080,
            "03 · 键盘遥控齿轮设置（改键与限速）",
            "点击遥控总开关旁齿轮图标打开：自定义 7 个动作键位绑定（含冲突检测与恢复默认）、独立设置线速度/角速度上限，并清晰提示差速底盘平移过滤与后端安全限幅。",
            build_screen_03_teleop_settings,
        ),
        (
            "04-device-connection",
            1920,
            1080,
            "04 · 设备连接与二期主选/备选通道",
            "展示受控子网探测（主选）与 mDNS 广播发现（备选）、虚拟差速/全向车列表，以及二期可选 ROS 数据桥（rosbridge / foxglove_bridge）与视频通道（go2rtc / ROS 图像话题）。",
            build_screen_04_connection,
        ),
    ]

    gallery_items = []
    for name, w, h, title, summary, builder in specs:
        svg = builder()
        (destination / f"{name}.svg").write_text(svg, encoding="utf-8")
        rasterize(svg, destination / f"{name}.png", w, h)
        gallery_items.append((name, title, f"{w} × {h}", summary))
        print(f"Rendered {name}: SVG + {w} × {h} PNG")

    (destination / "index.html").write_text(build_gallery_html(gallery_items), encoding="utf-8")
    print("Generated index.html gallery")


if __name__ == "__main__":
    main()
