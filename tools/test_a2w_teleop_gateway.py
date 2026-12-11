import base64
import hashlib
import http.client
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"
CADDY = shutil.which("caddy")
CONTROL_PATH = "/api/a2w/control-ws"
READONLY_PATH = "/api/a2w/ws"


class BridgeVersionTest(unittest.TestCase):
    def start_bridge(self, package_info):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "dpkg-query").write_text(
                '#!/bin/sh\nprintf "%s\\n" "$TEST_PACKAGE_INFO"\n',
                encoding="utf-8",
            )
            (path / "ros2").write_text(
                '#!/bin/sh\nprintf "%s\\n" "$@"\n',
                encoding="utf-8",
            )
            for executable in path.iterdir():
                executable.chmod(0o755)
            return subprocess.run(
                ["bash", str(DEPLOY / "a2w/start-control-bridge.sh")],
                cwd=temp,
                env={**os.environ, "PATH": f"{temp}:{os.environ['PATH']}", "TEST_PACKAGE_INFO": package_info},
                text=True,
                capture_output=True,
                timeout=5,
                check=False,
            )

    def test_requires_installed_minimum_upstream_version(self):
        for package_info in ("", "config-files 3.7.0", "installed 3.7.0~rc1", "installed 1:3.6.3-1"):
            with self.subTest(package_info=package_info):
                result = self.start_bridge(package_info)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("3.7.0", result.stderr)
                self.assertEqual(result.stdout, "")

    def test_runs_fixed_operator_configuration_at_minimum_version(self):
        result = self.start_bridge("installed 3.7.0-1jammy")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [
            "run", "foxglove_bridge", "foxglove_bridge", "--ros-args",
            "-r", "__node:=a2w_control_bridge", "--params-file",
            str(DEPLOY / "a2w/foxglove-teleop.yaml"),
        ])


class BridgeConfigTest(unittest.TestCase):
    def test_only_control_bridge_exposes_the_lease_grant(self):
        import yaml

        def parameters(file):
            return yaml.safe_load((DEPLOY / file).read_text(encoding="utf-8"))["/**"]["ros__parameters"]

        readonly = parameters("a2w/foxglove-readonly.yaml")
        control = parameters("a2w/foxglove-teleop.yaml")
        go2 = parameters("go2-sim/foxglove-readonly.yaml")
        self.assertEqual((readonly["port"], control["port"], go2["port"]), (8765, 8766, 8771))
        self.assertEqual(control["address"], "127.0.0.1")
        self.assertEqual(readonly["capabilities"], ["time"])
        self.assertEqual(readonly["client_topic_whitelist"], ["(?!)"])
        self.assertEqual(control["capabilities"], ["time", "clientPublish"])
        self.assertEqual(set(control["client_topic_whitelist"]), {
            "^/clicked_point$", "^/console/teleop/cmd_vel$", "^/console/teleop/action$", "^/console/teleop/estop$",
        })
        public = {"^/console/teleop/capabilities$", "^/console/teleop/state$"}
        self.assertTrue(public <= set(readonly["topic_whitelist"]))
        self.assertEqual(set(control["topic_whitelist"]), public | {"^/console/teleop/lease_grant$"})
        self.assertNotIn("^/console/teleop/lease_grant$", readonly["topic_whitelist"])


class UpgradeHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/" or "Authorization" in self.headers or "Cookie" in self.headers:
            self.send_error(400)
            return
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1(key.encode()).digest()).decode())
        self.send_header("X-Test-Bridge", self.server.label)
        self.end_headers()

    def log_message(self, *args):
        pass


@unittest.skipUnless(CADDY, "需要 Caddy 2.10+ 进行本地 HTTPS 回归")
class CaddyIsolationTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name)
        self.hash = subprocess.check_output([CADDY, "hash-password", "--plaintext", "gateway-test"], text=True).strip()

    def start_caddy(self, configure_operator=True):
        deploy = self.path / "deploy"
        shutil.copytree(DEPLOY, deploy)
        config = deploy / "a2w/Caddyfile"
        mappings = {}
        for port, label in ((8765, "readonly"), (8766, "operator"), (8771, "go2")):
            server = ThreadingHTTPServer(("127.0.0.1", 0), UpgradeHandler)
            server.label = label
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(server.server_close)
            self.addCleanup(thread.join, 5)
            self.addCleanup(server.shutdown)
            mappings[f"127.0.0.1:{port}"] = f"127.0.0.1:{server.server_port}"
        text = config.read_text(encoding="utf-8")
        text = text.replace("\t\troot *", "\t\timport ../go2-sim/routes.caddy https://{$A2W_SITE}\n\t\troot *")
        go2_routes = deploy / "go2-sim/routes.caddy"
        go2_text = go2_routes.read_text(encoding="utf-8")
        for source, destination in mappings.items():
            text = text.replace(source, destination)
            go2_text = go2_text.replace(source, destination)
        config.write_text(text, encoding="utf-8")
        go2_routes.write_text(go2_text, encoding="utf-8")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            self.port = listener.getsockname()[1]
        self.site = f"localhost:{self.port}"
        self.origin = f"https://{self.site}"
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("A2W_", "MAP_SAVE_", "TELEOP_OPERATOR_"))}
        env.update({
            "XDG_DATA_HOME": str(self.path / "data"),
            "XDG_CONFIG_HOME": str(self.path / "config"),
            "A2W_SITE": self.site,
            "A2W_WEB_ROOT": str(self.path),
            "A2W_VIEWER_USER": "viewer",
            "A2W_VIEWER_PASSWORD_HASH": self.hash,
        })
        if configure_operator:
            env.update({
                "MAP_SAVE_OPERATOR_USER": "map_operator",
                "MAP_SAVE_OPERATOR_PASSWORD_HASH": self.hash,
                "MAP_SAVE_TOKEN": "gateway-test-map-token",
                "TELEOP_OPERATOR_USER": "motion_operator",
                "TELEOP_OPERATOR_PASSWORD_HASH": self.hash,
            })
        log = (self.path / "caddy.log").open("w+")
        self.addCleanup(log.close)
        process = subprocess.Popen([CADDY, "run", "--config", str(config)], env=env, stdout=log, stderr=log)

        def stop():
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)

        self.addCleanup(stop)
        for _ in range(100):
            if process.poll() is not None:
                break
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return
            except OSError:
                time.sleep(0.05)
        log.seek(0)
        self.fail(log.read())

    def request(self, path, user="", method="GET", origins=None, upgrade=True):
        # Trust only this isolated Caddy instance for the test connection.
        root = self.path / "data/caddy/pki/authorities/local/root.crt"
        context = ssl.create_default_context(cafile=root)
        conn = http.client.HTTPSConnection("localhost", self.port, context=context, timeout=5)
        try:
            conn.putrequest(method, path)
            for origin in (origins if origins is not None else [self.origin]):
                conn.putheader("Origin", origin)
            if user:
                auth = base64.b64encode(f"{user}:gateway-test".encode()).decode()
                conn.putheader("Authorization", f"Basic {auth}")
            conn.putheader("Cookie", "upstream-must-not-see=this")
            if upgrade:
                conn.putheader("Connection", "Upgrade")
                conn.putheader("Upgrade", "websocket")
                conn.putheader("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
                conn.putheader("Sec-WebSocket-Version", "13")
            conn.endheaders()
            response = conn.getresponse()
            return response.status, response.getheader("X-Test-Bridge")
        finally:
            conn.close()

    def test_operator_route_isolated_from_viewer_and_map_saver(self):
        self.start_caddy()
        self.assertEqual(self.request(READONLY_PATH, "viewer"), (101, "readonly"))
        self.assertEqual(self.request(READONLY_PATH, "motion_operator"), (101, "readonly"))
        self.assertEqual(self.request("/api/go2-sim/ws", "viewer"), (101, "go2"))
        self.assertEqual(self.request(CONTROL_PATH), (401, None))
        self.assertEqual(self.request(CONTROL_PATH, "viewer"), (403, None))
        self.assertEqual(self.request(CONTROL_PATH, "map_operator"), (403, None))
        self.assertEqual(self.request(CONTROL_PATH, "motion_operator"), (101, "operator"))
        for bad in (
            {"origins": []},
            {"origins": ["https://other.example"]},
            {"origins": [self.origin, "https://other.example"]},
            {"method": "POST"},
            {"upgrade": False},
        ):
            with self.subTest(bad=bad):
                self.assertEqual(self.request(CONTROL_PATH, "motion_operator", **bad), (403, None))

    def test_readonly_site_starts_without_operator_accounts(self):
        self.start_caddy(configure_operator=False)
        self.assertEqual(self.request(READONLY_PATH, "viewer"), (101, "readonly"))
        self.assertEqual(self.request(CONTROL_PATH, "viewer"), (403, None))


if __name__ == "__main__":
    unittest.main()
