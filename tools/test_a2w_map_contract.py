import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

DEPLOY = Path(__file__).resolve().parents[1] / "deploy/a2w"
sys.path.insert(0, str(DEPLOY))

import a2w_map_contract as contract
import console_maps


class MapContractTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.console = self.root / "console"
        self.robot = self.root / "robot"
        for workspace, tomo_folder in ((self.console, "tomogram"), (self.robot, "data/tomogram")):
            (workspace / "maps").mkdir(parents=True)
            (workspace / tomo_folder).mkdir(parents=True)
            (workspace / "maps/survey.pcd").write_bytes(b"PCD contents")
            (workspace / tomo_folder / "survey_pct.pickle").write_bytes(b"PCT contents")
        self.started = self.root / "started"
        (self.robot / "nav_start.sh").write_text(
            'printf "%s\\n" "$WS" "$@" > "$TEST_NAV_STARTED"\n', encoding="utf-8"
        )
        self.env = {**os.environ, "TEST_NAV_STARTED": str(self.started)}

    def requested(self):
        assets = {}
        for kind, name in (("pcd", "survey"), ("tomogram", "survey_pct")):
            path = contract.map_path(self.console, kind, name, console=True)
            with path.open("rb") as source:
                assets[kind] = contract.fingerprint(path, source)
        return contract.make_contract(assets)

    def run_robot(self, action, requested, *args):
        return subprocess.run(
            [sys.executable, "-B", str(DEPLOY / "a2w_map_contract.py"), action, "--ws", str(self.robot), *args],
            input=json.dumps(requested), text=True, capture_output=True, env=self.env, check=False,
        )

    def test_matching_files_allow_start_with_verified_selection(self):
        requested = self.requested()
        self.assertEqual(self.run_robot("verify", requested).returncode, 0)
        result = self.run_robot("launch", requested, "--", "--no-ready")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.started.read_text().splitlines(),
                         [str(self.robot), "-t", "survey_pct", "--no-ready"])

    def test_navigation_uses_cyclone_dds_even_with_an_old_ssh_environment(self):
        (self.robot / "nav_start.sh").write_text(
            'printf "%s\\n" "$RMW_IMPLEMENTATION" > "$TEST_NAV_STARTED"\n', encoding="utf-8"
        )
        self.env["RMW_IMPLEMENTATION"] = "rmw_fastrtps_cpp"

        result = self.run_robot("launch", self.requested())

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.started.read_text().strip(), "rmw_cyclonedds_cpp")

    def test_localizer_gets_the_verified_pcd(self):
        capability = self.robot / "src/pct_planner/navigation_assets.py"
        capability.parent.mkdir(parents=True)
        capability.touch()
        result = self.run_robot("launch", self.requested())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.started.read_text().splitlines(),
                         [str(self.robot), "-t", "survey_pct", "--pcd", str(self.robot / "maps/survey.pcd")])

    def test_same_name_and_size_with_different_bytes_never_starts(self):
        requested = self.requested()
        (self.robot / "maps/survey.pcd").write_bytes(b"PCD Contents")
        result = self.run_robot("launch", requested)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("survey.pcd", result.stderr)
        self.assertFalse(self.started.exists())

    def test_missing_tomogram_and_user_map_override_never_start(self):
        requested = self.requested()
        for flag in ("-t", "--tomo=another", "--pcd", "--no-pct"):
            with self.subTest(flag=flag):
                result = self.run_robot("launch", requested, "--", flag)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.started.exists())
        (self.robot / "data/tomogram/survey_pct.pickle").unlink()
        self.assertNotEqual(self.run_robot("launch", requested).returncode, 0)
        self.assertFalse(self.started.exists())

    def test_robot_rechecks_the_first_file_after_hashing_the_second(self):
        requested = self.requested()
        original = contract.fingerprint

        def fingerprint(path, source):
            result = original(path, source)
            if path.suffix == ".pickle":
                (self.robot / "maps/survey.pcd").write_bytes(b"PCD Contents")
            return result

        with patch.object(contract, "fingerprint", side_effect=fingerprint):
            with self.assertRaisesRegex(ValueError, "survey.pcd"):
                contract.verify_workspace(self.robot, requested)

    def test_lfs_pointer_and_contract_tampering_are_rejected(self):
        requested = self.requested()
        requested["mapId"] = "0" * 64
        self.assertNotEqual(self.run_robot("verify", requested).returncode, 0)
        path = self.console / "maps/survey.pcd"
        path.write_text("version https://git-lfs.github.com/spec/v1\n")
        with self.assertRaisesRegex(ValueError, "LFS"):
            self.requested()

    def test_console_defaults_to_local_and_keeps_forwarding_opt_in(self):
        with patch.dict(os.environ, {}, clear=True):
            local = console_maps.parse_args(["serve", "--robot", "dog", "--robot-ws", "/robot",
                                             "--pcd", "survey", "--tomogram", "survey_pct"])
        self.assertEqual(local.source, "local")
        local_command = console_maps.serve_command(local)
        self.assertIn("--map-root", local_command)
        self.assertIn("--robot", local_command)
        self.assertIn("--pcd=survey", local_command)
        self.assertIn("--tomogram=survey_pct", local_command)
        self.assertNotIn("-L", local_command)
        with patch.dict(os.environ, {"A2W_MAP_SOURCE": "ssh"}):
            forwarded = console_maps.parse_args(["serve", "--robot", "dog"])
        self.assertEqual(console_maps.serve_command(forwarded)[-4:],
                         ["-L", "127.0.0.1:8767:127.0.0.1:8767", "--", "dog"])

    def test_console_launch_uses_only_a_complete_current_contract(self):
        requested = self.requested()
        arguments = console_maps.parse_args(
            ["nav", "--robot", "dog", "--robot-ws", "/robot", "--", "--no-ready"]
        )
        old = json.dumps({"pcd": {}, "tomogram": {}}).encode()
        with patch.object(console_maps, "urlopen", return_value=io.BytesIO(old)), patch.object(
            console_maps.subprocess, "run"
        ) as ssh:
            with self.assertRaisesRegex(ValueError, "地图契约"):
                console_maps.start_navigation(arguments)
            ssh.assert_not_called()
        new = json.dumps({"mapContract": requested}).encode()
        with patch.object(console_maps, "urlopen", return_value=io.BytesIO(new)), patch.object(
            console_maps.subprocess, "run", return_value=subprocess.CompletedProcess([], 7)
        ) as ssh:
            self.assertEqual(console_maps.start_navigation(arguments), 7)
        self.assertEqual(json.loads(ssh.call_args.kwargs["input"]), requested)
        self.assertIn("launch --ws /robot -- --no-ready", ssh.call_args.args[0][-1])


if __name__ == "__main__":
    unittest.main()
