"""Validate the static design deliverables without installing app dependencies."""

from html.parser import HTMLParser
from pathlib import Path
import struct
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
SCREENS = ("01-workbench-3d", "02-navigation-2d", "03-device-connection")
SVG = "{http://www.w3.org/2000/svg}"


class LocalAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name in ("src", "href") and value and not value.startswith("#"):
                self.paths.append(value)


class PrototypeDeliverables(unittest.TestCase):
    def require(self, name):
        path = ROOT / name
        self.assertTrue(path.is_file(), f"Missing deliverable: {name}")
        return path

    def test_development_plan_is_saved(self):
        plan = self.require("../ros2-workbench-plan.md").read_text()
        for phrase in ("三次交付", "rosbridge", "第一次实施顺序", "Sources"):
            self.assertIn(phrase, plan)

    def test_editable_vectors_have_full_hd_artboards(self):
        for name in SCREENS:
            with self.subTest(screen=name):
                root = ET.parse(self.require(name + ".svg")).getroot()
                self.assertEqual(root.tag, SVG + "svg")
                self.assertEqual(root.get("viewBox"), "0 0 1920 1080")
                self.assertGreater(len(root.findall(".//" + SVG + "text")), 90)
                self.assertIsNotNone(root.find(SVG + "title"))
                self.assertIsNotNone(root.find(SVG + "desc"))

    def test_png_exports_are_full_hd(self):
        for name in SCREENS:
            with self.subTest(screen=name):
                data = self.require(name + ".png").read_bytes()
                self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
                self.assertEqual(struct.unpack(">II", data[16:24]), (1920, 1080))
                self.assertGreater(len(data), 50000)

    def test_screens_identify_simulated_data(self):
        for name in SCREENS:
            with self.subTest(screen=name):
                root = ET.parse(self.require(name + ".svg")).getroot()
                text = " ".join(root.itertext())
                self.assertIn("未连接真实机器人", text)
                self.assertIn("原型", text)
                self.assertIn("示例", text)

    def test_primary_screen_covers_requested_panels(self):
        root = ET.parse(self.require(SCREENS[0] + ".svg")).getroot()
        text = " ".join(root.itertext())
        for label in ("ROS Domain", "CPU", "内存", "温度", "键盘遥控", "显示图层", "点云", "代价地图", "规划路径", "图像", "话题数据", "导航目标", "保存地图", "模拟相机"):
            self.assertIn(label, text)
        for group in ("hardware", "operator", "layers", "viewport", "task-panel", "topic-inspector"):
            self.assertIsNotNone(root.find(f".//*[@id='{group}']"))

    def test_svg_has_no_scripts_or_remote_resources(self):
        for name in SCREENS:
            with self.subTest(screen=name):
                root = ET.parse(self.require(name + ".svg")).getroot()
                self.assertFalse(root.findall(".//" + SVG + "script"))
                for node in root.iter():
                    for key, value in node.attrib.items():
                        if key.endswith("href"):
                            self.assertTrue(value.startswith("#"), value)
                        self.assertNotIn("url(http", value)

    def test_gallery_uses_existing_local_assets(self):
        parser = LocalAssets()
        parser.feed(self.require("index.html").read_text())
        self.assertGreaterEqual(len(parser.paths), 7)
        for path in parser.paths:
            self.assertNotIn("://", path)
            self.assertTrue((ROOT / path).is_file(), path)


if __name__ == "__main__":
    unittest.main(verbosity=2)
