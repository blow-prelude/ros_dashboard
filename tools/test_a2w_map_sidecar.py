import http.client
import io
import json
import os
from pathlib import Path
import pickle
import subprocess
import sys
import tempfile
import threading
import unittest

import numpy as np

import a2w_map_sidecar as sidecar


class MapSidecarTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.workspace = Path(workspace.name)
        (self.workspace / "maps").mkdir()
        (self.workspace / "data/tomogram").mkdir(parents=True)

    def test_fixed_directories_reject_traversal_and_escaping_symlinks(self):
        outside = self.workspace / "other.pcd"
        outside.touch()
        (self.workspace / "maps/alias.pcd").symlink_to(outside)
        for name in ("../other", "alias", "other/absolute", "two..dots"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                sidecar.map_path(self.workspace, "pcd", name)

    def test_tomogram_filters_unknown_costs_and_keeps_contiguous_slices(self):
        grid = np.zeros((4, 2, 1, 2), dtype="float32")
        grid[3] = [[[1, 2]], [[3, 4]]]
        grid[0] = [[[0, np.nan]], [[20, 50]]]
        source = io.BytesIO(pickle.dumps({"data": grid, "center": [4, 5], "resolution": 0.1}))
        points, total, meta = sidecar.read_tomogram(source, 1000, pickle.Unpickler)
        self.assertEqual(total, 4)
        self.assertEqual(points.dtype.str, "<f4")
        self.assertEqual(points[:, 3].tolist(), [0, 20, 50])
        self.assertEqual(meta["slices"], [
            {"index": 0, "start": 0, "count": 1, "heightRange": [1.0, 1.0]},
            {"index": 1, "start": 1, "count": 2, "heightRange": [3.0, 4.0]},
        ])

    def make_local_assets(self):
        reader_workspace = Path(__file__).resolve().parents[2] / "unitree_A2w_nav"
        if not (reader_workspace / "tools/lan_map_viewer.py").is_file():
            self.skipTest("需要同级 unitree_A2w_nav 地图读取器")
        (self.workspace / "tomogram").mkdir()
        (self.workspace / "maps/survey.pcd").write_bytes(
            b"FIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\nHEIGHT 1\n"
            b"POINTS 1\nDATA binary\n" + np.array([1, 2, 3], dtype="<f4").tobytes()
        )
        (self.workspace / "tomogram/survey_pct.pickle").write_bytes(pickle.dumps({
            "data": np.zeros((4, 1, 1, 1), dtype="<f4"), "center": [0, 0], "resolution": 0.1,
        }))
        return reader_workspace

    def test_local_snapshot_uses_dedicated_paths_and_hashes_original_bytes(self):
        reader_workspace = self.make_local_assets()
        reader = sidecar.load_reader(reader_workspace)
        metadata, binaries = sidecar.build_snapshot(reader_workspace, reader, "survey", "survey_pct", 1000,
                                                    map_root=self.workspace)
        self.assertEqual(len(binaries["/api/a2w/map/pcd"]), 16)
        self.assertEqual(metadata["mapContract"]["assets"]["pcd"]["size"],
                         (self.workspace / "maps/survey.pcd").stat().st_size)
        self.assertEqual(metadata["mapContract"]["assets"]["tomogram"]["name"], "survey_pct.pickle")
        self.assertNotEqual(metadata["mapContract"]["mapId"], metadata["version"])

    def test_local_sidecar_fails_startup_when_robot_refuses_verification(self):
        reader_workspace = self.make_local_assets()
        fake_ssh = self.workspace / "ssh"
        fake_ssh.write_text("#!/bin/sh\ncat > \"$TEST_CONTRACT\"\necho \"test robot rejected map\" >&2\nexit 1\n")
        fake_ssh.chmod(0o700)
        submitted = self.workspace / "submitted.json"
        script = Path(sidecar.__file__)
        result = subprocess.run([
            sys.executable, "-B", str(script), "--ws", str(reader_workspace), "--map-root", str(self.workspace),
            "--pcd", "survey", "--tomogram", "survey_pct", "--robot", "test-robot", "--robot-ws", "/test/robot",
        ], env={**os.environ, "PATH": str(self.workspace) + os.pathsep + os.environ["PATH"],
                "TEST_CONTRACT": str(submitted)}, text=True, capture_output=True, timeout=5, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("test robot rejected map", result.stderr)
        self.assertIn("地图服务启动失败", result.stderr)
        self.assertNotIn("A2W 地图服务 127.0.0.1:", result.stdout)
        raw = submitted.read_bytes()
        self.assertLess(len(raw), 4096)
        self.assertEqual(json.loads(raw)["assets"]["pcd"]["name"], "survey.pcd")

    def test_http_only_exposes_configured_assets_with_snapshot_version(self):
        pcd = self.workspace / "maps/survey.pcd"
        pcd.write_bytes(
            b"VERSION .7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 1\n"
            b"HEIGHT 1\nPOINTS 1\nDATA binary\n" + np.array([1, 2, 3], dtype="<f4").tobytes()
        )
        reader_workspace = Path(__file__).resolve().parents[2] / "unitree_A2w_nav"
        if not (reader_workspace / "tools/lan_map_viewer.py").is_file():
            self.skipTest("需要同级 unitree_A2w_nav 地图读取器")
        reader = sidecar.load_reader(reader_workspace)
        snapshot = sidecar.build_snapshot(self.workspace, reader, "survey", None, 1000)
        with sidecar.ThreadingHTTPServer(("127.0.0.1", 0), sidecar.make_handler(snapshot)) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                connection = http.client.HTTPConnection(*server.server_address, timeout=2)
                self.addCleanup(connection.close)

                connection.request("GET", "/api/a2w/map")
                response = connection.getresponse()
                manifest = json.loads(response.read())
                self.assertEqual(response.status, 200)
                self.assertEqual(manifest["pcd"]["scalarKind"], "height")
                self.assertIsNone(manifest["tomogram"])

                connection.request("GET", "/api/a2w/map/pcd")
                response = connection.getresponse()
                self.assertEqual(response.getheader("X-A2W-Map-Version"), manifest["version"])
                self.assertEqual(np.frombuffer(response.read(), dtype="<f4").tolist(), [1, 2, 3, 3])

                for method, url, status in (
                    ("GET", "/api/a2w/map/tomogram", 404),
                    ("GET", "/api/a2w/map/pcd?name=other", 404),
                    ("POST", "/api/a2w/map/pcd", 405),
                ):
                    connection.request(method, url)
                    response = connection.getresponse()
                    response.read()
                    self.assertEqual(response.status, status)
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
