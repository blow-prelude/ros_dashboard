#!/usr/bin/env python3
"""Serve the operator-configured A2W map snapshot through a local gateway."""

import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import module_from_spec, spec_from_file_location
import json
import math
from pathlib import Path
import pickle
import struct
import subprocess
import sys

import numpy as np


# Keep the contract helper deployable on the robot without NumPy or the console source tree.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/a2w"))
from a2w_map_contract import (
    ASSETS, MAX_INPUT_BYTES, contract_bytes, file_signature, fingerprint, make_contract,
    map_path, remote_command, require_unchanged, valid_map_name,
)


MAP_PATH = "/api/a2w/map"
MAX_TOMOGRAM_BYTES = 256 * 1024 * 1024
MAX_TOMOGRAM_SLICES = 4096


def load_reader(workspace):
    reader = workspace / "tools/lan_map_viewer.py"
    spec = spec_from_file_location("a2w_lan_map_viewer", reader)
    if spec is None or spec.loader is None:
        raise ValueError(f"无法加载地图读取器 {reader}")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read_pcd(source, limit, reader):
    header = reader.pcd_header(source)
    mode = header["DATA"][0].lower()
    sizes = list(map(int, header["SIZE"]))
    counts = list(map(int, header.get("COUNT", ["1"] * len(sizes))))
    if not sizes or len(sizes) != len(counts) or any(size not in (1, 2, 4, 8) for size in sizes):
        raise ValueError("PCD 字段尺寸无效")
    if any(count <= 0 for count in counts):
        raise ValueError("PCD 字段计数无效")
    rows = int(header["POINTS"][0]) if "POINTS" in header else int(header["WIDTH"][0]) * int(header.get("HEIGHT", ["1"])[0])
    if not 0 < rows * sum(size * count for size, count in zip(sizes, counts)) <= MAX_INPUT_BYTES:
        raise ValueError("PCD 展开数据超过限制")
    if mode == "binary_compressed":
        lengths = source.read(8)
        if len(lengths) != 8 or max(struct.unpack("<II", lengths)) > MAX_INPUT_BYTES:
            raise ValueError("PCD 压缩块尺寸无效")
    source.seek(0)
    points, original, meta = reader.read_pcd(source, limit)
    return points, original, {"scalarKind": "intensity" if meta["hasIntensity"] else "height"}


def read_tomogram(source, limit, unpickler):
    # Use the upstream restricted unpickler on controlled deployment artifacts.
    data = unpickler(source).load()
    if not isinstance(data, dict) or not {"data", "center", "resolution"} <= data.keys():
        raise ValueError("pickle 不是 PCT 层析地图")
    grid = data["data"]
    center = np.asarray(data["center"], dtype=np.float64).ravel()
    resolution = float(data["resolution"])
    if (not isinstance(grid, np.ndarray) or grid.ndim != 4 or grid.dtype.kind != "f"
        or grid.shape[0] < 4 or not 0 < grid.shape[1] <= MAX_TOMOGRAM_SLICES
        or grid.nbytes > MAX_TOMOGRAM_BYTES or min(grid.shape) <= 0
        or center.size != 2 or not np.isfinite(center).all()
        or not math.isfinite(resolution) or resolution <= 0):
        raise ValueError("PCT 层析网格、坐标中心或分辨率无效")

    elevations, costs = grid[3], grid[0]
    _, nx, ny = elevations.shape
    known = np.isfinite(elevations) & (elevations > -99)
    original = int(np.count_nonzero(known))
    known &= np.isfinite(costs)
    counts = np.count_nonzero(known, axis=(1, 2))
    budget = min(int(counts.sum()), limit)
    if not budget:
        raise ValueError("PCT 层析地图没有代价已知的地面网格")

    minimum = (counts > 0).astype(np.int64) if budget >= np.count_nonzero(counts) else np.zeros_like(counts)
    remaining = counts - minimum
    quotas = minimum
    if remaining.sum():
        prefix = np.cumsum(remaining) * (budget - int(minimum.sum())) // int(remaining.sum())
        quotas = minimum + np.diff(prefix, prepend=0)

    points = np.empty((budget, 4), dtype="<f4")
    start = 0
    slices = []
    for index in np.flatnonzero(quotas):
        count = int(quotas[index])
        valid = np.flatnonzero(known[index])
        chosen = valid[np.arange(count, dtype=np.int64) * len(valid) // count]
        x, y = np.divmod(chosen, ny)
        layer = points[start:start + count]
        layer[:, 0] = (x - nx // 2) * resolution + center[0]
        layer[:, 1] = (y - ny // 2) * resolution + center[1]
        layer[:, 2] = elevations[index, x, y]
        layer[:, 3] = costs[index, x, y]
        slices.append({
            "index": int(index), "start": start, "count": count,
            "heightRange": [float(layer[:, 2].min()), float(layer[:, 2].max())],
        })
        start += count
    return points, original, {"scalarKind": "cost", "resolution": resolution, "slices": slices}


def read_asset(path, kind, reader, limit):
    with path.open("rb") as source:
        before = file_signature(source)
        descriptor = fingerprint(path, source)
        if kind == "pcd":
            points, original, meta = read_pcd(source, limit, reader)
        else:
            points, original, meta = read_tomogram(source, limit, reader.TomogramUnpickler)
        require_unchanged(path, source, before)
    if not 0 < len(points) <= limit or not np.isfinite(points).all():
        raise ValueError(f"{path.name} 存在无效地图点")
    xyz = points[:, :3]
    return {
        "name": path.name, "frameId": "map", "originalCount": original, "pointCount": len(points),
        "bounds": [xyz.min(axis=0).tolist(), xyz.max(axis=0).tolist()],
        "scalarRange": [float(points[:, 3].min()), float(points[:, 3].max())],
        **meta,
    }, points.astype("<f4", copy=False).tobytes(), descriptor


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def build_snapshot(workspace, reader, pcd, tomogram, limit, navigation_tomogram=None, *, map_root=None):
    if map_root is not None and not (pcd and tomogram):
        raise ValueError("本地模式需要完整的 PCD 和层析图")
    manifest = {"pcd": None, "tomogram": None}
    payloads = {}
    assets = {}
    for kind, name in (("pcd", pcd), ("tomogram", tomogram)):
        if name:
            path = map_path(map_root or workspace, kind, name, console=map_root is not None)
            manifest[kind], payloads[MAP_PATH + "/" + kind], assets[kind] = read_asset(path, kind, reader, limit)
    if assets.keys() == ASSETS.keys():
        manifest["mapContract"] = make_contract(assets)
    if navigation_tomogram:
        if not valid_map_name(navigation_tomogram):
            raise ValueError("导航地图名无效")
        manifest["navigationTomogram"] = navigation_tomogram + ASSETS["tomogram"][1]

    digest = hashlib.sha256(json_bytes(manifest))
    for payload in payloads.values():
        digest.update(payload)
    manifest["version"] = digest.hexdigest()
    return manifest, payloads


def make_handler(snapshot):
    manifest, payloads = snapshot
    metadata = json_bytes(manifest)

    class MapHandler(BaseHTTPRequestHandler):
        def send_asset(self, content, content_type, include_body):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-A2W-Map-Version", manifest["version"])
            self.end_headers()
            if include_body:
                self.wfile.write(content)

        def send_map(self, include_body):
            if self.path == MAP_PATH:
                self.send_asset(metadata, "application/json", include_body)
            elif self.path in payloads:
                self.send_asset(payloads[self.path], "application/octet-stream", include_body)
            else:
                self.send_error(404)

        def do_GET(self):
            self.send_map(True)

        def do_HEAD(self):
            self.send_map(False)

        def method_not_allowed(self):
            self.send_error(405)

        do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = method_not_allowed

    return MapHandler


def verify_robot_map(robot, workspace, spec):
    command = remote_command(robot, workspace, "verify")
    try:
        subprocess.run(command, input=contract_bytes(spec), timeout=60, check=True)
    except subprocess.TimeoutExpired as error:
        raise ValueError("狗端地图校验超时") from error
    except subprocess.CalledProcessError as error:
        raise ValueError(f"狗端地图校验未通过（SSH 退出码 {error.returncode}）") from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ws", type=Path, default=Path("/home/unitree/legbot_3D_Nav_ros2"))
    parser.add_argument("--map-root", type=Path, help="使用控制台的 maps/ 和 tomogram/ 目录")
    parser.add_argument("--robot", help="本地模式的 SSH 机器人目标")
    parser.add_argument("--robot-ws", type=Path, help="狗端导航工作区绝对路径")
    parser.add_argument("--pcd")
    parser.add_argument("--tomogram")
    parser.add_argument("--nav-tomogram", help="部署记录中已核实的导航 -t 参数")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8767)
    parser.add_argument("--max-points", type=int, default=300000)
    args = parser.parse_args()
    if not 1000 <= args.max_points <= 1_000_000 or not 1 <= args.port <= 65535:
        parser.error("--max-points 范围为 1000–1000000，端口范围为 1–65535")
    if args.map_root is not None and not (args.robot and args.robot_ws and args.robot_ws.is_absolute()):
        parser.error("本地模式需要 --robot 和绝对路径 --robot-ws")
    try:
        reader = load_reader(args.ws) if args.pcd or args.tomogram else None
        snapshot = build_snapshot(args.ws, reader, args.pcd, args.tomogram, args.max_points,
                                  args.nav_tomogram, map_root=args.map_root)
        if args.map_root is not None:
            verify_robot_map(args.robot, args.robot_ws, snapshot[0]["mapContract"])
        with ThreadingHTTPServer((args.host, args.port), make_handler(snapshot)) as server:
            print(f"A2W 地图服务 {args.host}:{args.port}，版本 {snapshot[0]['version'][:12]}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (ValueError, OSError, EOFError, pickle.UnpicklingError, KeyError, IndexError, TypeError) as error:
        sys.exit(f"A2W 地图服务启动失败：{error}")


if __name__ == "__main__":
    main()
