"""Map saver regressions. Run with python3 -B -m unittest discover -s tools -p test_map_saver.py."""

import copy
import errno
import hashlib
import http.client
import json
import math
import os
import pickle
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy" / "map-saver"))

import map_saver as api
import pcd_exporter as pcd
import save_worker as worker
import tomogram_builder as tomo
import tomogram_kernels as kernels

try:
    import numpy as np
except ImportError:
    np = None

TOKEN = "0123456789abcdef" * 2
JOB = "abcd" * 8
PREFIX = "/api/map-save"
XYZ = [(0, 0, 0.1), (0.1, 0.1, 0.11), (0.2, 0, 0.12), (0, 0.2, 0.2)]


def fixture():
    config = api.load_config(api.HERE / "map_saver.yaml")
    config["pcd_export"]["strategy_order"] = []
    config["pcd_export"]["pointcloud_topic"]["enabled"] = False
    config["tomogram"].update(python_executable=sys.executable, backend="numpy_cpu",
                              numpy_cpu_enabled=True, build_timeout_sec=15, max_grid_cells=100000)
    return config


def std_request(**kwargs):
    payload = {"clientRequestId": "client-1", "expectedRobotInstanceId": "a2w-01",
               "format": "pickle", "mapName": "map01", "source": "existing_pcd", "overwrite": False}
    return {**payload, **kwargs}


def example_record(request_hash="hash"):
    return {"requestHash": request_hash, "phase": "working", "job": worker.set_status({
        "jobId": JOB, "clientRequestId": "client-1", "format": "pickle", "mapName": "map01",
        "source": "existing_pcd", "scene": "default", "cancelRequested": False, "artifacts": [],
        "startedAt": worker.utc()}, "queued")}


def emit(path, points=XYZ):
    with path.open("wb") as stream:
        pcd.write_binary_pcd(stream, points, len(points), "map")


def compressed_header(encoding, points=1):
    return (f"VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\n"
            f"WIDTH {points}\nHEIGHT 1\nPOINTS {points}\nDATA {encoding}\n").encode()


def wait_for(condition, seconds=12):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        value = condition()
        if value:
            return value
        time.sleep(0.03)
    raise AssertionError("Condition did not become true")


class PcdTests(unittest.TestCase):
    def test_basename(self):
        for name in ["x", "_", "Stairs-A.2_0", "x" * 128]:
            with self.subTest(name=name):
                self.assertTrue(pcd.valid_basename(name))
        for name in ["", "-h", "--help", "-a", "../evil", ".hidden", "a..b", "a/b", "a\\b",
                     "a.PcD", "a.pickle", "a.META.JSON", "a ", "x\n", "楼梯", "x" * 129, None]:
            with self.subTest(name=name):
                self.assertFalse(pcd.valid_basename(name))

    def test_binary_and_ascii_exact_counts(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "map.pcd"
            emit(path)
            good = path.read_bytes()
            result = pcd.validate_pcd(path)
            self.assertEqual(result["pointCount"], len(XYZ))
            self.assertEqual(result["frameId"], "map")
            self.assertEqual(result["sha256"], hashlib.sha256(good).hexdigest())
            if np is not None:
                with path.open("rb") as stream:
                    np.testing.assert_array_equal(pcd.read_xyz(stream, np), np.asarray(XYZ, dtype=np.float32))
            for data in (good[:-1], good + b"\n", good.replace(b"FIELDS x", b"FIELDS r"),
                         good.replace(b"TYPE F F F", b"TYPE I F F"),
                         good.replace(b"POINTS 4", b"POINTS 0")):
                path.write_bytes(data)
                with self.assertRaises(ValueError):
                    pcd.validate_pcd(path)
            header = compressed_header("ascii", 2)
            path.write_bytes(header + b"0 1 2\n3 4 -1e-01\n")
            self.assertEqual(pcd.validate_pcd(path)["pointCount"], 2)
            if np is not None:
                with path.open("rb") as stream:
                    np.testing.assert_array_equal(pcd.read_xyz(stream, np),
                                                  np.array([[0, 1, 2], [3, 4, -0.1]], dtype=np.float32))
            for data in (b"0 1 2", b"0 1 2\n3 4 5 6", b"0 1 2\n3 4 invalid"):
                path.write_bytes(header + data)
                with self.assertRaises(ValueError):
                    pcd.validate_pcd(path)

    def test_lzf_field_major_overlap_and_limit(self):
        self.assertEqual(pcd.lzf_decompress(b"\x00a\xe0\xff\x00", 265), b"a" * 265)
        with self.assertRaisesRegex(ValueError, "back-reference"):
            pcd.lzf_decompress(b"\x20\x01", 3)
        with self.assertRaisesRegex(ValueError, "512 MiB"):
            pcd.lzf_decompress(b"", pcd.LZF_LIMIT + 1)
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "map.pcd"
            raw = struct.pack("<6f", 1, 2, 3, 4, 5, 6)
            encoded = bytes([len(raw) - 1]) + raw
            header = compressed_header("binary_compressed", 2)
            path.write_bytes(header + struct.pack("<II", len(encoded), len(raw)) + encoded)
            self.assertEqual(pcd.validate_pcd(path)["pointCount"], 2)
            if np is not None:
                with path.open("rb") as stream:
                    np.testing.assert_array_equal(pcd.read_xyz(stream, np), [[1, 3, 5], [2, 4, 6]])
            for sizes in ((len(encoded) - 1, len(raw)), (len(encoded), len(raw) + 1)):
                path.write_bytes(header + struct.pack("<II", *sizes) + encoded)
                with self.assertRaises(ValueError):
                    pcd.validate_pcd(path)
            count = pcd.LZF_LIMIT // 12 + 1
            path.write_bytes(compressed_header("binary_compressed", count)
                             + struct.pack("<II", 1, count * 12) + b"\x00")
            with patch.object(pcd, "lzf_decompress", side_effect=AssertionError("allocated before limit")):
                with self.assertRaisesRegex(ValueError, "512 MiB"):
                    pcd.validate_pcd(path)

    def test_cloud_cache_cap_expiry_and_clock_jump(self):
        cache = pcd.CloudCache({"mode": "accumulate", "max_points": 2,
                                "accumulate_window_sec": 5, "voxel_size_m": 1})
        cache.add([(0.1, 0, 0), (0.2, 0, 0), (1, 0, 0)], "map", 12, 1, False)
        self.assertEqual(len(cache.snapshot(1).points), 2)
        cache.add([(2, 0, 0)], "map", 13, 5, False)
        self.assertEqual(cache.snapshot(5).points, ((1, 0, 0), (2, 0, 0)))
        self.assertEqual(cache.snapshot(8).points, ((2, 0, 0),))
        self.assertIsNone(cache.snapshot(11))
        cache.add(XYZ[:1], "map", 22, 12, False)
        cache.add(XYZ[1:2], "map", 19, 13, False)
        self.assertEqual(cache.snapshot(13).points, tuple(XYZ[1:2]))
        cache.add(XYZ[2:3], "odom", 20, 14, False)
        self.assertEqual(cache.snapshot(14).points, tuple(XYZ[2:3]))
        self.assertEqual(cache.snapshot(14).frame_id, "odom")

    def test_single_frame_pointcloud_row_padding_and_transform(self):
        fields = [SimpleNamespace(name=name, offset=offset, datatype=7, count=1)
                  for offset, name in enumerate(["x", "y", "z", "intensity"], start=0)]
        for field in fields:
            field.offset *= 4
        msg = SimpleNamespace(fields=fields, is_bigendian=True, point_step=16, width=1, height=2,
                              row_step=18, data=struct.pack(">4f", 1, 2, 3, 4) + b"\0\0"
                              + struct.pack(">4f", math.nan, 2, 3, 4) + b"\0\0")
        pose = SimpleNamespace(translation=SimpleNamespace(x=2, y=0, z=-1),
                               rotation=SimpleNamespace(x=0, y=0, z=1, w=0))
        points, intensity = pcd.decode_pointcloud(msg, pcd.point_transform(pose))
        cache = pcd.CloudCache({"mode": "single_frame", "max_points": 2,
                                "accumulate_window_sec": 5, "voxel_size_m": 1})
        cache.add(points, "map", 15, 1, intensity)
        snapshot = cache.snapshot(1)
        self.assertEqual(snapshot.points, ((1, -2, 2, 4),))
        self.assertTrue(snapshot.intensity)
        self.assertEqual(snapshot.start_stamp, 15)

    def test_service_provider_type_and_uniqueness(self):
        opts = {"service_name": "/pgo/save_maps", "allowed_owners": ["/robot/pgo_node"]}
        kind = "pgo_interfaces/srv/SaveMaps"
        class Graph:
            nodes = [("pgo_node", "/robot"), ("client", "/")]
            def get_node_names_and_namespaces(self):
                return self.nodes
            def get_service_names_and_types(self):
                return [(opts["service_name"], [kind])]
            def get_service_names_and_types_by_node(self, name, _namespace):
                return self.get_service_names_and_types() if name.startswith("pgo") else []
        graph = Graph()
        self.assertTrue(pcd.unique_service_owner(graph, opts["service_name"], kind, opts["allowed_owners"]))
        graph.nodes.append(("pgo_other", "/robot"))
        self.assertFalse(pcd.unique_service_owner(graph, opts["service_name"], kind, opts["allowed_owners"]))
        graph.nodes[-1] = graph.nodes[0]
        self.assertFalse(pcd.unique_service_owner(graph, opts["service_name"], kind, opts["allowed_owners"]))
        req = pcd.service_request("pgo_save_maps", SimpleNamespace(Request=SimpleNamespace), "/private/export")
        self.assertEqual(vars(req), {"file_path": "/private/export", "save_patches": False})
        rclpy = SimpleNamespace(spin_once=lambda *_args, **_kw: None)
        future = SimpleNamespace(done=lambda: True, result=lambda: SimpleNamespace(
            success=True, message="Map saved to /private/export"))
        pcd.await_response(rclpy, None, future, "/private/export", 1)
        with self.assertRaisesRegex(ValueError, "unexpected path"):
            pcd.await_response(rclpy, None, future, "/other", 1)

    def test_trigger_disabled_or_requires_a_preconfigured_source(self):
        config = fixture()
        self.assertFalse(config["pcd_export"]["trigger_service"]["enabled"])
        config["pcd_export"]["trigger_service"]["enabled"] = True
        with tempfile.TemporaryDirectory() as path:
            file = Path(path) / "invalid.yaml"
            file.write_text(json.dumps(config), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Trigger source"):
                api.load_config(file)


def staircase():
    points = [(i * 0.2 + 0.037, j * 0.2 - 0.064, 0.12 + (i // 3) * 0.24)
              for i in range(11) for j in range(9)]
    points += [(i * 0.2 + 0.037, j * 0.2 - 0.064, 1.28)
               for i in range(3, 11) for j in range(2, 8)]
    return np.asarray(points, dtype=np.float32)


def pct_oracle(points, scene, cost):
    """Scalar translation of the branch order and stencils in the PCT reference."""
    m, t = scene["map"], scene["trav"]
    r, dh = m["resolution"], m["slice_dh"]
    low, high = points.min(axis=0), points.max(axis=0)
    cx, cy = center = (high[:2] + low[:2]) / 2
    first = float(np.float32(m["ground_h"])) + dh
    n = math.ceil(float(high[2] - np.float32(m["ground_h"])) / dh)
    w, h = [math.ceil(float(v) / r) + 4 for v in high[:2] - low[:2]]
    shape = (n, w, h)
    g, c = np.full(shape, -1e6, "f"), np.full(shape, 1e6, "f")
    for x, y, z in points:
        i, j = [int(math.copysign(math.floor(abs(d) + 0.5), d)) + size // 2
                for value, origin, size in ((x, cx, w), (y, cy, h))
                for d in [(float(np.float16(value)) - float(np.float16(origin))) / r]]
        if not (0 <= i < w and 0 <= j < h):
            continue
        for level in range(n):
            if z <= np.float32(first + level * dh):
                g[level, i, j] = max(g[level, i, j], z)
            else:
                c[level, i, j] = min(c[level, i, j], z)

    total, largest, raw = [np.zeros(shape, "f") for _ in range(3)]
    for level, i, j in np.ndindex(shape):
        if 0 < i < w - 1 and 0 < j < h - 1:
            d = g[level, i, j]
            dx = max(np.float32(d - g[level, i + offset, j]) ** np.float32(2) for offset in (-1, 1))
            dy = max(np.float32(d - g[level, i, j + offset]) ** np.float32(2) for offset in (-1, 1))
            total[level, i, j], largest[level, i, j] = dx + dy, max(dx, dy)

    def neighbors(i, j, radius):
        for dy in range(-radius, radius + 1):
            for dx in range(-radius, radius + 1):
                if 0 <= i + dx < w and 0 <= j + dy < h:
                    yield i + dx, j + dy, math.hypot(dx, dy)

    stand = (cost["standing_slope_factor"] * r * math.tan(t["slope_max"])) ** 2
    cross = t["step_max"] ** 2
    rad = t["kernel_size"] // 2
    threshold = int(t["standable_ratio"] * (2 * rad + 1) ** 2) - 1
    barrier = t["cost_barrier"]
    for level, i, j in np.ndindex(shape):
        gap = float(c[level, i, j] - g[level, i, j])
        grad, steepest = float(total[level, i, j]), float(largest[level, i, j])
        value = np.float32(max(0, cost["clearance_weight"] * (t["interval_free"] - gap)))
        if gap < t["interval_min"]:
            value = barrier
        elif grad <= stand:
            value = float(value) + cost["slope_weight"] * grad / stand
        elif steepest <= cross and sum(float(total[level, x, y]) < stand
                                       for x, y, _ in neighbors(i, j, rad)) >= threshold:
            value = float(value) + cost["step_weight"] * steepest / cross
        else:
            value = barrier
        raw[level, i, j] = value

    margin, expansion = t["safe_margin"], t["inflation"]
    rad = int((margin + expansion) / r)
    adjusted = raw.copy()
    for level, i, j in np.ndindex(shape):
        if float(raw[level, i, j]) < barrier - 0.001:
            distance = min((d for x, y, d in neighbors(i, j, rad)
                            if float(raw[level, x, y]) >= barrier - 0.001), default=1e6)
            fraction = np.float32(distance) / np.float32(cost["distance_influence_factor"] * margin / r)
            adjusted[level, i, j] = max(np.float32(0.001), raw[level, i, j] - raw[level, i, j] * fraction)
    out = np.zeros_like(raw)
    for level, i, j in np.ndindex(shape):
        out[level, i, j] = max(adjusted[level, x, y] * np.float32(
            min(1, max(0, 1 - (d * r - expansion) / (margin + r)))) for x, y, d in neighbors(i, j, rad))
    if m["keep_all_slices"]:
        kept = list(range(n))
    else:
        kept = [0]
        if n > 1:
            middle = 1
            while middle < n - 2:
                if any((g[middle, i, j] > g[kept[-1], i, j] or out[kept[-1], i, j] > out[middle, i, j])
                       and g[middle + 1, i, j] > g[middle, i, j] and out[middle, i, j] < barrier
                       for i in range(w) for j in range(h)):
                    kept.append(middle)
                middle += 1
            kept.append(middle)
    out = out[kept]
    gx, gy = np.zeros_like(out), np.zeros_like(out)
    gx[:, 1:-1, :] = out[:, 2:, :] - out[:, :-2, :]
    gy[:, :, 1:-1] = out[:, :, 2:] - out[:, :, :-2]
    return np.stack([out, gx, gy, np.where(g[kept] > -1e6, g[kept], np.nan),
                     np.where(c[kept] < 1e6, c[kept], np.nan)]).astype("e"), kept, center, first


@unittest.skipIf(np is None, "NumPy is required for the CPU tomogram")
class TomogramTests(unittest.TestCase):
    def test_standalone_builder_protocol_and_same_source_metadata(self):
        config = fixture()["tomogram"]
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            source = root / "map01.pcd"
            output = root / "map01.pickle"
            metadata = root / "map01.meta.json"
            emit(source)
            proc = subprocess.run(
                [sys.executable, "-B", str(api.HERE / "tomogram_builder.py"), "--pcd", str(source),
                 "--output", str(output), "--scene", "default", "--metadata", str(metadata),
                 "--frame-id", "map", "--source-pcd", source.name],
                input=json.dumps(config), capture_output=True, text=True, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            result = json.loads(proc.stdout)
            raw = output.read_bytes()
            self.assertEqual(raw[:2], bytes((0x80, pickle.HIGHEST_PROTOCOL)))
            record = pickle.loads(raw)
            self.assertEqual(record["data"].dtype, np.dtype("float16"))
            self.assertEqual(result["resolution"], 0.10)
            self.assertEqual(result["sliceCount"], record["data"].shape[1])
            self.assertEqual(result["sizeBytes"], len(raw))
            self.assertEqual(result["sha256"], hashlib.sha256(raw).hexdigest())
            self.assertEqual(json.loads(metadata.read_text()), {
                "schema_version": 1, "frame_id": "map", "source_pcd": source.name,
                "source_pcd_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "tomogram_sha256": result["sha256"]})

    def test_staircase_matches_scalar_pct_reference(self):
        config = fixture()["tomogram"]
        points = staircase()
        for keep in (True, False):
            scene = copy.deepcopy(config["scenes"]["default"])
            scene["map"].update(keep_all_slices=keep, resolution=0.20, slice_dh=0.14)
            expected, indices, center, first = pct_oracle(points, scene, config["cost"])
            record, actual_indices = tomo.build_tomogram(points, scene, config["cost"], 100000, np)
            self.assertEqual(actual_indices, indices)
            np.testing.assert_array_equal(record["data"], expected)
            np.testing.assert_array_equal(record["center"], center)
            self.assertEqual(record["resolution"], 0.20)
            self.assertEqual(record["slice_h0"], first)
            self.assertEqual(record["slice_dh"], 0.14)
            self.assertTrue(np.isnan(record["data"][3:]).any())
            self.assertTrue(np.any(record["data"][1:3] != 0))

    def test_grid_guard_valid_cost_and_hole_mask(self):
        config = fixture()["tomogram"]
        with patch.object(tomo, "project", side_effect=AssertionError("allocation before limit")):
            with self.assertRaisesRegex(ValueError, "max_grid_cells"):
                tomo.build_tomogram(staircase(), config["scenes"]["default"], config["cost"], 1, np)
        g = np.full((1, 5, 5), -1e6, "f")
        g[0, 1:4, 1:4] = 1
        g[0, 2, 2] = -1e6
        painted = kernels.inpaint(np, g, 2)
        self.assertEqual(painted[0, 2, 2], 1)
        self.assertEqual(painted[0, 0, 0], -1e6)
        data = np.full((5, 1, 2, 2), np.nan, "e")
        record = {"data": data, "center": np.array([0, 0], "f"), "resolution": 0.1,
                  "slice_h0": 0.3, "slice_dh": 0.2}
        data[3, 0, 0, 0] = 0
        data[0, 0, 0, 1] = 1
        for invalid in (np.nan, np.inf, -np.inf):
            data[0, 0, 0, 0] = invalid
            with self.assertRaisesRegex(ValueError, "finite cost"):
                tomo.validate_tomogram(record)
        data[0, 0, 0, 0] = 2
        tomo.validate_tomogram(record)

    def test_cupy_matches_cpu(self):
        config = fixture()["tomogram"]
        config["backend"] = "cupy"
        try:
            _, xp = tomo.select_backend(config)
        except tomo.BackendUnavailable as exc:
            self.skipTest(str(exc))
        scene = copy.deepcopy(config["scenes"]["Stair"])
        scene["map"]["fill_holes"] = True
        args = (staircase(), scene, config["cost"], config["max_grid_cells"])
        expected, layers = tomo.build_tomogram(*args, np)
        actual, gpu_layers = tomo.build_tomogram(*args, xp, gpu=True)
        self.assertEqual(gpu_layers, layers)
        np.testing.assert_array_equal(expected["data"], actual["data"])


@unittest.skipUnless(os.name == "posix", "Requires Linux dir_fd, flock and process groups")
class StorageTests(unittest.TestCase):
    def setUp(self):
        self.resources = ExitStack()
        self.addCleanup(self.resources.close)
        root = Path(self.resources.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.config = fixture()
        self.config["storage"] = {**self.config["storage"],
                                  **{f"{key}_dir": str(root / key) for key in ("pcd", "pickle", "state")}}
        self.storage = worker.Storage(self.config["storage"], self.resources)
        self.root = root

    def prepare(self, overwrite=True, write_meta_json=True):
        self.config["storage"]["write_meta_json"] = write_meta_json
        request = api.normalize_request(std_request(overwrite=overwrite, source="live_mapping"),
                                        self.config)
        regular = [("pcd", "map01.pcd", "pcd"), ("pickle", "map01.pickle", "pickle"),
                   ("pickle", "map01.meta.json", "metadata")]
        for folder, filename, _ in regular:
            if overwrite:
                (self.root / folder / filename).write_bytes(("old-" + filename).encode())
        plan = worker.target_plan(request, self.storage)
        for folder, filename, kind in plan:
            with self.storage.stage(folder, JOB, create=True) as stage:
                if kind:
                    worker.copy_file(self.file_bytes(("new-" + filename).encode()), stage, filename)
            if overwrite:
                info = (self.root / folder / filename).stat()
                request["expectedConflictVersions"][filename] = f"{info.st_size}:{info.st_mtime_ns}"
        record = example_record()
        result = {**record, "job": worker.set_status(dict(record["job"]), "succeeded")}
        return request, record, plan, result

    def file_bytes(self, data):
        stream = self.resources.enter_context(tempfile.TemporaryFile())
        stream.write(data)
        stream.seek(0)
        return stream

    def test_link_publication_and_overwrite_removes_stale_metadata(self):
        request, record, plan, result = self.prepare(overwrite=False)
        worker.commit(self.storage, request, record, plan, result)
        worker.finish(self.storage, result, None)
        for folder, name, _ in plan:
            self.assertEqual((self.root / folder / name).read_bytes(), ("new-" + name).encode())
        request, record, plan, result = self.prepare(write_meta_json=False)
        worker.commit(self.storage, request, record, plan, result)
        worker.finish(self.storage, result, None)
        self.assertFalse((self.root / "pickle/map01.meta.json").exists())

    def test_rollback_each_publication_step_and_independent_backup(self):
        for stop_after in (1, 2, 3):
            with self.subTest(stop_after=stop_after):
                request, record, plan, result = self.prepare()
                calls = []

                def inject(target, staged, name, overwrite, entry):
                    backup = worker.regular_stat(staged, "old-" + name)
                    original = worker.regular_stat(target, name)
                    self.assertNotEqual(backup.st_ino, original.st_ino)
                    worker_publish(target, staged, name, overwrite, entry)
                    calls.append(name)
                    if len(calls) == stop_after:
                        # Simulate the published inode changing before rollback.
                        with os.fdopen(os.open(name, os.O_WRONLY, dir_fd=target), "wb") as stream:
                            stream.write(b"changed")
                        raise OSError(errno.EIO, "forced publication failure")

                worker_publish = worker.publish_file
                with patch.object(worker, "publish_file", side_effect=inject):
                    with self.assertRaisesRegex(OSError, "forced publication failure"):
                        worker.commit(self.storage, request, record, plan, result)
                for folder, name, _ in plan:
                    self.assertEqual((self.root / folder / name).read_bytes(), ("old-" + name).encode())
                worker.cleanup_stages(self.storage, JOB)

    def test_recover_interrupted_commit_and_preserve_unresolved_ros_stage(self):
        request, record, plan, result = self.prepare()
        worker.durable_json(self.storage.state, "inflight.json", record)
        worker_publish = worker.publish_file

        def interrupted(*args):
            worker_publish(*args)
            raise OSError("simulated crash during publication")

        with patch.object(worker, "publish_file", side_effect=interrupted), \
                patch.object(worker, "rollback", side_effect=OSError("worker terminated")):
            with self.assertRaisesRegex(OSError, "worker terminated"):
                worker.commit(self.storage, request, record, plan, result)
        worker.recover(self.storage)
        worker.recover(self.storage)
        for folder, name, _ in plan:
            self.assertEqual((self.root / folder / name).read_bytes(), ("old-" + name).encode())
        history = worker.load_json(self.storage.state, "history.json")
        self.assertEqual(history[0]["job"]["error"]["code"], "WORKER_INTERRUPTED")
        record["phase"] = "ros_invoked"
        with self.storage.stage("pcd", JOB, create=True):
            pass
        worker.unlink(self.storage.state, "history.json")
        worker.durable_json(self.storage.state, "inflight.json", record)
        worker.recover(self.storage)
        recovered, = worker.load_json(self.storage.state, "history.json")
        self.assertEqual(recovered["job"]["status"], "indeterminate")
        self.assertTrue((self.root / "pcd" / ".map_save_stage" / JOB).is_dir())

    def test_single_fd_source_replacement_detected_even_at_same_size_and_mtime(self):
        pcd_path = self.root / "pcd/map01.pcd"
        emit(pcd_path)
        with pcd.open_regular(self.storage.dirs["pcd"], pcd_path.name) as source, \
                self.storage.stage("pcd", JOB, create=True) as staged:
            info, original = worker.offline_copy(self.storage, pcd_path.name, source, staged)
            replacement = pcd_path.with_name("other.pcd")
            replacement.write_bytes(pcd_path.read_bytes())
            os.utime(replacement, ns=(pcd_path.stat().st_atime_ns, pcd_path.stat().st_mtime_ns))
            os.replace(replacement, pcd_path)
            self.assertEqual(info["sha256"], pcd.digest(source))
            with self.assertRaises(worker.JobError) as changed:
                worker.same_source(self.storage, pcd_path.name, source, original, info["sha256"])
            self.assertEqual(changed.exception.error["code"], "SOURCE_PCD_CHANGED")

    def test_conflict_versions_and_symlink_destinations(self):
        request, _, plan, _ = self.prepare()
        self.assertEqual(len(worker.check_conflicts(self.storage, plan, request)), 3)
        target = self.root / "pcd/map01.pcd"
        target.write_bytes(b"newer")
        with self.assertRaises(worker.JobError) as changed:
            worker.check_conflicts(self.storage, plan, request)
        self.assertEqual(changed.exception.error["code"], "CONFLICT_VERSION_CHANGED")
        target.unlink()
        referent = self.root / "original.pcd"
        referent.write_bytes(b"must stay")
        target.symlink_to(referent)
        with self.assertRaisesRegex(ValueError, "regular file"):
            worker.check_conflicts(self.storage, plan, request)
        with self.assertRaises(OSError):
            pcd.open_regular(self.storage.dirs["pcd"], target.name)
        self.assertEqual(referent.read_bytes(), b"must stay")
        link = self.root / "link"
        link.symlink_to(self.root / "pcd", target_is_directory=True)
        with self.assertRaises(OSError), worker.absolute_dir(str(link)):
            self.fail("Symlink directory was opened")

    def test_lock_nonblocking_and_cancel_gate(self):
        with worker.lock_file(self.storage.state, "map_saver.lock", nonblocking=True):
            with self.assertRaises(worker.JobError) as busy, \
                    worker.lock_file(self.storage.state, "map_saver.lock", nonblocking=True):
                self.fail("Second writer acquired lock")
        self.assertEqual(busy.exception.error["code"], "LOCK_BUSY")
        record = example_record()
        worker.update_state(self.storage.state, record, None)
        accepted = worker.request_cancel(self.storage.state, JOB)
        self.assertTrue(accepted["cancelRequested"])
        with self.assertRaises(worker.JobError) as cancelled:
            worker.update_state(self.storage.state, record, None, "committing", "committing", [False])
        self.assertEqual(cancelled.exception.error["code"], "CANCELLED")
        record = example_record()
        worker.unlink(self.storage.state, "inflight.json")
        worker.update_state(self.storage.state, record, None, "committing", "committing", [False])
        with self.assertRaises(worker.JobError):
            worker.request_cancel(self.storage.state, JOB)


class RunningServer:
    def __init__(self, stack, coordinator):
        self.server = stack.enter_context(api.Server(("127.0.0.1", 0), TOKEN.encode(), coordinator))
        self.port = self.server.server_port
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        stack.callback(thread.join)
        stack.callback(self.server.shutdown)

    def request(self, method, route, payload=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=6)
        try:
            body = json.dumps(payload) if payload is not None else None
            conn.request(method, PREFIX + route, body, {"X-Map-Save-Token": TOKEN,
                         "Content-Type": "application/json"})
            res = conn.getresponse()
            return res.status, json.loads(res.read())
        finally:
            conn.close()

    def raw(self, lines, body=b"", path="/jobs"):
        request = (f"POST {PREFIX}{path} HTTP/1.1\r\nHost: localhost\r\n" + "\r\n".join(lines)
                   + "\r\n\r\n").encode() + body
        with socket.create_connection(("127.0.0.1", self.port), timeout=6) as stream:
            stream.sendall(request)
            res = http.client.HTTPResponse(stream)
            res.begin()
            return res.status, json.loads(res.read())


class HttpHeaderTests(unittest.TestCase):
    def test_request_normalization_and_http_idempotency(self):
        coordinator = api.Coordinator.__new__(api.Coordinator)
        coordinator.config = fixture()
        coordinator.admission = threading.Lock()
        coordinator.recovering = False
        coordinator.recovery_error = None
        coordinator.worker = None
        coordinator.tomo = {"available": True}
        coordinator.observer = SimpleNamespace(ready=())
        accepted_jobs = []
        coordinator.records = lambda: (None, accepted_jobs)
        coordinator.start_worker = lambda spec: accepted_jobs.append(spec)
        with ExitStack() as stack:
            srv = RunningServer(stack, coordinator)
            self.assertEqual(srv.request("POST", "/jobs", std_request(expectedRobotInstanceId="other"))[1]["code"],
                             "ROBOT_MISMATCH")
            first_status, job = srv.request("POST", "/jobs", std_request())
            self.assertEqual(first_status, 202)
            same_status, same = srv.request("POST", "/jobs", std_request(scene="default",
                                                                      allowOverwriteNodeSource=False))
            self.assertEqual((same_status, same["jobId"]), (202, job["jobId"]))
            status, result = srv.request("POST", "/jobs", std_request(mapName="new"))
            self.assertEqual((status, result["code"]), (409, "IDEMPOTENCY_CONFLICT"))
            self.assertEqual(len(accepted_jobs), 1)
            worker.set_status(accepted_jobs[0]["job"], "failed", error={"code": "TEST", "message": "fixture"})
            status, result = srv.request("POST", "/jobs/" + job["jobId"] + "/cancel", {})
            self.assertEqual((status, result["code"]), (409, "CANCEL_NOT_ALLOWED"))

    def test_token_startup_requirements(self):
        for token in (None, "", "x" * 31, TOKEN + "\n"):
            with self.assertRaises(ValueError):
                api.validate_token(token)
        self.assertEqual(api.validate_token("你" * 11), ("你" * 11).encode())

    def test_token_ambiguous_headers_and_streaming_limit(self):
        with ExitStack() as stack:
            srv = RunningServer(stack, SimpleNamespace(submit=lambda payload: payload))
            ct = "Content-Type: application/json"
            token = "X-Map-Save-Token: " + TOKEN
            for value in ("", "wrong"):
                status, _ = srv.raw([ct, "X-Map-Save-Token: " + value, "Content-Length: 2"], b"{}")
                self.assertEqual(status, 403)
            for extra in (ct, token, "Content-Length: 2", "Transfer-Encoding: chunked"):
                status, response = srv.raw([ct, token, "Content-Length: 2", extra], b"{}")
                self.assertEqual((status, response["code"]), (400, "AMBIGUOUS_HEADERS"))
            headers = [ct, token, "Transfer-Encoding: chunked"]
            self.assertEqual(srv.raw(headers, b"1\r\n{\r\n1\r\n}\r\n0\r\n\r\n"), (202, {}))
            for status, error in (srv.raw([ct, token, "Content-Length: 4097"]),
                                  srv.raw(headers, b"1000\r\n" + b" " * 4096 + b"\r\n1\r\n")):
                self.assertEqual((status, error["code"]), (413, "BODY_TOO_LARGE"))
            self.assertEqual(srv.raw([ct, token, "Content-Length: 13"], b'{"x":1,"x":2}')[0], 400)
            self.assertEqual(srv.raw([token, "Content-Type: application/jsonx",
                                      "Content-Length: 2"], b"{}")[0], 403)

    def test_connection_limit_and_response_bound(self):
        with ExitStack() as stack:
            srv = RunningServer(stack, SimpleNamespace(status=lambda: {"p": "a" * 65536}))
            self.assertEqual(srv.request("GET", "/status")[1]["code"], "RESPONSE_TOO_LARGE")
            for _ in range(8):
                stream = stack.enter_context(socket.create_connection(("127.0.0.1", srv.port), timeout=2))
                stream.sendall(b"GET /")
            wait_for(lambda: srv.server.slots._value == 0)
            self.assertEqual(srv.request("GET", "/status")[0], 503)


@unittest.skipUnless(os.name == "posix" and np is not None, "Requires Linux and NumPy")
class HttpJobTests(unittest.TestCase):
    def test_offline_job_persistence_idempotency_conflict_versions_and_cancel_status(self):
        with ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
            config = fixture()
            config["storage"].update({f"{key}_dir": str(root / key) for key in ("pcd", "pickle", "state")})
            coordinator = api.Coordinator(config, stack)
            stack.callback(coordinator.close)
            srv = RunningServer(stack, coordinator)
            def ready():
                status, data = srv.request("GET", "/status")
                return status == 200 and data["tomogram"]["available"] and not coordinator.recovering
            wait_for(ready)
            emit(root / "pcd/map01.pcd")
            status, error = srv.request("POST", "/jobs", std_request(expectedRobotInstanceId="wrong"))
            self.assertEqual((status, error["code"]), (409, "ROBOT_MISMATCH"))
            status, error = srv.request("POST", "/jobs", std_request(mapName="missing"))
            self.assertEqual((status, error["code"]), (409, "EXISTING_PCD_NOT_FOUND"))
            wait_for(lambda: coordinator.worker is None)
            status, accepted = srv.request("POST", "/jobs", std_request())
            self.assertEqual(status, 202)
            location = "/jobs/" + accepted["jobId"]
            status, again = srv.request("POST", "/jobs", std_request(scene="default"))
            self.assertEqual((status, again["jobId"]), (202, accepted["jobId"]))
            status, error = srv.request("POST", "/jobs", std_request(mapName="different"))
            self.assertEqual((status, error["code"]), (409, "IDEMPOTENCY_CONFLICT"))

            def terminal():
                status, job = srv.request("GET", location)
                return job if status == 200 and job["status"] in worker.TERMINAL else None

            done = wait_for(terminal)
            self.assertEqual(done["status"], "succeeded", done)
            self.assertEqual([item["kind"] for item in done["artifacts"]], ["pickle", "metadata"])
            save_path = root / "pickle/map01.pickle"
            with save_path.open("rb") as stream:
                tomo.validate_tomogram(pickle.load(stream))
            metadata = json.loads((root / "pickle/map01.meta.json").read_text())
            self.assertEqual(metadata["tomogram_sha256"], hashlib.sha256(save_path.read_bytes()).hexdigest())
            self.assertEqual(metadata["source_pcd_sha256"], hashlib.sha256((root / "pcd/map01.pcd").read_bytes()).hexdigest())
            self.assertEqual(srv.request("POST", location + "/cancel", {})[0], 409)
            wait_for(lambda: coordinator.worker is None)
            status, conflict = srv.request("POST", "/jobs", std_request(clientRequestId="client-2"))
            self.assertEqual((status, conflict["code"]), (409, "FILE_EXISTS"))
            self.assertEqual(len(conflict["conflicts"]), 2)
            wait_for(lambda: coordinator.worker is None)
            save_path.write_bytes(b"replacement")
            payload = std_request(clientRequestId="client-3", overwrite=True,
                                  expectedConflictVersions={item["relativePath"]: item["versionToken"]
                                                            for item in conflict["conflicts"]})
            status, error = srv.request("POST", "/jobs", payload)
            self.assertEqual((status, error["code"]), (409, "CONFLICT_VERSION_CHANGED"))
            wait_for(lambda: coordinator.worker is None)
            self.assertEqual(srv.request("GET", "/status")[1]["recentJobs"][0]["jobId"], accepted["jobId"])
            record = example_record()
            worker.durable_json(coordinator.state, "inflight.json", record)
            status, result = srv.request("POST", f"/jobs/{JOB}/cancel", {})
            self.assertEqual(status, 200)
            self.assertTrue(result["cancelRequested"])
            record["job"]["status"] = "committing"
            worker.durable_json(coordinator.state, "inflight.json", record)
            self.assertEqual(srv.request("POST", f"/jobs/{JOB}/cancel", {})[0], 409)

    def test_ros_observer_missing_tf_and_single_frame(self):
        try:
            import rclpy
            from sensor_msgs.msg import PointCloud2, PointField
        except ImportError:
            self.skipTest("ROS 2 PointCloud2 support is unavailable")
        config = fixture()
        config["ros"]["use_sim_time"] = True
        config["pcd_export"]["strategy_order"] = ["pointcloud_topic"]
        details = config["pcd_export"]["pointcloud_topic"]
        details.update(enabled=True, mode="single_frame", target_frame="map", topic_name="/map_saver_test_cloud")
        with ExitStack() as stack:
            stack.enter_context(patch.dict(os.environ, {"ROS_LOCALHOST_ONLY": "1", "ROS_DOMAIN_ID": "211"}))
            observer = api.Observer(config)
            stack.callback(observer.thread.join, 3)
            stack.callback(observer.stop.set)
            context = rclpy.Context()
            rclpy.init(args=[], context=context)
            stack.callback(context.try_shutdown)
            node = rclpy.create_node("map_saver_synthetic_cloud", context=context)
            stack.callback(node.destroy_node)
            publisher = node.create_publisher(PointCloud2, details["topic_name"], 1)
            wait_for(publisher.get_subscription_count)
            def send(frame):
                msg = PointCloud2(height=1, width=1, point_step=12, row_step=12,
                                  fields=[PointField(name=name, offset=off, datatype=PointField.FLOAT32,
                                                     count=1) for name, off in (("x", 0), ("y", 4), ("z", 8))],
                                  data=struct.pack("<3f", 1, 2, 3))
                msg.header.frame_id = frame
                msg.header.stamp.sec = 5
                publisher.publish(msg)
            send("frame_without_tf")
            wait_for(lambda: observer.problem)
            self.assertIsNone(observer.snapshot())
            send("map")
            wait_for(lambda: observer.capability()["ready"])
            self.assertEqual(observer.snapshot().points, ((1, 2, 3),))


if __name__ == "__main__":
    unittest.main()
