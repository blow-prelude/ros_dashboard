#!/usr/bin/env python3
"""Expose the A2W planner parameter allowlists over a loopback HTTP endpoint."""

import json
import logging
import math
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import rclpy
from rcl_interfaces.msg import ParameterType
from rcl_interfaces.srv import GetParameters
from rclpy.executors import SingleThreadedExecutor
from rclpy.qos import qos_profile_parameters
from rclpy.signals import SignalHandlerOptions


PARAMETERS = {
    "pct": {
        "/pct_planner": (
            "tomogram", "frame_id", "optimize_path", "astar_cost_threshold",
            "step_cost_weight", "gateway_cost_delta", "gateway_height_delta",
            "layer_change_max_height", "costly_gateway_max_height", "route_simplify_epsilon",
            "route_height_offset", "map_load_timeout", "plan_timeout", "odom_max_age",
        ),
        "/pct_path_mission": (
            "finish_dist", "finish_dist_z", "use_localizer", "realign_lookahead_m",
            "realign_replan_trans", "realign_replan_z", "realign_replan_yaw",
            "spawn_x", "spawn_y", "spawn_z", "spawn_yaw", "odom_max_age",
        ),
    },
    "scan": {
        "/scan_planner_node": (
            "grid_map.double_cylinder_radius", "grid_map.double_cylinder_offset",
            "grid_map.obstacles_inflation_z_up", "grid_map.obstacles_inflation_z_down",
            "grid_map.collision_check_enabled", "grid_map.self_filter_radius",
            "grid_map.self_filter_height", "fsm.finish_dist", "fsm.finish_dist_z",
            "grid_map.ignore_traversable_occupied", "grid_map.traversable_ground_min_range",
            "grid_map.traversable_ground_radius", "grid_map.traversable_height",
            "grid_map.sliding_map_size_x", "grid_map.sliding_map_size_y",
            "grid_map.sliding_map_size_z", "grid_map.resolution", "fsm.planning_horizon",
            "manager.max_vel", "optimization.dist0",
        ),
        "/scan_velocity_adapter": (
            "finish_dist", "finish_dist_z", "use_goal_z", "goal_slowdown_distance",
            "max_vx", "max_vy", "max_vyaw", "time_forward", "heading_error_threshold",
        ),
    },
}
ROUTES = {f"/api/a2w/planner-params/{server_id}": server_id for server_id in PARAMETERS}
MAX_PARAMETERS = 64
TIMEOUT_S = 3.0
LOGGER = logging.getLogger(__name__)


def scalar(value):
    if value.type == ParameterType.PARAMETER_BOOL:
        return value.bool_value
    if value.type == ParameterType.PARAMETER_INTEGER:
        return value.integer_value
    if value.type == ParameterType.PARAMETER_DOUBLE and math.isfinite(value.double_value):
        return value.double_value
    if value.type == ParameterType.PARAMETER_STRING:
        return value.string_value
    return None


class PlannerParameterReader:
    def __init__(self, node):
        self.clients = {}
        for group in PARAMETERS.values():
            for node_name, names in group.items():
                if len(names) > MAX_PARAMETERS:
                    raise ValueError(f"Too many allowed parameters for {node_name}")
                self.clients[node_name] = node.create_client(
                    GetParameters, f"{node_name}/get_parameters", qos_profile=qos_profile_parameters,
                )

    def query(self, server_id):
        deadline = time.monotonic() + TIMEOUT_S
        values = {}
        unavailable = {}
        completed = queue.Queue()
        pending = {}

        def request(node_name, names):
            future = self.clients[node_name].call_async(GetParameters.Request(names=names))
            pending[future] = (node_name, names)
            future.add_done_callback(completed.put)

        for node_name, names in PARAMETERS[server_id].items():
            try:
                if self.clients[node_name].service_is_ready():
                    request(node_name, names)
                else:
                    unavailable[node_name] = "not_ready"
            except Exception as error:
                LOGGER.warning("Parameter request failed for %s: %s", node_name, error)
                unavailable[node_name] = "error"

        while pending:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                future = completed.get(timeout=remaining)
            except queue.Empty:
                break
            node_name, names = pending.pop(future)
            try:
                result = future.result().values
                if not result and len(names) > 1:
                    # Humble rclpy drops a whole response when one name is undeclared.
                    for name in names:
                        request(node_name, (name,))
                elif result:
                    if len(result) != len(names):
                        raise ValueError("GetParameters returned an unexpected number of values")
                    for name, value in zip(names, result):
                        item = scalar(value)
                        if item is not None:
                            values[f"{node_name}.{name}"] = item
            except Exception as error:
                LOGGER.warning("Parameter response failed for %s: %s", node_name, error)
                unavailable[node_name] = "error"

        for future, (node_name, _) in pending.items():
            unavailable.setdefault(node_name, "timeout")
            self.clients[node_name].remove_pending_request(future)

        return {"values": values, "unavailableNodes": unavailable}


class PlannerParameterHandler(BaseHTTPRequestHandler):
    timeout = 5

    def do_GET(self):
        server_id = ROUTES.get(self.path)
        if server_id is None:
            self.send_error(404)
            return

        payload = json.dumps(self.server.reader.query(server_id), allow_nan=False).encode("utf-8")
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            return  # The browser can cancel a query when switching cards or disconnecting.


class PlannerParameterServer(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address, reader):
        self.reader = reader
        super().__init__(address, PlannerParameterHandler)


def main():
    rclpy.init(signal_handler_options=SignalHandlerOptions.NO)
    node = rclpy.create_node("a2w_planner_params", start_parameter_services=False)
    reader = PlannerParameterReader(node)
    executor = SingleThreadedExecutor()
    executor.add_node(node)
    worker = threading.Thread(target=executor.spin, name="a2w-planner-params-ros")
    worker.start()
    try:
        with PlannerParameterServer(("127.0.0.1", 8768), reader) as server:
            print("A2W 参数查询 127.0.0.1:8768", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        return
    finally:
        executor.shutdown()
        worker.join()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
