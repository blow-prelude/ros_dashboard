import http.client
import importlib.util
import json
import math
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor


@unittest.skipUnless(importlib.util.find_spec("rclpy"), "需要 ROS 2 Humble 环境")
class PlannerParametersTest(unittest.TestCase):
    def setUp(self):
        import rclpy
        from deploy.a2w import planner_params
        from rclpy.context import Context
        from rclpy.executors import MultiThreadedExecutor
        from rclpy.signals import SignalHandlerOptions

        self.rclpy = rclpy
        self.context = Context()
        rclpy.init(context=self.context, domain_id=219, signal_handler_options=SignalHandlerOptions.NO)
        self.addCleanup(self.context.try_shutdown)
        self.executor = MultiThreadedExecutor(num_threads=4, context=self.context)
        self.reader = planner_params.PlannerParameterReader(self.make_node("a2w_planner_params", False))
        self.server = planner_params.PlannerParameterServer(("127.0.0.1", 0), self.reader)
        self.addCleanup(self.server.server_close)

    def make_node(self, name, start_parameter_services=True):
        node = self.rclpy.create_node(name, context=self.context, start_parameter_services=start_parameter_services)
        self.executor.add_node(node)
        self.addCleanup(node.destroy_node)
        return node

    def start_server(self, ready_nodes=()):
        ros_thread = threading.Thread(target=self.executor.spin, daemon=True)
        ros_thread.start()
        self.addCleanup(ros_thread.join, 5)
        self.addCleanup(self.executor.shutdown)
        for name in ready_nodes:
            self.assertTrue(self.reader.clients[f"/{name}"].wait_for_service(timeout_sec=5), name)
        http_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        http_thread.start()
        self.addCleanup(http_thread.join, 5)
        self.addCleanup(self.server.shutdown)

    def fetch(self, option, method="GET"):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            conn.request(method, f"/api/a2w/planner-params/{option}")
            response = conn.getresponse()
            payload = response.read()
            return response.status, json.loads(payload) if response.status == 200 else None
        finally:
            conn.close()

    def test_both_get_options_read_only_allowlisted_scalar_values(self):
        planner = self.make_node("pct_planner")
        planner.declare_parameter("tomogram", "survey.pickle")
        planner.declare_parameter("optimize_path", False)
        planner.declare_parameter("plan_timeout", 0)
        planner.declare_parameter("route_height_offset", math.nan)
        planner.declare_parameter("frame_id", ["bad-type"])
        planner.declare_parameter("private_token", "ignored")
        mission = self.make_node("pct_path_mission")
        mission.declare_parameter("use_localizer", False)
        mission.declare_parameter("spawn_z", 0.35)
        controller = self.make_node("scan_planner_node")
        controller.declare_parameter("optimization.dist0", 0.08)
        adapter = self.make_node("scan_velocity_adapter")
        adapter.declare_parameter("use_goal_z", True)
        self.start_server(["pct_planner", "pct_path_mission", "scan_planner_node", "scan_velocity_adapter"])

        self.assertEqual(self.fetch("pct"), (200, {
            "values": {
                "/pct_planner.tomogram": "survey.pickle",
                "/pct_planner.optimize_path": False,
                "/pct_planner.plan_timeout": 0,
                "/pct_path_mission.use_localizer": False,
                "/pct_path_mission.spawn_z": 0.35,
            },
            "unavailableNodes": {},
        }))
        self.assertEqual(self.fetch("scan"), (200, {
            "values": {
                "/scan_planner_node.optimization.dist0": 0.08,
                "/scan_velocity_adapter.use_goal_z": True,
            },
            "unavailableNodes": {},
        }))

    def test_reports_unready_nodes_and_rejects_non_endpoint_requests(self):
        planner = self.make_node("pct_planner")
        planner.declare_parameter("tomogram", "survey")
        self.start_server(["pct_planner"])

        self.assertEqual(self.fetch("pct"), (200, {
            "values": {"/pct_planner.tomogram": "survey"},
            "unavailableNodes": {"/pct_path_mission": "not_ready"},
        }))
        self.assertEqual(self.fetch("scan"), (200, {
            "values": {},
            "unavailableNodes": {"/scan_planner_node": "not_ready", "/scan_velocity_adapter": "not_ready"},
        }))
        for option in ("other", "pct/", "pct?names=private_token"):
            with self.subTest(option=option):
                self.assertEqual(self.fetch(option)[0], 404)
        for method in ("HEAD", "POST", "PUT"):
            with self.subTest(method=method):
                self.assertGreaterEqual(self.fetch("pct", method)[0], 400)

    def test_each_option_keeps_ready_node_values_at_the_shared_deadline(self):
        from rcl_interfaces.srv import GetParameters

        unblock = threading.Event()

        def stall_service(request, response):
            unblock.wait(timeout=5)
            return response

        for name in ("pct_planner", "scan_planner_node"):
            node = self.make_node(name, False)
            node.create_service(GetParameters, f"/{name}/get_parameters", stall_service)
        self.make_node("pct_path_mission").declare_parameter("finish_dist", 0.9)
        self.make_node("scan_velocity_adapter").declare_parameter("max_vx", 0.8)
        self.start_server(["pct_planner", "pct_path_mission", "scan_planner_node", "scan_velocity_adapter"])
        self.addCleanup(unblock.set)

        with ThreadPoolExecutor() as pool:
            started = time.monotonic()
            pct = pool.submit(self.fetch, "pct")
            scan = pool.submit(self.fetch, "scan")
            self.assertEqual(pct.result(), (200, {
                "values": {"/pct_path_mission.finish_dist": 0.9},
                "unavailableNodes": {"/pct_planner": "timeout"},
            }))
            self.assertEqual(scan.result(), (200, {
                "values": {"/scan_velocity_adapter.max_vx": 0.8},
                "unavailableNodes": {"/scan_planner_node": "timeout"},
            }))
            elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, 2.8)
            self.assertLess(elapsed, 4.0)


if __name__ == "__main__":
    unittest.main()
