"""Validate v2 static product prototypes without installing frontend dependencies."""

from html.parser import HTMLParser
from pathlib import Path
import struct
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
SVG = "{http://www.w3.org/2000/svg}"
SCREENS = (
    ("01-workbench-3d-wide", 1920, 1080),
    ("02-laptop-2d-topics", 1440, 900),
    ("03-teleop-settings", 1920, 1080),
    ("04-device-connection", 1920, 1080),
)


class LocalAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name in ("src", "href") and value and not value.startswith("#"):
                self.paths.append(value)


class PrototypeV2Deliverables(unittest.TestCase):
    def require(self, relpath):
        path = ROOT / relpath
        self.assertTrue(path.is_file(), f"Missing deliverable: {relpath}")
        return path

    def test_v2_plan_and_original_plan_both_exist(self):
        self.require("../ros2-workbench-plan.md")
        v2 = self.require("../ros2-workbench-plan-v2.md").read_text(encoding="utf-8")
        for phrase in ("foxglove_bridge", "mDNS", "画中画", "3D 标定投影", "保存地图", "齿轮"):
            self.assertIn(phrase, v2)

    def test_svg_artboards_and_accessibility(self):
        for name, w, h in SCREENS:
            with self.subTest(screen=name):
                root = ET.parse(self.require(f"{name}.svg")).getroot()
                self.assertEqual(root.tag, SVG + "svg")
                self.assertEqual(root.get("viewBox"), f"0 0 {w} {h}")
                self.assertIsNotNone(root.find(SVG + "title"))
                self.assertIsNotNone(root.find(SVG + "desc"))
                self.assertGreater(len(root.findall(".//" + SVG + "text")), 80)

    def test_png_exports_match_expected_dimensions(self):
        for name, w, h in SCREENS:
            with self.subTest(screen=name):
                data = self.require(f"{name}.png").read_bytes()
                self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
                self.assertEqual(struct.unpack(">II", data[16:24]), (w, h))
                self.assertGreater(len(data), 40000)

    def test_screens_have_no_scripts_or_remote_urls(self):
        for name, _, _ in SCREENS:
            with self.subTest(screen=name):
                root = ET.parse(self.require(f"{name}.svg")).getroot()
                self.assertFalse(root.findall(".//" + SVG + "script"))
                for node in root.iter():
                    for key, value in node.attrib.items():
                        if key.endswith("href"):
                            self.assertTrue(value.startswith("#"), value)
                        self.assertNotIn("url(http", value)

    def test_v2_key_redesign_rules_in_main_screen(self):
        root = ET.parse(self.require("01-workbench-3d-wide.svg")).getroot()
        for gid in ("hardware", "operator", "layers", "scene-toolbar", "viewport", "video-pip", "topic-inspector", "task-panel"):
            self.assertIsNotNone(root.find(f".//*[@id='{gid}']"), f"Missing group #{gid}")

        # "保存地图" must live ONLY in task-panel, NOT duplicated in scene-toolbar
        toolbar_text = " ".join(root.find(".//*[@id='scene-toolbar']").itertext())
        task_text = " ".join(root.find(".//*[@id='task-panel']").itertext())
        self.assertNotIn("保存地图", toolbar_text)
        self.assertIn("保存地图", task_text)

        # Teleop must use U/I/O/J/K/L/M and filter strafe on differential drive
        op_text = " ".join(root.find(".//*[@id='operator']").itertext())
        for token in ("U", "I", "O", "J", "K", "L", "M", "差速底盘", "已过滤"):
            self.assertIn(token, op_text)

        # PiP video separated from calibrated 3D image projection layer
        pip_text = " ".join(root.find(".//*[@id='video-pip']").itertext())
        layer_text = " ".join(root.find(".//*[@id='layers']").itertext())
        self.assertIn("画中画", pip_text)
        self.assertIn("3D投影", layer_text)

    def test_laptop_screen_has_standard_ros2_odom_json(self):
        root = ET.parse(self.require("02-laptop-2d-topics.svg")).getroot()
        topic_text = " ".join(root.find(".//*[@id='topic-inspector']").itertext())
        for token in ("nav_msgs/msg/Odometry", "orientation", "twist", "linear", "angular"):
            self.assertIn(token, topic_text)

    def test_teleop_settings_and_connection_modals(self):
        t_text = " ".join(ET.parse(self.require("03-teleop-settings.svg")).getroot().itertext())
        for token in ("键位绑定", "速度上限设置", "max_vx", "max_vy", "max_ωz", "恢复默认"):
            self.assertIn(token, t_text)

        c_text = " ".join(ET.parse(self.require("04-device-connection.svg")).getroot().itertext())
        for token in ("mDNS", "foxglove_bridge", "rosbridge_suite", "go2rtc", "CompressedImage"):
            self.assertIn(token, c_text)

    def test_gallery_html_assets_exist(self):
        parser = LocalAssets()
        parser.feed(self.require("index.html").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(parser.paths), 12)
        for path in parser.paths:
            self.assertNotIn("://", path)
            self.assertTrue((ROOT / path).is_file(), f"Broken link in gallery: {path}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
