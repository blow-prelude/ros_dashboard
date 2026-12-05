#!/usr/bin/env python3
"""Verify a console map pair on the robot before launching its existing navigation script."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import stat
import sys

ASSETS = {"pcd": ("maps", ".pcd"), "tomogram": ("data/tomogram", ".pickle")}
MAP_NAME = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
MAX_INPUT_BYTES = 512 * 1024 * 1024
MAX_CONTRACT_BYTES = 4096
SCHEMA_VERSION = 1
REMOTE_SCRIPT = "deploy/a2w/a2w_map_contract.py"
MAP_OPTIONS = {"-t", "--tomo", "--pcd", "--no-pct"}


def valid_map_name(name):
    return isinstance(name, str) and MAP_NAME.fullmatch(name) is not None and ".." not in name


def map_path(workspace, kind, name, *, console=False):
    if not valid_map_name(name):
        raise ValueError(f"{kind} 需要传入不带目录的地图名")
    directory, suffix = ASSETS[kind]
    if console and kind == "tomogram":
        directory = "tomogram"
    workspace = workspace.resolve(strict=True)
    root = (workspace / directory).resolve(strict=True)
    path = root / (name + suffix)
    resolved = path.resolve(strict=True)
    if not root.is_relative_to(workspace) or not resolved.is_relative_to(root) or not resolved.is_file():
        raise ValueError(f"{kind} 地图超出固定目录或不是普通文件")
    return path


def _signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def file_signature(source):
    return _signature(os.fstat(source.fileno()))


def require_unchanged(path, source, before):
    if file_signature(source) != before or _signature(path.stat()) != before:
        raise ValueError(f"{path.name} 在读取期间发生变化")


def fingerprint(path, source):
    info = os.fstat(source.fileno())
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_INPUT_BYTES:
        raise ValueError(f"{path.name} 文件尺寸不符合限制")
    source.seek(0)
    if source.read(64).startswith(b"version https://git-lfs.github.com/spec/v1"):
        raise ValueError(f"{path.name} 是 Git LFS 指针，请部署实际地图文件")
    source.seek(0)
    digest = hashlib.sha256()
    for block in iter(lambda: source.read(1024 * 1024), b""):
        digest.update(block)
    require_unchanged(path, source, _signature(info))
    source.seek(0)
    return {"name": path.name, "size": info.st_size, "sha256": digest.hexdigest()}


def contract_bytes(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")


def make_contract(assets):
    return {"schemaVersion": SCHEMA_VERSION, "assets": assets,
            "mapId": hashlib.sha256(contract_bytes(assets)).hexdigest()}


def validate_contract(spec):
    if (not isinstance(spec, dict) or type(spec.get("schemaVersion")) is not int
            or spec["schemaVersion"] != SCHEMA_VERSION):
        raise ValueError("地图契约版本无效")
    assets = spec.get("assets")
    if not isinstance(assets, dict) or assets.keys() != ASSETS.keys():
        raise ValueError("地图契约必须包含 PCD 和层析图")
    for kind, descriptor in assets.items():
        if not isinstance(descriptor, dict) or descriptor.keys() != {"name", "size", "sha256"}:
            raise ValueError(f"地图契约中的 {kind} 格式无效")
        name, size, digest = descriptor["name"], descriptor["size"], descriptor["sha256"]
        suffix = ASSETS[kind][1]
        if not (isinstance(name, str) and name.endswith(suffix) and valid_map_name(name[:-len(suffix)])
                and type(size) is int and 0 < size <= MAX_INPUT_BYTES
                and isinstance(digest, str) and SHA256.fullmatch(digest)):
            raise ValueError(f"地图契约中的 {kind} 文件名、尺寸或 SHA-256 无效")
    canonical = make_contract(assets)
    if spec.get("mapId") != canonical["mapId"]:
        raise ValueError("地图契约的 mapId 不匹配")
    return canonical


def verify_workspace(workspace, spec):
    paths = {}
    signatures = {}
    for kind, expected in spec["assets"].items():
        suffix = ASSETS[kind][1]
        path = map_path(workspace, kind, expected["name"][:-len(suffix)])
        with path.open("rb") as source:
            before = file_signature(source)
            if fingerprint(path, source) != expected:
                raise ValueError(f"{path.name} 与控制台地图不一致，请核对文件内容和 SHA-256")
        paths[kind] = path
        signatures[path] = before
    for path, before in signatures.items():
        if _signature(path.stat()) != before:
            raise ValueError(f"{path.name} 在校验地图对期间发生变化")
    return paths


def ssh_options():
    return ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "ConnectTimeout=5"]


def remote_command(robot, workspace, action, nav_args=()):
    workspace = Path(workspace)
    if not workspace.is_absolute():
        raise ValueError("--robot-ws 必须是狗端工作区绝对路径")
    args = ["python3", "-B", str(workspace / REMOTE_SCRIPT), action, "--ws", str(workspace)]
    if nav_args:
        args.extend(["--", *nav_args])
    return [*ssh_options(), "--", robot, shlex.join(args)]


def checked_nav_args(args):
    if args[:1] == ["--"]:
        args = args[1:]
    if any(value.split("=", 1)[0] in MAP_OPTIONS for value in args):
        raise ValueError("导航选图由已校验的契约决定，不能在附加参数中覆盖")
    return args


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("verify", "launch"))
    parser.add_argument("--ws", type=Path, required=True)
    args, extra = parser.parse_known_args()
    try:
        if extra and (args.action == "verify" or extra[0] != "--"):
            raise ValueError("导航附加参数必须放在 -- 之后")
        forwarded = checked_nav_args(extra)
        payload = sys.stdin.buffer.read(MAX_CONTRACT_BYTES + 1)
        if len(payload) > MAX_CONTRACT_BYTES:
            raise ValueError("地图契约超过尺寸限制")
        spec = validate_contract(json.loads(payload))
        workspace = args.ws.resolve(strict=True)
        paths = verify_workspace(workspace, spec)
        print(f"A2W 地图校验通过 {spec['mapId']}", flush=True)
        if args.action == "launch":
            entry = (workspace / "nav_start.sh").resolve(strict=True)
            if not entry.is_file() or not entry.is_relative_to(workspace):
                raise ValueError("找不到工作区内的导航脚本")
            nav = ["bash", str(entry), "-t", paths["tomogram"].stem]
            if (workspace / "src/pct_planner/navigation_assets.py").is_file():
                nav.extend(["--pcd", str(paths["pcd"])])
            os.chdir(workspace)
            env = dict(os.environ, WS=str(workspace), RMW_IMPLEMENTATION="rmw_cyclonedds_cpp")
            os.execve("/bin/bash", [*nav, *forwarded], env)
    except (OSError, ValueError) as error:
        sys.exit(f"A2W 地图校验失败：{error}")


if __name__ == "__main__":
    main()
