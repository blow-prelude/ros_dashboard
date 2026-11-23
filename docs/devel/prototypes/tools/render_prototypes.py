"""Render deterministic, offline design drawings; this is not the application."""

from contextlib import contextmanager
from html import escape
from pathlib import Path
import math
import random

W, H = 1920, 1080
C = {
    "bg": "#0c121a", "panel": "#131c27", "raised": "#1b2836",
    "field": "#101822", "border": "#2a3949", "text": "#e6edf4",
    "secondary": "#a8b5c5", "muted": "#8393a5", "dim": "#566a7e",
    "accent": "#79cfca", "accent_bg": "#183738", "blue": "#3987e5",
    "orange": "#d95926", "aqua": "#199e70", "warning": "#fab219",
    "scene": "#15191f", "red": "#d03b3b",
}
ICONS = {
    "cube": "M12 3 3 8v9l9 5 9-5V8L12 3ZM3 8l9 5 9-5M12 13v9M7.5 5.5l9 5",
    "layers": "m12 3 10 6-10 6L2 9l10-6ZM2 13l10 6 10-6M2 17l10 6 10-6",
    "wifi": "M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 16a5.5 5.5 0 0 1 7 0M12 20h.01",
    "cpu": "M7 7h10v10H7zM9 10h6v4H9zM8 2v5m4-5v5m4-5v5M8 17v5m4-5v5m4-5v5M2 8h5m-5 4h5m-5 4h5m10-8h5m-5 4h5m-5 4h5",
    "memory": "M3 6h18v11H3zM6 9h3v4H6zm6 0h3v4h-3zM5 17v4m4-4v4m4-4v4m4-4v4m4-4v4",
    "thermo": "M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0ZM12 8v10",
    "chevron": "m9 5 7 7-7 7",
    "down": "m6 9 6 6 6-6",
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
    "shield": "m12 2 9 4v6c0 6-9 10-9 10S3 18 3 12V6l9-4ZM8 12l3 3 5-6",
    "lock": "M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4M12 14v3",
    "move": "M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4",
    "rotate": "M20 8a9 9 0 1 0 1 7M20 2v6h-6",
    "target": "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 1v4m0 14v4M1 12h4m14 0h4",
    "pin": "M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
    "save": "M4 3h13l4 4v14H3V3h1ZM7 3v6h10V3M7 21v-8h10v8",
    "tf": "M6 18V4m0 14h14M6 18l8-8M3 7l3-3 3 3M17 15l3 3-3 3M10 10h4v4",
    "cloud": "M5 13h.01M9 8h.01M14 4h.01M18 10h.01M13 13h.01M8 19h.01M18 19h.01M3 5h.01M21 4h.01",
    "map": "m3 5 6-3 6 3 6-3v17l-6 3-6-3-6 3V5ZM9 2v17M15 5v17",
    "route": "M5 20V9a4 4 0 0 1 4-4h6a4 4 0 0 1 0 8h-3M9 10l3 3-3 3M3 20h4",
    "image": "M3 3h18v18H3zM3 17l6-7 5 5 3-4 4 6M15 7h.01",
    "gear": "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM9 2h6l1 4 4 1 2 5-3 3v4l-5 3-3-2-4 1-4-4 1-4-2-3 3-5h4l1-3Z",
    "panel": "M3 3h18v18H3zM15 3v18M7 8l4 4-4 4",
    "braces": "M8 3H6v7l-3 2 3 2v7h2M16 3h2v7l3 2-3 2v7h-2",
    "copy": "M8 8h13v13H8zM16 8V3H3v13h5",
    "info": "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 10v7m0-11v.1",
    "arrow": "M4 12h16M14 6l6 6-6 6",
    "link": "m9 15 6-6M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0",
    "help": "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM9 8a3 3 0 1 1 4 3c-1 1-1 2-1 3m0 3v.1",
}


def fmt(value):
    return f"{value:.2f}".rstrip("0").rstrip(".") if isinstance(value, float) else str(value)


class Drawing:
    def __init__(self, title):
        self.parts = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-labelledby="title description">']
        self.parts.append(f'<title id="title">{escape(title)}</title><desc id="description">ROS 2 网页机器人工作台产品原型。全部为示例数据，未连接真实机器人；图中控件仅表达设计，不执行扫描、导航或遥控。</desc>')
        self.parts.append('<defs><linearGradient id="camera-floor" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#66717b"/><stop offset="1" stop-color="#25333e"/></linearGradient><linearGradient id="cost-scale"><stop stop-color="#b6c8e3"/><stop offset="1" stop-color="#37577d"/></linearGradient>')
        for name, path in ICONS.items():
            self.parts.append(f'<symbol id="i-{name}" viewBox="0 0 24 24"><path d="{path}" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></symbol>')
        self.parts.append('</defs><g font-family="Noto Sans CJK SC, sans-serif">')

    def add(self, tag, body=None, **attrs):
        packed = " ".join(f'{key.replace("_", "-")}="{escape(fmt(value), quote=True)}"' for key, value in attrs.items() if value is not None)
        self.parts.append(f'<{tag} {packed}/>' if body is None else f'<{tag} {packed}>{body}</{tag}>')

    @contextmanager
    def group(self, **attrs):
        packed = " ".join(f'{key.replace("_", "-")}="{escape(fmt(value), quote=True)}"' for key, value in attrs.items())
        self.parts.append(f'<g {packed}>')
        yield
        self.parts.append('</g>')

    def rect(self, x, y, w, h, fill, radius=0, stroke=None, **attrs):
        self.add("rect", x=x, y=y, width=w, height=h, fill=fill, rx=radius, stroke=stroke, **attrs)

    def line(self, x1, y1, x2, y2, color=None, width=1, **attrs):
        self.add("line", x1=x1, y1=y1, x2=x2, y2=y2, stroke=color or C["border"], stroke_width=width, stroke_linecap="round", **attrs)

    def text(self, x, y, value, size=13, color=None, weight=400, anchor="start", mono=False, **attrs):
        self.add("text", escape(str(value)), x=x, y=y, fill=color or C["text"], font_size=size, font_weight=weight, text_anchor=anchor, font_family="DejaVu Sans Mono, Noto Sans CJK SC, monospace" if mono else None, **attrs)

    def circle(self, x, y, r, fill, stroke=None, **attrs):
        self.add("circle", cx=x, cy=y, r=r, fill=fill, stroke=stroke, **attrs)

    def polygon(self, points, fill, stroke=None, **attrs):
        self.add("polygon", points=" ".join(f"{fmt(x)},{fmt(y)}" for x, y in points), fill=fill, stroke=stroke, **attrs)

    def path(self, points, color, width=1, **attrs):
        self.add("polyline", points=" ".join(f"{fmt(x)},{fmt(y)}" for x, y in points), fill="none", stroke=color, stroke_width=width, stroke_linejoin="round", stroke_linecap="round", **attrs)

    def icon(self, name, x, y, size=18, color=None):
        self.add("use", href=f"#i-{name}", x=x, y=y, width=size, height=size, color=color or C["secondary"])

    def panel(self, x, y, w, h, radius=8):
        self.rect(x, y, w, h, C["panel"], radius, C["border"])

    def badge(self, x, y, w, label, kind="neutral", height=24):
        fill = C["accent_bg"] if kind == "accent" else "#30291c" if kind == "warning" else C["raised"]
        border = "#355e60" if kind == "accent" else "#655537" if kind == "warning" else C["border"]
        self.rect(x, y, w, height, fill, 5, border)
        self.text(x + w / 2, y + height / 2 + 4, label, 10.5, C["text"], 500, "middle")

    def button(self, x, y, w, label, icon=None, active=False, disabled=False, height=34):
        self.rect(x, y, w, height, C["accent"] if active else C["raised"] if disabled else C["panel"], 5, "#8adad4" if active else C["border"])
        ink = "#102c2d" if active else C["muted"] if disabled else C["secondary"]
        if icon:
            self.icon(icon, x + 10, y + (height - 16) / 2, 16, ink)
            self.text(x + (w + 18) / 2, y + height / 2 + 4.5, label, 12, ink, 500, "middle")
        else:
            self.text(x + w / 2, y + height / 2 + 4.5, label, 12, ink, 500, "middle")

    def field(self, x, y, w, value, height=34, chevron=True, mono=False):
        self.rect(x, y, w, height, C["field"], 5, C["border"])
        self.text(x + 11, y + height / 2 + 4, value, 12, mono=mono)
        if chevron:
            self.icon("down", x + w - 25, y + (height - 15) / 2, 15)

    def finish(self):
        return "\n".join(self.parts) + "</g></svg>\n"


def hardware(d):
    with d.group(id="hardware"):
        d.rect(0, 0, W, 76, "#111923")
        d.line(0, 75, W, 75)
        d.rect(20, 20, 36, 36, C["accent_bg"], 9, "#36565b")
        d.icon("cube", 27, 27, 22, C["accent"])
        d.text(68, 36, "ROS Console", 20, weight=650)
        d.text(69, 56, "机器人可视化工作台", 10.5, C["muted"], letter_spacing=1)
        d.line(238, 18, 238, 58)
        d.field(254, 14, 226, "", 48)
        d.circle(272, 32, 3.5, C["accent"])
        d.text(284, 35, "Rover-01", 13, weight=600)
        d.text(272, 54, "192.0.2.10 · 虚拟设备", 10.5, C["muted"], mono=True)
        d.rect(496, 14, 112, 48, C["field"], 5, C["border"])
        d.text(508, 31, "ROS Domain", 10, C["muted"])
        d.text(508, 53, "0", 16, weight=600, mono=True)
        d.icon("down", 582, 34, 15)
        d.button(624, 19, 136, "局域网设备", "wifi", height=38)
        d.button(772, 19, 88, "手动 IP", height=38)
        d.line(882, 18, 882, 58)
        d.icon("cpu", 904, 21, 18)
        d.text(932, 31, "CPU · 整机", 10.5, C["muted"])
        d.text(932, 55, "32.6", 22, weight=550)
        d.text(989, 54, "%", 12, C["muted"])
        d.rect(1020, 45, 54, 4, "#2b3a49", 2)
        d.rect(1020, 45, 18, 4, C["accent"], 2)
        d.line(1096, 20, 1096, 58)
        d.icon("memory", 1120, 22, 18)
        d.text(1148, 31, "内存 · 整体", 10.5, C["muted"])
        d.text(1148, 55, "6.2", 22, weight=550)
        d.text(1190, 54, "/ 16 GB", 12, C["muted"])
        d.badge(1258, 33, 58, "38.8%")
        d.line(1338, 20, 1338, 58)
        d.icon("thermo", 1362, 21, 18)
        d.text(1390, 31, "CPU 温度", 10.5, C["muted"])
        d.text(1390, 55, "48.2", 22, weight=550)
        d.text(1448, 54, "°C", 12, C["muted"])
        d.line(1508, 20, 1508, 58)
        d.badge(1532, 18, 142, "DEMO · 原型示例", "warning")
        d.text(1532, 57, "指标快照 14:32:08 · 示例", 10.5, C["muted"])
        d.text(1802, 31, "工作空间", 10.5, C["muted"], anchor="end")
        d.text(1802, 54, "室内导航 / 默认", 12, anchor="end")
        d.icon("help", 1830, 28, 20)
        d.icon("gear", 1872, 28, 20)


def camera_art(d, x, y, w, h):
    with d.group(transform=f"translate({x} {y}) scale({w / 220} {h / 124})"):
        d.rect(0, 0, 220, 124, "#43505a", 4)
        d.polygon([(0, 0), (220, 0), (142, 46), (79, 46)], "#34434d")
        d.polygon([(0, 124), (220, 124), (142, 46), (79, 46)], "url(#camera-floor)")
        for bx in (-40, 12, 65, 115, 165, 220, 280):
            d.line(bx, 124, 110 + (bx - 110) * .16, 46, "#87909a", .7, opacity=.35)
        for yy in (59, 75, 98):
            d.line(0, yy, 220, yy, "#7c8791", .7, opacity=.25)
        for left in (True, False):
            for i in range(4):
                t = i / 4
                outside = 8 + t * 66
                inside = outside + (1 - t) * 26
                ya = 13 + t * 32
                yb = 119 - t * 62
                if not left:
                    outside, inside = 220 - outside, 220 - inside
                d.polygon([(outside, ya), (inside, ya + 8), (inside, yb - 11), (outside, yb)], "#283844", "#637380", stroke_width=.6)
                for band in (0.22, .53, .8):
                    y1 = ya + (yb - ya) * band
                    d.line(outside, y1, inside, y1 + (4 if band < .5 else -4), "#b19670", 2.2 * (1 - t))
                d.line(outside, ya, outside, yb, "#607b8d", 2 * (1 - t))
        d.polygon([(103, 124), (117, 124), (113, 48), (108, 48)], "#b9a55e", opacity=.55)
        d.line(102, 62, 118, 62, "#dbe7e8", .8, opacity=.65)
        d.line(110, 54, 110, 70, "#dbe7e8", .8, opacity=.65)
        d.rect(7, 7, 84, 16, "#101822", 3, opacity=.8)
        d.text(13, 18, "FRONT / SIM", 8, weight=600, mono=True)
        d.text(9, 116, "14:32:08", 8, color="#dae4e9", mono=True)
        d.rect(180, 102, 33, 15, "#101822", 3, opacity=.8)
        d.text(196, 113, "示例", 8, anchor="middle")


def operator_panel(d):
    with d.group(id="operator"):
        d.panel(16, 92, 244, 470)
        d.icon("keyboard", 32, 111, 19)
        d.text(60, 126, "键盘遥控", 15, weight=600)
        d.badge(184, 108, 60, "未使能")
        d.line(32, 145, 244, 145)
        d.text(36, 170, "仅作用于本地演示机器人", 11, C["muted"])
        d.text(36, 191, "当前位姿", 11, C["secondary"])
        d.text(238, 191, "frame: map", 10, C["muted"], anchor="end", mono=True)
        for x, label, value in ((36, "X / m", "11.00"), (106, "Y / m", "12.00"), (176, "Yaw / °", "32.0")):
            d.rect(x, 203, 64, 66, C["field"], 5, C["border"])
            d.text(x + 9, 224, label, 9.5, C["muted"], mono=True)
            d.text(x + 9, 252, value, 15.5, weight=500, mono=True)
        d.text(36, 295, "方向控制", 11, C["secondary"])
        d.text(239, 295, "差速底盘", 10, C["muted"], anchor="end")
        for x, y, letter, arrow in ((112, 313, "W", "↑"), (54, 363, "A", "↶"), (112, 363, "S", "↓"), (170, 363, "D", "↷")):
            d.rect(x, y, 50, 42, C["raised"], 6, "#36485c")
            d.text(x + 25, y + 23, letter, 16, C["text"], 600, "middle", mono=True)
            d.text(x + 25, y + 36, arrow, 9, C["muted"], anchor="middle")
        d.button(54, 416, 166, "按住 Space 使能", height=29)
        d.text(36, 469, "速度指令", 11, C["secondary"])
        d.text(239, 469, "m/s · rad/s", 9.5, C["muted"], anchor="end", mono=True)
        d.text(36, 492, "vx 0.00", 10.5, mono=True)
        d.text(108, 492, "vy 0.00", 10.5, mono=True)
        d.text(180, 492, "ω 0.00", 10.5, mono=True)
        d.rect(36, 513, 204, 33, "#281e25", 5, "#69404b")
        d.icon("stop", 87, 521, 15, "#da949c")
        d.text(150, 535, "停止遥控", 12, anchor="middle")
        d.panel(16, 574, 244, 360)
        d.icon("camera", 32, 594, 19)
        d.text(60, 609, "视频监看", 15, weight=600)
        d.badge(172, 590, 72, "模拟相机")
        camera_art(d, 28, 628, 220, 124)
        d.text(36, 780, "前视相机", 12, weight=500)
        d.text(239, 780, "CAM 01", 9.5, C["muted"], anchor="end", mono=True)
        d.text(36, 803, "/camera/front/image_raw", 10.3, C["secondary"], mono=True)
        d.text(36, 827, "1280 × 720", 10.5, C["muted"], mono=True)
        d.text(239, 827, "15 FPS · 示例", 10.5, C["muted"], anchor="end")
        for x, icon in ((36, "pause"), (89, "camera"), (142, "gear"), (195, "expand")):
            d.rect(x, 841, 44, 32, C["raised"], 5, C["border"])
            d.icon(icon, x + 14, 849, 16)
        d.field(36, 887, 203, "RTSP / WebRTC · 待接入", 30, False)
        d.panel(16, 946, 244, 90)
        d.icon("shield", 34, 964, 19, C["accent"])
        d.text(63, 979, "遥控安全边界", 12, weight=500)
        d.text(34, 1003, "失焦即归零 · 不自动恢复运动", 10.5, C["secondary"])
        d.text(34, 1022, "网页停止不等同于硬件急停", 10, C["muted"])


def layer_row(d, y, title, topic, icon, checked=True, selected=False):
    if selected:
        d.rect(280, y, 204, 48, "#1a3344", 5)
        d.rect(280, y + 8, 3, 32, C["accent"], 1)
    d.rect(289, y + 13, 15, 15, C["accent"] if checked else C["field"], 3, "#79cfca" if checked else "#4b5c70")
    if checked:
        d.icon("check", 290, y + 14, 13, "#122b2f")
    d.icon(icon, 315, y + 13, 17, C["accent"] if selected else C["secondary"])
    d.text(341, y + 22, title, 12, weight=500)
    d.text(341, y + 39, topic, 9.1, C["muted"], mono=True)
    d.icon("down" if selected else "chevron", 462, y + 15, 13, C["muted"])


def layer_panel(d):
    with d.group(id="layers"):
        d.panel(272, 92, 220, 944)
        d.icon("layers", 288, 111, 18)
        d.text(315, 126, "显示图层", 15, weight=600)
        d.icon("plus", 459, 113, 17)
        d.line(288, 145, 476, 145)
        d.field(284, 157, 196, "", 30, False)
        d.icon("search", 294, 164, 15, C["muted"])
        d.text(319, 177, "搜索图层或话题", 10.5, C["muted"])
        d.text(288, 216, "固定坐标系", 10.5, C["secondary"])
        d.field(373, 196, 106, "map", 31, mono=True)
        layer_row(d, 242, "机器人模型", "demo_rover", "cube")
        layer_row(d, 292, "TF 坐标系", "/tf · /tf_static", "tf")
        layer_row(d, 342, "点云", "/points", "cloud", selected=True)
        d.rect(284, 393, 196, 186, "#101a25", 5, "#2a4053")
        d.text(297, 414, "话题名称", 10.5, C["secondary"])
        d.field(295, 424, 174, "/points", 30, mono=True)
        d.text(297, 472, "sensor_msgs/PointCloud2", 9, C["muted"], mono=True)
        d.text(297, 497, "点尺寸", 10.5, C["secondary"])
        d.text(465, 497, "2.0 px", 10.5, anchor="end", mono=True)
        d.line(300, 513, 461, 513, "#33485b", 3)
        d.line(300, 513, 352, 513, C["accent"], 3)
        d.circle(352, 513, 5, C["text"], C["accent"], stroke_width=2)
        d.text(297, 546, "固定颜色", 10.5, C["secondary"])
        d.rect(371, 533, 20, 17, C["blue"], 3)
        d.text(463, 546, "100%", 10, anchor="end", mono=True)
        d.text(297, 567, "可见 · 示例点云", 9.5, C["muted"])
        layer_row(d, 590, "占据地图", "/map", "map")
        layer_row(d, 638, "全局代价地图", "/global_costmap", "map")
        layer_row(d, 686, "局部代价地图", "/local_costmap", "map", checked=False)
        layer_row(d, 734, "规划路径", "/plan", "route")
        layer_row(d, 782, "图像", "/camera/image_raw", "image", checked=False)
        d.line(288, 851, 476, 851)
        d.text(288, 878, "8 个图层", 11.5, weight=500)
        d.badge(410, 861, 66, "6 个可见", height=22)
        d.rect(286, 900, 192, 61, C["field"], 5)
        d.icon("info", 298, 912, 14)
        d.text(320, 924, "属性修改即时反映到视图", 9.5, C["secondary"])
        d.text(298, 947, "话题与坐标系均为演示配置", 9.5, C["muted"])
        d.icon("save", 290, 1004, 15, C["muted"])
        d.text(314, 1017, "配置仅保存在本地", 10, C["muted"])


def toolbar(d, topdown):
    d.panel(504, 92, 1092, 48)
    d.icon("cube", 520, 107, 18)
    d.text(548, 123, "场景", 13, weight=600)
    d.line(593, 102, 593, 130)
    for x, label, icon, active in ((606, "平移", "move", not topdown), (692, "旋转", "rotate", False), (778, "缩放", "search", False)):
        d.button(x, 100, 78, label, icon, active, topdown and label == "旋转", 32)
    d.icon("rotate", 876, 108, 17)
    d.line(908, 102, 908, 130)
    d.button(922, 100, 112, "设置初始位姿", "target", height=32)
    d.button(1046, 100, 104, "目标点", "pin", topdown, height=32)
    d.button(1162, 100, 98, "保存地图", "save", height=32)
    d.rect(1285, 100, 104, 32, C["field"], 5, C["border"])
    d.rect(1288 if topdown else 1337, 103, 49, 26, C["raised"], 4)
    d.text(1312, 121, "2D", 11, C["text"] if topdown else C["muted"], 600, "middle", mono=True)
    d.text(1362, 121, "3D", 11, C["muted"] if topdown else C["text"], 600, "middle", mono=True)
    d.button(1405, 100, 143, "跟随机器人", "target", height=32)
    d.icon("expand", 1564, 108, 17)


def scene(d, topdown):
    sx, sy, sw, sh = 504, 152, 1092, 648
    with d.group(id="viewport"):
        d.rect(sx, sy, sw, sh, C["scene"], 8, C["border"])
        d.parts.append('<defs><clipPath id="scene-clip"><rect x="505" y="153" width="1090" height="646" rx="8"/></clipPath></defs>')
        if topdown:
            def p(x, y, z=0):
                return (674 + x * 33, 738 - y * 29 - z * .5)
        else:
            def p(x, y, z=0):
                return (975 + (x - y) * 25, 245 + (x + y) * 12 - z * 28)
        def ground_box(x, y, w, h, fill, stroke=None, **attrs):
            d.polygon([p(x, y), p(x+w, y), p(x+w, y+h), p(x, y+h)], fill, stroke, **attrs)
        def box(x, y, w, h, z, top="#687a87", side="#344654", front="#405563"):
            if topdown:
                ground_box(x, y, w, h, top, "#8a9ca8", stroke_width=.7)
                d.path([p(x+.12, y+.12), p(x+w-.12, y+.12)], "#b2c3cc", .7, opacity=.5)
                return
            pts = [p(x, y, z), p(x+w, y, z), p(x+w, y+h, z), p(x, y+h, z)]
            d.polygon([p(x+w, y), p(x+w, y+h), pts[2], pts[1]], side, "#435968", stroke_width=.6)
            d.polygon([p(x, y+h), p(x+w, y+h), pts[2], pts[3]], front, "#435968", stroke_width=.6)
            d.polygon(pts, top, "#8294a0", stroke_width=.65)
        racks = [(x, y, 4, 1.55, 1.05) for y in (2, 7) for x in (2, 9, 16)] + [(2, 12.4, 3, 1.4, .7), (17, 12.4, 3, 1.4, .7)]
        with d.group(clip_path="url(#scene-clip)"):
            for x in range(-10, 37):
                d.path([p(x, -12), p(x, 30)], "#202a34", .6)
            for y in range(-12, 31):
                d.path([p(-10, y), p(36, y)], "#202a34", .6)
            ground_box(0, 0, 22, 16, "#202c35", "#4b5b68", stroke_width=1)
            for x in range(23):
                d.path([p(x, 0), p(x, 16)], "#35444f", .65, opacity=.75)
            for y in range(17):
                d.path([p(0, y), p(22, y)], "#35444f", .65, opacity=.75)
            for x, y, w, h, _ in racks:
                for margin, color in ((.65, "#344b68"), (.43, "#3e5a7d"), (.23, "#527198")):
                    ground_box(x-margin, y-margin, w+2*margin, h+2*margin, color, opacity=.35)
            walls = [(0, 0, 22, .16, .65), (0, 0, .16, 16, .65), (21.84, 0, .16, 7, .65), (21.84, 10, .16, 6, .65), (0, 15.84, 7, .16, .4), (15, 15.84, 7, .16, .4)]
            for data in sorted(walls + racks, key=lambda item: item[0] + item[1]):
                box(*data)
                x, y, w, h, z = data
                if w > 1 and h > 1:
                    for i in range(1, int(w)):
                        d.path([p(x+i, y, z+.01), p(x+i, y+h, z+.01)], "#495d6b", .7)
            rng = random.Random(17)
            for x, y, w, h, z in racks + walls[:4]:
                for j in range(90 if w > 10 else 40):
                    edge = j % 4
                    px = x + rng.random() * w if edge < 2 else x + (w if edge == 2 else 0)
                    py = y + (h if edge == 1 else 0) if edge < 2 else y + rng.random() * h
                    px += rng.uniform(-.08, .08)
                    py += rng.uniform(-.08, .08)
                    qx, qy = p(px, py, rng.uniform(.1, z+.12))
                    d.circle(qx, qy, rng.uniform(.9, 1.55), C["blue"], opacity=rng.uniform(.4, .9))
            route = [(11, 12), (14.5, 12), (14.5, 5.2), (7.5, 5.2), (7.5, 4.6)]
            pixels = [p(x, y, .06) for x, y in route]
            d.path(pixels, "#10191f", 7)
            d.path(pixels, C["orange"], 3.2)
            for a, b in zip(pixels, pixels[1:]):
                xx, yy = (a[0]+b[0])/2, (a[1]+b[1])/2
                angle = math.atan2(b[1]-a[1], b[0]-a[0])
                arrow = [(xx+math.cos(angle)*6, yy+math.sin(angle)*6), (xx+math.cos(angle+2.4)*5, yy+math.sin(angle+2.4)*5), (xx+math.cos(angle-2.4)*5, yy+math.sin(angle-2.4)*5)]
                d.polygon(arrow, C["orange"])
            d.path([p(11, 12.17, .08), p(13.8, 12.17, .08), p(14.7, 11.7, .08), p(14.7, 10.3, .08)], C["aqua"], 2.2, stroke_dasharray="7 5")
            rx, ry = p(11, 12)
            d.add("ellipse", cx=rx, cy=ry+4, rx=33, ry=16 if not topdown else 29, fill="none", stroke="#6e969d", stroke_width=1, stroke_dasharray="4 5", opacity=.65)
            if not topdown:
                for x, y in ((10.45, 11.55), (11.3, 11.55), (10.45, 12.3), (11.3, 12.3)):
                    box(x, y, .22, .4, .24, "#17242e", "#101822", "#263846")
                box(10.5, 11.45, 1.0, 1.2, .42, "#b9d0d5", "#64818d", "#819da6")
                bx, by = p(11, 12, .65)
                d.add("ellipse", cx=bx, cy=by+2, rx=8, ry=4.5, fill="#153b45", stroke="#74c6c8", stroke_width=1.5)
                d.add("ellipse", cx=bx, cy=by-2, rx=7, ry=3.5, fill="#8bd6d2")
            else:
                d.rect(rx-17, ry-21, 34, 42, "#bfd2d6", 8, "#ecf4f5", transform=f"rotate(32 {rx} {ry})")
                d.circle(rx, ry, 7, "#214a57", C["accent"], stroke_width=2)
                d.path([(rx, ry), (rx+19, ry-13)], C["accent"], 3)
            rlabelx, rlabely = rx-156, ry-70
            d.path([(rx-10, ry-12), (rlabelx+138, rlabely+36), (rlabelx+126, rlabely+36)], "#6a8799", 1)
            d.rect(rlabelx, rlabely, 138, 44, "#142330", 5, "#3f6172")
            d.text(rlabelx+12, rlabely+19, "ROVER-01", 11, weight=650, mono=True)
            d.text(rlabelx+12, rlabely+35, "base_link · 演示模型", 9.5, C["secondary"])
            origin = p(11, 12, .1)
            for end, color, label in ((p(12.7, 12, .1), "#e48383", "X"), (p(11, 13.7, .1), "#91c6a5", "Y"), (p(11, 12, 1.7), "#78a8e0", "Z")):
                if topdown and label == "Z":
                    continue
                d.line(*origin, *end, color, 1.5)
                d.text(end[0]+5, end[1]-2, label, 9, color, 600, mono=True)
            gx, gy = p(7.5, 4.6)
            d.circle(gx, gy, 16, "#24313a", C["orange"], stroke_width=1.5)
            d.circle(gx, gy, 5, C["orange"])
            direction = p(7.5, 3.4)
            d.line(gx, gy, *direction, C["orange"], 2)
            angle = math.atan2(direction[1]-gy, direction[0]-gx)
            d.polygon([direction, (direction[0]-math.cos(angle-.45)*9, direction[1]-math.sin(angle-.45)*9), (direction[0]-math.cos(angle+.45)*9, direction[1]-math.sin(angle+.45)*9)], C["orange"])
            lx, ly = gx+26, gy-64
            d.path([(gx+12, gy-10), (lx, ly+34)], "#92735e", 1)
            d.rect(lx, ly, 148, 49, "#251f1d", 5, "#775346")
            d.text(lx+12, ly+20, "目标点 · 草稿", 12, weight=500)
            d.text(lx+12, ly+38, "X 7.50  Y 4.60", 10, C["secondary"], mono=True)
            for label, x, y in (("A-01", 4, 3), ("A-02", 11, 3), ("B-01", 4, 8), ("B-03", 18, 8)):
                xx, yy = p(x, y, 1.12)
                d.text(xx, yy, label, 9, "#c6d2d9", anchor="middle", mono=True)
        d.rect(522, 169, 228, 58, "#111c27", 6, "#304052")
        d.icon("map", 536, 182, 16)
        d.text(561, 194, "Warehouse / 室内场景", 12, weight=500)
        d.text(536, 214, "map  ·  分辨率 0.05 m  ·  样例", 10, C["muted"])
        d.badge(1397, 170, 75, "2D 视角" if topdown else "3D 视角")
        d.badge(1483, 170, 94, "示例数据", "warning")
        if topdown:
            d.rect(831, 169, 435, 38, "#203039", 6, "#4a6c77")
            d.icon("pin", 845, 179, 17, C["accent"])
            d.text(873, 193, "设置目标点：单击位置，拖动朝向，Esc 取消", 11.5)
        else:
            d.polygon([(1525, 235), (1551, 222), (1576, 235), (1550, 248)], "#3f515e", "#6c7f8e")
            d.polygon([(1525, 235), (1550, 248), (1550, 273), (1525, 260)], "#263744", "#6c7f8e")
            d.polygon([(1550, 248), (1576, 235), (1576, 260), (1550, 273)], "#314450", "#6c7f8e")
            d.text(1551, 238, "TOP", 8, anchor="middle", mono=True)
        d.rect(1541, 385, 36, 114, "#111c27", 5, "#304052")
        for yy, icon in ((395, "plus"), (433, "minus"), (470, "target")):
            d.icon(icon, 1550, yy, 18)
        d.line(1547, 422, 1571, 422)
        d.line(1547, 459, 1571, 459)
        d.rect(522, 716, 377, 45, "#111c27", 6, "#304052")
        d.circle(538, 732, 3.2, C["blue"])
        d.text(550, 737, "点云", 10, C["secondary"])
        d.line(598, 732, 619, 732, C["orange"], 2.5)
        d.text(628, 737, "全局路径", 10, C["secondary"])
        d.line(697, 732, 720, 732, C["aqua"], 2, stroke_dasharray="4 4")
        d.text(727, 737, "局部路径", 10, C["secondary"])
        d.text(538, 753, "代价", 9, C["muted"])
        d.rect(568, 745, 76, 6, "url(#cost-scale)", 2)
        d.text(653, 753, "低 → 高", 9, C["muted"])
        d.text(791, 753, "未知区域不着色", 9, C["muted"])
        d.line(524, 777, 604, 777, C["secondary"], 1.5)
        d.line(524, 773, 524, 780, C["secondary"], 1.5)
        d.line(604, 773, 604, 780, C["secondary"], 1.5)
        d.text(614, 781, "2 m", 10, C["muted"], mono=True)
        d.text(1049, 780, "示例路径 17.9 m · 坐标系 map", 10, C["muted"], anchor="middle")
        ax, ay = 1533, 750
        for dx, dy, label, color in ((30, 8, "X", "#e48383"), (-21, 15, "Y", "#91c6a5"), (0, -27, "Z", "#78a8e0")):
            d.line(ax, ay, ax+dx, ay+dy, color, 1.6)
            d.text(ax+dx+5, ay+dy+3, label, 9, color, 600)
        d.circle(ax, ay, 3, C["text"])


def topic_panel(d):
    with d.group(id="topic-inspector"):
        d.panel(504, 812, 1092, 224)
        d.icon("braces", 520, 829, 17)
        d.text(547, 844, "话题数据", 13, weight=600)
        d.text(639, 844, "TF 树", 12, C["muted"])
        d.text(707, 844, "事件", 12, C["muted"])
        d.line(520, 859, 606, 859, C["accent"], 2)
        d.line(504, 861, 1596, 861)
        d.badge(808, 826, 102, "24 个话题 · 示例", height=23)
        d.icon("search", 940, 830, 16)
        d.icon("pause", 977, 830, 16)
        d.icon("down", 1562, 830, 16)
        d.line(1030, 862, 1030, 1035)
        d.text(524, 885, "话题名称", 10, C["muted"])
        d.text(700, 885, "消息类型", 10, C["muted"])
        d.text(963, 885, "频率", 10, C["muted"], anchor="end")
        rows = [("/odom", "nav_msgs/Odometry", "20 Hz"), ("/points", "sensor_msgs/PointCloud2", "10 Hz"), ("/map", "nav_msgs/OccupancyGrid", "1 Hz"), ("/plan", "nav_msgs/Path", "5 Hz")]
        for i, (topic, kind, freq) in enumerate(rows):
            y = 900 + i*31
            if i == 0:
                d.rect(512, y-8, 510, 30, "#1a3344", 3)
            d.circle(526, y+7, 2.5, C["accent"] if i == 0 else C["dim"])
            d.text(539, y+12, topic, 11, mono=True)
            d.text(700, y+12, kind, 9, C["secondary"], mono=True)
            d.text(985, y+12, freq, 10, C["secondary"], anchor="end", mono=True)
        d.text(1048, 885, "/odom", 11, weight=600, mono=True)
        d.text(1578, 885, "最新消息 · 示例", 10, C["muted"], anchor="end")
        d.icon("copy", 1515, 828, 16)
        lines = ['{ "header": { "frame_id": "map" },', '  "child_frame_id": "base_link",', '  "pose": { "position": { "x": 11.00, "y": 12.00 },', '            "yaw": 0.5585 },', '  "twist": { "linear_x": 0.00, "angular_z": 0.00 } }']
        for i, text in enumerate(lines):
            d.text(1048, 912+i*23, text, 10.5, C["secondary"], mono=True)
        d.text(1577, 1021, "精简展示 · 原始消息将在接入后查看", 9, C["muted"], anchor="end")


def task_panel(d, topdown):
    with d.group(id="task-panel"):
        d.panel(1608, 92, 296, 944)
        d.icon("route", 1625, 111, 19)
        d.text(1654, 126, "任务控制", 15, weight=600)
        d.icon("panel", 1870, 111, 19)
        d.rect(1624, 148, 264, 35, C["field"], 5, C["border"])
        d.rect(1627, 151, 85, 29, C["raised"], 4)
        for x, label, active in ((1670, "任务", True), (1757, "参数", False), (1844, "历史", False)):
            d.text(x, 171, label, 11.5, C["text"] if active else C["muted"], 500, "middle")
        d.icon("pin", 1628, 204, 17)
        d.text(1654, 219, "导航目标", 13, weight=600)
        d.badge(1831, 201, 55, "草稿", "warning")
        d.text(1628, 246, "参考坐标系", 10.5, C["secondary"])
        d.field(1727, 228, 159, "map", 31, mono=True)
        for x, label, value in ((1628, "X / m", "7.50"), (1717, "Y / m", "4.60"), (1806, "Yaw / °", "-90.0")):
            d.text(x, 283, label, 10, C["muted"], mono=True)
            d.field(x, 294, 80, value, 36, False, True)
        d.text(1628, 351, "地图单击定位，拖动设置朝向", 10.5, C["muted"])
        d.button(1628, 370, 258, "正在选点 · Esc 取消" if topdown else "在地图上选点", "pin", active=True, height=36)
        d.button(1628, 419, 258, "发送目标位姿", "arrow", disabled=True, height=36)
        d.icon("lock", 1628, 466, 13, C["muted"])
        d.text(1648, 477, "等待导航接口契约 · 尚未连接", 10, C["muted"])
        d.line(1628, 496, 1886, 496)
        d.text(1628, 523, "建图与算法", 13, weight=600)
        d.rect(1628, 540, 258, 35, C["field"], 5, C["border"])
        d.rect(1631, 543, 125, 29, C["raised"], 4)
        d.text(1694, 563, "2D 建图", 11.5, anchor="middle")
        d.text(1821, 563, "3D 建图", 11.5, C["muted"], anchor="middle")
        d.text(1628, 600, "SLAM 算法", 10.5, C["secondary"])
        d.text(1885, 600, "示例配置", 9.5, C["muted"], anchor="end")
        d.field(1628, 611, 258, "slam_toolbox", 37, mono=True)
        d.text(1628, 677, "导航算法 / 规划器", 10.5, C["secondary"])
        d.field(1628, 689, 258, "Nav2 · SmacPlanner2D", 37)
        d.button(1628, 745, 124, "开始建图", "play", disabled=True, height=35)
        d.button(1763, 745, 123, "保存地图", "save", disabled=True, height=35)
        d.text(1628, 804, "选择配置不会启动机器人程序", 10, C["muted"])
        d.line(1628, 829, 1886, 829)
        d.text(1628, 858, "任务状态", 12, weight=500)
        d.circle(1756, 891, 17, C["field"], C["border"])
        d.icon("pause", 1748, 883, 16, C["muted"])
        d.text(1756, 929, "无执行中的任务", 11, C["secondary"], anchor="middle")
        d.rect(1628, 951, 258, 63, C["field"], 5, C["border"])
        d.icon("info", 1640, 963, 15)
        d.text(1664, 976, "由后端能力声明开放操作", 10.5, C["secondary"])
        d.text(1640, 998, "建图、导航、地图保存均需程序适配", 10, C["muted"])


def footer(d):
    d.rect(0, 1052, 1920, 28, "#101822")
    d.line(0, 1052, 1920, 1052)
    d.circle(24, 1067, 3, C["warning"])
    d.text(37, 1071, "演示模式 · 未连接真实机器人", 10, C["secondary"])
    d.text(520, 1071, "Fixed frame: map", 10, C["muted"], mono=True)
    d.text(735, 1071, "单位 m / rad · 全部为示例数据", 10, C["muted"])
    d.text(1898, 1071, "产品原型 v0.1  /  1920 × 1080", 10, C["muted"], anchor="end")


def connection_dialog(d):
    with d.group(id="device-dialog"):
        d.rect(0, 0, W, H, "#04080d", opacity=.76)
        x, y, w, h = 486, 180, 948, 720
        d.rect(x+4, y+12, w, h, "#000000", 12, opacity=.35)
        d.panel(x, y, w, h, 12)
        d.rect(x, y, w, 4, C["accent"], 2)
        d.icon("wifi", x+27, y+30, 26, C["accent"])
        d.text(x+70, y+47, "连接机器人", 23, weight=600)
        d.text(x+70, y+72, "发现局域网设备，或手动指定连接地址", 12, C["secondary"])
        d.badge(x+718, y+32, 152, "原型示例 · 未执行扫描", "warning")
        d.icon("cross", x+w-43, y+34, 21)
        d.line(x, y+95, x+w, y+95)
        lx, rx = x+28, x+592
        d.text(lx, y+129, "局域网发现", 14, weight=600)
        d.badge(lx+111, y+111, 98, "3 个示例设备")
        d.field(lx, y+149, 358, "eth0 · 192.0.2.0/24（示例网段）", 36)
        d.button(lx+372, y+149, 151, "扫描局域网", "wifi", disabled=True, height=36)
        d.rect(lx, y+201, 523, 41, "#28271e", 5, "#514a32")
        d.icon("info", lx+13, y+213, 16, C["warning"])
        d.text(lx+40, y+227, "仅展示虚拟设备；未访问你的局域网。", 11, C["secondary"])
        devices = [("Rover-01", "192.0.2.10", "差速移动机器人", "Agent 就绪 · 示例", True), ("Rover-02", "192.0.2.21", "全向移动机器人", "Agent 就绪 · 示例", False), ("DepthCam-01", "192.0.2.40", "深度相机", "未安装 Agent", False)]
        for i, (name, ip, description, state, selected) in enumerate(devices):
            yy = y+260+i*105
            d.rect(lx, yy, 523, 90, "#17303a" if selected else C["field"], 7, "#5ca8a6" if selected else C["border"])
            d.rect(lx+15, yy+18, 47, 47, "#223b47" if selected else C["raised"], 8)
            d.icon("cube" if i < 2 else "camera", lx+27, yy+30, 24, C["accent"] if selected else C["secondary"])
            d.text(lx+78, yy+29, name, 14, weight=600)
            d.text(lx+78, yy+51, ip, 12, C["secondary"], mono=True)
            d.text(lx+78, yy+73, description, 10.5, C["muted"])
            d.badge(lx+362, yy+49, 145, state, "accent" if i < 2 else "neutral")
            d.circle(lx+490, yy+24, 8, C["accent"] if selected else C["field"], C["accent"] if selected else C["dim"])
            if selected:
                d.icon("check", lx+484, yy+18, 12, "#143336")
        d.icon("shield", lx+2, y+591, 16, C["muted"])
        d.text(lx+27, y+605, "发现 IP 不代表可连接；硬件指标需要机器人侧 Agent。", 10.5, C["muted"])
        d.line(x+570, y+112, x+570, y+630)
        d.text(rx, y+129, "手动 IP", 14, weight=600)
        d.text(rx, y+160, "连接地址", 10.5, C["secondary"])
        d.field(rx, y+174, 324, "192.0.2.10", 38, False, True)
        d.text(rx, y+244, "网关端口", 10.5, C["secondary"])
        d.text(rx+172, y+244, "ROS Domain", 10.5, C["secondary"])
        d.field(rx, y+258, 151, "8765", 38, False, True)
        d.field(rx+172, y+258, 152, "0", 38, False, True)
        d.text(rx, y+321, "Domain 范围 0–232，默认 0", 10.5, C["muted"])
        d.text(rx, y+342, "实际 Domain 需由网关建立会话后确认", 10, C["muted"])
        d.button(rx, y+369, 324, "保存地址草稿", "save", height=37)
        d.button(rx, y+420, 324, "连接真实设备", "link", disabled=True, height=37)
        d.rect(rx, y+481, 324, 100, C["field"], 6, C["border"])
        d.icon("lock", rx+14, y+497, 18, C["muted"])
        d.text(rx+42, y+511, "真实连接将在第二阶段接入", 11.5, weight=500)
        d.text(rx+16, y+537, "设备需要部署 Agent 与 ROS 网关，", 10.5, C["secondary"])
        d.text(rx+16, y+559, "浏览器不直接读取远端硬件或扫描网络。", 10.5, C["secondary"])
        d.line(x, y+642, x+w, y+642)
        d.text(lx, y+687, "未连接真实机器人 · 本次仅确认产品交互设计", 10.5, C["muted"])
        d.button(x+w-268, y+663, 92, "取消", height=36)
        d.button(x+w-160, y+663, 132, "选择演示设备", "check", active=True, height=36)


def draw_screen(title, topdown=False, dialog=False):
    d = Drawing(title)
    d.rect(0, 0, W, H, C["bg"])
    hardware(d)
    operator_panel(d)
    layer_panel(d)
    toolbar(d, topdown)
    scene(d, topdown)
    topic_panel(d)
    task_panel(d, topdown)
    footer(d)
    if dialog:
        connection_dialog(d)
    return d.finish()


def rasterize(svg, target):
    import gi
    gi.require_version("Rsvg", "2.0")
    gi.require_foreign("cairo")
    from gi.repository import Rsvg
    import cairo
    handle = Rsvg.Handle.new_from_data(svg.encode("utf-8"))
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    context = cairo.Context(surface)
    viewport = Rsvg.Rectangle()
    viewport.x, viewport.y, viewport.width, viewport.height = 0, 0, W, H
    handle.render_document(context, viewport)
    surface.write_to_png(str(target))
    surface.finish()


def main():
    destination = Path(__file__).resolve().parents[1]
    screens = [("01-workbench-3d", "ROS Console · 3D 工作台原型", False, False), ("02-navigation-2d", "ROS Console · 2D 目标点设置原型", True, False), ("03-device-connection", "ROS Console · 局域网设备连接原型", False, True)]
    for name, title, topdown, dialog in screens:
        svg = draw_screen(title, topdown, dialog)
        vector = destination / (name + ".svg")
        vector.write_text(svg, encoding="utf-8")
        rasterize(svg, destination / (name + ".png"))
        print(f"Rendered {name}: editable SVG + {W} × {H} PNG")


if __name__ == "__main__":
    main()
