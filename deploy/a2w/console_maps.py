#!/usr/bin/env python3
"""Select the console map source and start navigation with the active map contract."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.request import ProxyHandler, build_opener

from a2w_map_contract import checked_nav_args, contract_bytes, remote_command, ssh_options, validate_contract

PROJECT = Path(__file__).resolve().parents[2]
MAP_UPSTREAM = "http://127.0.0.1:8767/api/a2w/map"
MAP_ROOT = PROJECT / "data/a2w"
MAX_MANIFEST_BYTES = 1_048_576
# This request is always loopback, even if the operator's shell defines a proxy.
urlopen = build_opener(ProxyHandler({})).open


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    serve = commands.add_parser("serve", help="启动本地地图侧车或旧 SSH 转发")
    serve.add_argument("--source", choices=("local", "ssh"), default=os.environ.get("A2W_MAP_SOURCE", "local"))
    serve.add_argument("--robot", default=os.environ.get("A2W_ROBOT_SSH"))
    serve.add_argument("--robot-ws", type=Path, default=os.environ.get("A2W_ROBOT_WS"))
    serve.add_argument("--pcd")
    serve.add_argument("--tomogram")
    serve.add_argument("--reader-ws", type=Path,
                       default=PROJECT.parent / "unitree_A2w_nav",
                       help="控制台上含 tools/lan_map_viewer.py 的仓库")

    nav = commands.add_parser("nav", help="校验当前地图后启动狗端原导航脚本")
    nav.add_argument("--robot", default=os.environ.get("A2W_ROBOT_SSH"))
    nav.add_argument("--robot-ws", type=Path, default=os.environ.get("A2W_ROBOT_WS"))
    args, extra = parser.parse_known_args(argv)
    if args.action == "serve":
        if extra:
            parser.error(f"未知参数：{' '.join(extra)}")
        if args.source not in ("local", "ssh"):
            parser.error("A2W_MAP_SOURCE 只能为 local 或 ssh")
        if args.source == "ssh" and (args.pcd or args.tomogram):
            parser.error("SSH 模式的地图在狗端侧车指定")
        if args.source == "local" and not (args.pcd and args.tomogram):
            parser.error("本地模式需要 --pcd 和 --tomogram")
    if args.action == "nav" and extra and extra[0] != "--":
        parser.error("导航附加参数必须放在 -- 之后")
    args.nav_args = extra
    if not args.robot:
        parser.error("需要 --robot 或 A2W_ROBOT_SSH")
    if args.action == "nav" or args.source == "local":
        if not args.robot_ws or not args.robot_ws.is_absolute():
            parser.error("需要 --robot-ws 或 A2W_ROBOT_WS 指定狗端工作区绝对路径")
    return args


def serve_command(args):
    if args.source == "ssh":
        return [*ssh_options(), "-N", "-o", "ExitOnForwardFailure=yes",
                "-L", "127.0.0.1:8767:127.0.0.1:8767", "--", args.robot]

    return [sys.executable, "-B", str(PROJECT / "tools/a2w_map_sidecar.py"),
            "--map-root", str(MAP_ROOT), "--ws", str(args.reader_ws),
            f"--pcd={args.pcd}", f"--tomogram={args.tomogram}",
            "--robot", args.robot, "--robot-ws", str(args.robot_ws)]


def _active_contract():
    with urlopen(MAP_UPSTREAM, timeout=5) as response:
        raw = response.read(MAX_MANIFEST_BYTES + 1)
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ValueError("地图服务清单超过尺寸限制")
    manifest = json.loads(raw)
    if not isinstance(manifest, dict) or "mapContract" not in manifest:
        raise ValueError("地图服务没有完整地图契约，请先启动已配置两份地图的侧车")
    return validate_contract(manifest["mapContract"])


def start_navigation(args):
    nav_args = checked_nav_args(args.nav_args)
    spec = _active_contract()
    command = remote_command(args.robot, args.robot_ws, "launch", nav_args)
    return subprocess.run(command, input=contract_bytes(spec), check=False).returncode


def main():
    args = parse_args()
    try:
        if args.action == "serve":
            command = serve_command(args)
            os.execvp(command[0], command)
        sys.exit(start_navigation(args))
    except (ValueError, OSError) as error:
        sys.exit(f"A2W 地图或导航未启动：{error}")


if __name__ == "__main__":
    main()
