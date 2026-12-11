import base64
import hashlib
import http.client
import json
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
LIVE_PATH = "/api/a2w/ws"
USER = "operator"
PASSWORD = "gateway-test"
TOKEN = "gateway-test-map-token-0123456789"
LEGACY = ("TELEOP_OPERATOR", "MAP_SAVE_OPERATOR", "A2W_VIEWER", "GO2_SIM_VIEWER", "control-ws", "8766")


class BridgeConfigTest(unittest.TestCase):
    """Static deployment checks that need no Caddy."""

    def parameters(self, file):
        import yaml

        return yaml.safe_load((DEPLOY / file).read_text(encoding="utf-8"))["/**"]["ros__parameters"]

    def test_single_a2w_bridge_serves_viewing_and_publishing(self):
        bridge = self.parameters("a2w/foxglove.yaml")
        self.assertEqual((bridge["address"], bridge["port"]), ("127.0.0.1", 8765))
        self.assertEqual(bridge["capabilities"], ["time", "clientPublish"])
        self.assertEqual((bridge["topic_whitelist"], bridge["client_topic_whitelist"]), ([".*"], [".*"]))
        for denied in ("param_whitelist", "service_whitelist", "asset_uri_allowlist"):
            self.assertEqual(bridge[denied], ["(?!)"])
        for removed in ("a2w/foxglove-readonly.yaml", "a2w/foxglove-teleop.yaml", "a2w/start-control-bridge.sh",
                        "go2-sim/foxglove-readonly.yaml"):
            self.assertFalse((DEPLOY / removed).exists(), removed)

    def test_go2_sim_keeps_one_simulation_bridge(self):
        bridge = self.parameters("go2-sim/foxglove.yaml")
        self.assertEqual((bridge["address"], bridge["port"]), ("127.0.0.1", 8771))
        self.assertIs(bridge["use_sim_time"], True)
        self.assertEqual(bridge["capabilities"], ["time"])
        self.assertEqual(bridge["client_topic_whitelist"], ["(?!)"])

    def test_sites_keep_one_full_access_account(self):
        files = {"a2w": "a2w/Caddyfile", "go2-sim": "go2-sim/Caddyfile", "map-saver": "map-saver/routes.caddy"}
        sites = {name: (DEPLOY / file).read_text(encoding="utf-8") for name, file in files.items()}
        self.assertIn("{$A2W_USER} {$A2W_PASSWORD_HASH}", sites["a2w"])
        self.assertIn("{$GO2_SIM_USER} {$GO2_SIM_PASSWORD_HASH}", sites["go2-sim"])
        for name, text in sites.items():
            for legacy in LEGACY:
                self.assertNotIn(legacy, text, f"{name} still references {legacy}")
        self.assertIn("reverse_proxy @live 127.0.0.1:8765", sites["a2w"])
        self.assertIn("import ../map-saver/routes.caddy /api/a2w/map-save https://{$A2W_SITE} 127.0.0.1:8769",
                      sites["a2w"])
        self.assertEqual(sites["map-saver"].count('header_up X-Map-Save-Token "{$MAP_SAVE_TOKEN:}"'), 2)


class UpgradeHandler(BaseHTTPRequestHandler):
    """Loopback stand-in for a Foxglove bridge: only a credential-free same-path upgrade succeeds."""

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


class SidecarHandler(BaseHTTPRequestHandler):
    """Loopback stand-in for the map saver: records what the gateway forwards."""

    def do_GET(self):
        headers = {key.lower(): value for key, value in self.headers.items()}
        self.server.seen.append((self.command, self.path, headers.get("x-map-save-token"),
                                 "authorization" in headers, "cookie" in headers))
        body = b'{"jobs": []}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET

    def log_message(self, *args):
        pass


@unittest.skipUnless(CADDY, "需要 Caddy 2.10+ 进行本地 HTTPS 回归")
class SingleAccountGatewayTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name)
        self.hash = subprocess.check_output([CADDY, "hash-password", "--plaintext", PASSWORD], text=True).strip()
        self.sidecar_seen = []
        self.process = None

    def authorization(self, password=PASSWORD):
        return "Basic " + base64.b64encode(f"{USER}:{password}".encode()).decode()

    def site_environment(self):
        # Only the single-account variables are provided; every legacy role variable stays unset.
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("A2W_", "GO2_SIM_", "MAP_SAVE_", "TELEOP_OPERATOR_"))}
        env.update({
            "XDG_DATA_HOME": str(self.path / "data"),
            "XDG_CONFIG_HOME": str(self.path / "config"),
            "A2W_SITE": self.site, "A2W_WEB_ROOT": str(self.path),
            "GO2_SIM_SITE": self.site, "GO2_SIM_WEB_ROOT": str(self.path),
            "A2W_USER": USER, "A2W_PASSWORD_HASH": self.hash,
            "GO2_SIM_USER": USER, "GO2_SIM_PASSWORD_HASH": self.hash,
            "MAP_SAVE_TOKEN": TOKEN,
        })
        return env

    def serve(self, handler, label):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        if label is None:
            server.seen = self.sidecar_seen
        else:
            server.label = label
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 5)
        self.addCleanup(server.shutdown)
        return server.server_port

    def start_gateway(self):
        deploy = self.path / "deploy"
        shutil.copytree(DEPLOY, deploy, ignore=shutil.ignore_patterns("__pycache__"))
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            self.port = listener.getsockname()[1]
        self.site = f"localhost:{self.port}"
        mappings = {f"127.0.0.1:{port}": f"127.0.0.1:{self.serve(UpgradeHandler, label)}"
                    for port, label in ((8765, "live"), (8771, "go2"))}
        for port in (8769, 8770):
            mappings[f"127.0.0.1:{port}"] = f"127.0.0.1:{self.serve(SidecarHandler, None)}"
        config = deploy / "a2w/Caddyfile"
        go2_routes = deploy / "go2-sim/routes.caddy"
        # Host the Go2 routes in the same site, as described by the Go2 guide.
        text = config.read_text(encoding="utf-8").replace(
            "\t\troot *", "\t\timport ../go2-sim/routes.caddy https://{$A2W_SITE}\n\t\troot *")
        go2_text = go2_routes.read_text(encoding="utf-8")
        for source, destination in mappings.items():
            text = text.replace(source, destination)
            go2_text = go2_text.replace(source, destination)
        config.write_text(text, encoding="utf-8")
        go2_routes.write_text(go2_text, encoding="utf-8")
        (self.path / "index.html").write_text("<!doctype html><title>console</title>", encoding="utf-8")
        log = (self.path / "caddy.log").open("w+")
        self.addCleanup(log.close)
        self.process = subprocess.Popen([CADDY, "run", "--config", str(config)], env=self.site_environment(),
                                        stdout=log, stderr=log)
        self.addCleanup(self.stop_gateway)
        self.wait_until_ready(log)

    def stop_gateway(self):
        if self.process.poll() is None:
            self.process.terminate()
        self.process.wait(timeout=5)

    def exchange(self, method, path, headers, body=None):
        """Perform one HTTPS exchange, trusting only this isolated Caddy instance."""
        cafile = str(self.path / "data/caddy/pki/authorities/local/root.crt")
        connection = http.client.HTTPSConnection("localhost", self.port, timeout=5,
                                                 context=ssl.create_default_context(cafile=cafile))
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            return response.status, response.getheader("X-Test-Bridge"), response.read()
        finally:
            connection.close()

    def wait_until_ready(self, log):
        deadline = time.monotonic() + 20
        while True:
            if self.process.poll() is not None:
                log.seek(0)
                self.fail(f"Caddy exited during startup:\n{log.read()}")
            if (self.path / "data/caddy/pki/authorities/local/root.crt").exists():
                # Caddy accepts TCP before its internal CA can issue the site certificate.
                try:
                    self.exchange("GET", "/", {"Authorization": self.authorization()})
                    return
                except (OSError, ssl.SSLError):
                    pass
            if time.monotonic() > deadline:
                log.seek(0)
                self.fail(f"Caddy did not become ready:\n{log.read()}")
            time.sleep(0.1)

    def request(self, path, password=PASSWORD, method="GET", origins=None, upgrade=False, body=None):
        headers = {"Cookie": "upstream-must-not-see=this"}
        if password is not None:
            headers["Authorization"] = self.authorization(password)
        # http.client joins repeated values with commas; pass origins=[] to omit the header.
        for origin in origins if origins is not None else [f"https://{self.site}"]:
            headers["Origin"] = origin
        if upgrade:
            headers.update({"Connection": "Upgrade", "Upgrade": "websocket",
                            "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13"})
        if body is not None:
            headers["Content-Type"] = "application/json"
        return self.exchange(method, path, headers, body)


    def test_site_configs_validate_with_only_their_single_account(self):
        for site, variables in (
            ("a2w", ("A2W_SITE", "A2W_WEB_ROOT", "A2W_USER", "A2W_PASSWORD_HASH")),
            ("go2-sim", ("GO2_SIM_SITE", "GO2_SIM_WEB_ROOT", "GO2_SIM_USER", "GO2_SIM_PASSWORD_HASH")),
        ):
            with self.subTest(site=site):
                with socket.socket() as listener:
                    listener.bind(("127.0.0.1", 0))
                    self.port = listener.getsockname()[1]
                self.site = f"localhost:{self.port}"
                keep = {*variables, "MAP_SAVE_TOKEN", "XDG_DATA_HOME", "XDG_CONFIG_HOME"}
                env = {key: value for key, value in self.site_environment().items()
                       if key in keep or not key.startswith(("A2W_", "GO2_SIM_"))}
                result = subprocess.run(
                    [CADDY, "validate", "--config", str(DEPLOY / site / "Caddyfile"), "--adapter", "caddyfile"],
                    env=env, text=True, capture_output=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Valid configuration", result.stdout + result.stderr)

    def test_one_login_reaches_every_service_and_the_static_page(self):
        self.start_gateway()
        self.assertEqual(self.request(LIVE_PATH, upgrade=True), (101, "live", b""))
        self.assertEqual(self.request("/api/go2-sim/ws", upgrade=True), (101, "go2", b""))
        self.assertEqual(self.request("/")[0], 200)
        for prefix in ("/api/a2w/map-save", "/api/go2-sim/map-save"):
            with self.subTest(prefix=prefix):
                status, _, body = self.request(prefix + "/status")
                self.assertEqual((status, json.loads(body)), (200, {"jobs": []}))
                self.assertEqual(self.sidecar_seen.pop(), ("GET", "/api/map-save/status", TOKEN, False, False))
        self.assertEqual(self.sidecar_seen, [])

    def test_anonymous_forged_and_removed_routes_are_refused(self):
        self.start_gateway()
        for path in (LIVE_PATH, "/api/go2-sim/ws", "/api/a2w/map-save/status", "/"):
            with self.subTest(path=path):
                self.assertEqual(self.request(path, password=None, upgrade=path.endswith("/ws"))[0], 401)
        self.assertEqual(self.request(LIVE_PATH, password="wrong-password", upgrade=True)[0], 401)
        self.assertEqual(self.sidecar_seen, [])
        valid = {"upgrade": True}
        self.assertEqual(self.request(LIVE_PATH, **valid), (101, "live", b""))
        origin = f"https://{self.site}"
        for forged in ({"origins": []}, {"origins": ["https://other.example"]},
                       {"origins": [origin, "https://other.example"]}, {"method": "POST"}, {"upgrade": False}):
            with self.subTest(forged=forged):
                self.assertEqual(self.request(LIVE_PATH, **{**valid, **forged})[0], 403)
        # The operator-only WebSocket and every unknown API path are gone.
        self.assertEqual(self.request("/api/a2w/control-ws", **valid)[0], 404)
        self.assertEqual(self.request("/api/a2w/unknown", **valid)[0], 404)

    def test_map_save_writes_need_the_exact_site_origin_and_json(self):
        self.start_gateway()
        origin = f"https://{self.site}"
        prefix = "/api/a2w/map-save"
        identifier = "/jobs/0123456789abcdef0123456789abcdef"
        valid = {"method": "POST", "origins": [origin], "body": b"{}"}
        # Writing is limited to creating and cancelling jobs; reading a job stays on GET.
        self.assertEqual(self.request(prefix + identifier, **valid)[0], 403)
        self.assertEqual(self.request(prefix + identifier + "/cancel")[0], 403)
        self.assertEqual(self.request(prefix + "/jobs", **valid)[0], 200)
        self.assertEqual(self.request(prefix + identifier + "/cancel", **valid)[0], 200)
        self.assertEqual([entry[:2] for entry in self.sidecar_seen],
                         [("POST", "/api/map-save/jobs"), ("POST", "/api/map-save" + identifier + "/cancel")])
        self.assertTrue(all(entry[2:] == (TOKEN, False, False) for entry in self.sidecar_seen))
        self.sidecar_seen.clear()
        for forged in ({"origins": []}, {"origins": ["https://other.example"]},
                       {"origins": [origin, "https://other.example"]}, {"body": None}):
            with self.subTest(forged=forged):
                self.assertEqual(self.request(prefix + "/jobs", **{**valid, **forged})[0], 403)
        self.assertEqual(self.request(prefix + "/jobs", **{**valid, "body": b" " * 4097})[0], 413)
        self.assertEqual(self.sidecar_seen, [])


if __name__ == "__main__":
    unittest.main()
