"""Loopback HTTP API and ROS graph observer for the remote map saver."""

import argparse
import hashlib
import hmac
import ipaddress
import json
import logging
import math
import os
import posixpath
import re
import select
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath

from pcd_exporter import (CloudCache, SERVICE_TYPES, decode_pointcloud, point_transform,
                          service_class, service_ready, valid_basename, write_binary_pcd)
from save_worker import (HERE, JOB_ID, TERMINAL, JobError, Storage, elapsed, load_json,
                         regular_stat, request_cancel, set_status, utc)

LOG = logging.getLogger("map_saver")
PREFIX = "/api/map-save"
BODY_LIMIT = 4096
RESPONSE_LIMIT = 65536
CONTENT_TYPE = re.compile(r"application/json(?:[ \t]*;[ \t]*charset=utf-8)?", re.I | re.ASCII)
CLIENT_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
FRAME_ID = re.compile(r"[A-Za-z0-9_/.-]{1,128}")
PATH_LIMIT = 512
WORKER = [sys.executable, "-B", str(HERE / "save_worker.py")]


def fail(code, message, status=400):
    raise JobError(code, message, http=status)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError(f"Invalid JSON number: {value}")


def decode_json(value):
    return json.loads(value, object_pairs_hook=unique_object, parse_constant=reject_constant)


def config_number(config, key, lower=0, *, inclusive=False, integer=False, maximum=None):
    value = config[key]
    kinds = (int,) if integer else (int, float)
    if (type(value) not in kinds or not math.isfinite(value) or value < lower
            or (value == lower and not inclusive) or (maximum is not None and value > maximum)):
        raise ValueError(f"Invalid configuration value: {key}")
    return value


def config_bool(config, key, default=None):
    if key not in config and default is not None:
        config[key] = default
    if type(config[key]) is not bool:
        raise ValueError(f"Expected a boolean configuration value: {key}")


def config_path(value, label):
    if (not isinstance(value, str) or not value.startswith("/") or value.startswith("//")
            or posixpath.normpath(value) != value or len(value) > PATH_LIMIT
            or any(ord(ch) < 32 for ch in value)):
        raise ValueError(f"{label} must be a normalized absolute path")


def config_frame(value):
    if value is not None and (not isinstance(value, str) or not FRAME_ID.fullmatch(value)):
        raise ValueError("Invalid configured frame ID")


def load_config(path):
    # JSON is a YAML 1.2 subset, keeping daemon startup free of a YAML dependency.
    config = decode_json(Path(path).read_text(encoding="utf-8"))
    robot = config["robot_instance_id"]
    if not isinstance(robot, str) or not CLIENT_ID.fullmatch(robot):
        raise ValueError("Invalid robot_instance_id")
    ros = config.setdefault("ros", {})
    config_bool(ros, "use_sim_time", False)
    if ros.get("domain_id") is not None:
        config_number(ros, "domain_id", inclusive=True, integer=True, maximum=232)
    if ros.get("rmw_implementation") is not None and not CLIENT_ID.fullmatch(ros["rmw_implementation"]):
        raise ValueError("Invalid RMW implementation")

    storage = config["storage"]
    paths = [storage[key] for key in ("pcd_dir", "pickle_dir", "state_dir")]
    for value in paths:
        config_path(value, "Storage directory")
        if value == "/" or ".map_save_stage" in PurePosixPath(value).parts:
            raise ValueError("Invalid map storage directory")
    if paths[2] in paths[:2]:
        raise ValueError("The state directory must be separate from artifact directories")
    config_bool(storage, "write_meta_json")
    config_frame(storage.get("metadata_required_frame"))
    config_frame(storage.get("existing_pcd_frame_id"))

    export = config["pcd_export"]
    order = export["strategy_order"]
    strategies = {*SERVICE_TYPES, "pointcloud_topic"}
    if (not isinstance(order, list) or not set(order) <= strategies or len(order) != len(set(order))):
        raise ValueError("Invalid PCD export strategy order")
    config_number(export, "timeout_sec")
    for strategy in strategies:
        options = export.setdefault(strategy, {})
        config_bool(options, "enabled", False)
        if not options["enabled"]:
            continue
        if strategy == "pointcloud_topic":
            if (options["mode"] not in ("single_frame", "accumulate")
                    or options["qos_reliability"] not in ("reliable", "best_effort")
                    or options["qos_durability"] not in ("volatile", "transient_local")
                    or not FRAME_ID.fullmatch(options["topic_name"]) or not options["topic_name"].startswith("/")):
                raise ValueError("Invalid PointCloud2 subscription")
            config_number(options, "max_points", integer=True)
            config_number(options, "accumulate_window_sec")
            config_number(options, "voxel_size_m", 1e-12)
            config_frame(options.get("target_frame"))
        else:
            owners = options["allowed_owners"]
            if (not FRAME_ID.fullmatch(options["service_name"]) or not options["service_name"].startswith("/")
                    or not isinstance(owners, list) or not owners
                    or any(not FRAME_ID.fullmatch(owner) or not owner.startswith("/") for owner in owners)):
                raise ValueError("Service adapters require a service name and absolute allowed node names")
            config_frame(options.setdefault("frame_id", "map"))
            if strategy == "trigger_service":
                config_path(options["expected_source_file"], "Trigger source")
                source = PurePosixPath(options["expected_source_file"])
                if source.name in ("", ".", "..") or source.suffix.lower() != ".pcd":
                    raise ValueError("Trigger requires a preconfigured source PCD")
                config_bool(options, "is_dedicated_staging_file", False)

    tomo = config["tomogram"]
    if tomo.get("python_executable"):
        config_path(tomo["python_executable"], "Tomogram Python executable")
    tomo.setdefault("python_executable", None)
    if tomo["backend"] not in ("auto", "cupy", "numpy_cpu"):
        raise ValueError("Invalid tomogram backend")
    config_bool(tomo, "numpy_cpu_enabled")
    config_number(tomo, "build_timeout_sec")
    config_number(tomo, "max_grid_cells", integer=True)
    scenes = tomo["scenes"]
    if (not isinstance(scenes, dict) or len(scenes) > 32 or tomo["default_scene"] not in scenes
            or any(not valid_basename(key) for key in scenes)):
        raise ValueError("Invalid tomogram scene catalog")
    for key in ("clearance_weight", "slope_weight", "step_weight"):
        config_number(tomo["cost"], key, inclusive=True)
    for key in ("standing_slope_factor", "distance_influence_factor"):
        config_number(tomo["cost"], key)
    for scene in scenes.values():
        mapping, trav = scene["map"], scene["trav"]
        for key in ("resolution", "slice_dh"):
            config_number(mapping, key)
        config_number(mapping, "ground_h", -3.4e38, maximum=3.4e38)
        config_bool(mapping, "keep_all_slices")
        config_bool(mapping, "fill_holes")
        config_number(mapping, "fill_holes_distance", inclusive=True)
        config_number(trav, "kernel_size", integer=True)
        config_number(trav, "interval_min", inclusive=True)
        config_number(trav, "interval_free")
        config_number(trav, "slope_max", maximum=math.nextafter(math.pi / 2, 0))
        for key in ("step_max", "cost_barrier", "safe_margin"):
            config_number(trav, key)
        config_number(trav, "standable_ratio", inclusive=True, maximum=1)
        config_number(trav, "inflation", inclusive=True)
    return config


def apply_ros_environment(config):
    ros = config["ros"]
    for key, env in (("domain_id", "ROS_DOMAIN_ID"), ("rmw_implementation", "RMW_IMPLEMENTATION")):
        if ros.get(key) is not None:
            os.environ[env] = str(ros[key])


def validate_token(token):
    text = token or ""
    encoded = text.encode("utf-8")
    if len(encoded) < 32 or text != text.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise ValueError("MAP_SAVE_TOKEN must contain at least 32 bytes and no surrounding whitespace or control characters")
    return encoded


def child_environment():
    env = dict(os.environ)
    env.pop("MAP_SAVE_TOKEN", None)
    return env


def normalize_request(payload, config):
    fields = {"clientRequestId", "expectedRobotInstanceId", "format", "mapName", "overwrite",
              "expectedConflictVersions", "allowOverwriteNodeSource", "source", "scene"}
    if not isinstance(payload, dict) or not payload.keys() <= fields:
        fail("INVALID_REQUEST", "Expected a map save request object with known fields")
    if not isinstance(payload.get("clientRequestId"), str) or not CLIENT_ID.fullmatch(payload["clientRequestId"]):
        fail("INVALID_REQUEST", "Invalid clientRequestId")
    if not isinstance(payload.get("expectedRobotInstanceId"), str) or not payload["expectedRobotInstanceId"]:
        fail("INVALID_REQUEST", "expectedRobotInstanceId is required")
    if payload["expectedRobotInstanceId"] != config["robot_instance_id"]:
        fail("ROBOT_MISMATCH", "The gateway targets a different robot instance", 409)
    name = payload.get("mapName")
    if not valid_basename(name):
        fail("INVALID_REQUEST", "Invalid map basename")
    fmt, source = payload.get("format"), payload.get("source")
    if fmt not in ("pcd", "pickle") or source not in ("live_mapping", "existing_pcd"):
        fail("INVALID_REQUEST", "Invalid format or source")
    if source == "existing_pcd" and fmt != "pickle":
        fail("INVALID_REQUEST", "existing_pcd is available for Pickle conversion")
    overwrite, allow_node = payload.get("overwrite"), payload.get("allowOverwriteNodeSource", False)
    if type(overwrite) is not bool or type(allow_node) is not bool:
        fail("INVALID_REQUEST", "Invalid overwrite flags")
    versions = payload.get("expectedConflictVersions", {})
    destinations = ({name + ".pcd"} if source == "live_mapping" else set())
    if fmt == "pickle":
        destinations.update((name + ".pickle", name + ".meta.json"))
    if (not isinstance(versions, dict) or not versions.keys() <= destinations
            or any(not isinstance(v, str) or not re.fullmatch(r"[0-9]{1,20}:-?[0-9]{1,20}", v)
                   for v in versions.values()) or (versions and not overwrite)):
        fail("INVALID_REQUEST", "Invalid expectedConflictVersions")
    result = {**payload, "expectedConflictVersions": versions, "allowOverwriteNodeSource": allow_node}
    if fmt == "pickle":
        scene = payload.get("scene", config["tomogram"]["default_scene"])
        if not isinstance(scene, str) or scene not in config["tomogram"]["scenes"]:
            fail("INVALID_REQUEST", "Unknown tomogram scene")
        result["scene"] = scene
    elif "scene" in payload:
        fail("INVALID_REQUEST", "A tomogram scene is available for Pickle conversion")
    return result


class Observer:
    def __init__(self, config):
        self.config = config
        self.export = config["pcd_export"]
        self.cloud = self.export["pointcloud_topic"]
        self.cloud_lock = threading.Lock()
        self.cache = CloudCache(self.cloud) if self.cloud["enabled"] else None
        self.ready = ()
        self.cloud_stats = (0, None)
        self.clock_stamp = None
        self.reason = "ROS 2 observer is starting"
        self.last_cloud_warning = float("-inf")
        self.problem = ""
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True, name="ROS map observer")
        self.thread.start()

    def run(self):
        try:
            import rclpy
            from rclpy.executors import SingleThreadedExecutor
            from rclpy.node import NodeNameNonExistentError
            from rclpy.parameter import Parameter
            from rclpy.signals import SignalHandlerOptions
        except ImportError:
            self.reason = "ROS 2 Python is unavailable"
            return
        context = rclpy.Context()
        executor = node = None
        try:
            rclpy.init(args=[], context=context, signal_handler_options=SignalHandlerOptions.NO)
            executor = SingleThreadedExecutor(context=context)
            node = rclpy.create_node(f"map_saver_observer_{os.getpid()}", context=context,
                                     parameter_overrides=[Parameter("use_sim_time", value=self.config["ros"]["use_sim_time"])])
            executor.add_node(node)
            clients = {}
            for strategy in self.export["strategy_order"]:
                opts = self.export[strategy]
                if strategy in SERVICE_TYPES and opts["enabled"]:
                    try:
                        clients[strategy] = node.create_client(service_class(strategy), opts["service_name"])
                    except ImportError:
                        LOG.warning("ROS service interface is unavailable for %s", strategy)
            if self.cache:
                try:
                    self.subscribe(node)
                except ImportError:
                    LOG.warning("ROS PointCloud2 or TF interface is unavailable")
            self.reason = "No configured live map source is ready"
            next_check = 0
            while not self.stop.is_set():
                executor.spin_once(timeout_sec=0.15)
                now = time.monotonic()
                if now < next_check:
                    continue
                next_check = now + 0.25
                ready = []
                for strategy, client in clients.items():
                    try:
                        if service_ready(node, client, strategy, self.export[strategy]):
                            ready.append(strategy)
                    except NodeNameNonExistentError:
                        continue
                if self.cache:
                    self.cloud_stats = self.cache.describe(now)
                    if self.cloud_stats[0]:
                        ready.append("pointcloud_topic")
                self.ready = tuple(strategy for strategy in self.export["strategy_order"] if strategy in ready)
        except Exception:
            self.reason = "ROS 2 observer stopped"
            LOG.exception("ROS map observation failed")
        finally:
            self.ready = ()
            if executor is not None:
                executor.shutdown()
            if node is not None:
                node.destroy_node()
            context.try_shutdown()

    def subscribe(self, node):
        from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy, qos_profile_sensor_data
        from rclpy.time import Time
        from rosgraph_msgs.msg import Clock
        from sensor_msgs.msg import PointCloud2
        from tf2_ros import Buffer, TransformException, TransformListener

        buffer = Buffer(node=node)
        listener = TransformListener(buffer, node)
        target = self.cloud.get("target_frame")

        def seconds(stamp):
            return stamp.sec + stamp.nanosec * 1e-9

        def clock_callback(msg):
            current = seconds(msg.clock)
            if self.clock_stamp is not None and current < self.clock_stamp - 2.0:
                buffer.clear()
                with self.cloud_lock:
                    self.cache.reset()
            self.clock_stamp = current

        def callback(msg):
            frame = msg.header.frame_id
            stamp = seconds(msg.header.stamp)
            try:
                with self.cloud_lock:
                    if self.cache.stamp is not None and stamp < self.cache.stamp - 2.0:
                        buffer.clear()
                        self.cache.reset()
                    if not FRAME_ID.fullmatch(frame):
                        raise ValueError("PointCloud2 has no valid frame")
                    if self.cache.mode == "single_frame" and msg.width * msg.height > self.cache.limit:
                        raise ValueError("PointCloud2 frame exceeds max_points")
                    transform = None
                    if target and target != frame:
                        if stamp == 0:
                            raise ValueError("PointCloud2 has no timestamp for TF")
                        message = buffer.lookup_transform(target, frame, Time.from_msg(msg.header.stamp))
                        transform = point_transform(message.transform)
                    points, intensity = decode_pointcloud(msg, transform)
                    self.cache.add(points, target or frame, stamp, time.monotonic(), intensity)
                    self.problem = ""
            except (ValueError, TransformException) as exc:
                self.problem = str(exc)[:240]
                now = time.monotonic()
                if now - self.last_cloud_warning >= 5:
                    LOG.warning("PointCloud2 rejected: %s", self.problem)
                    self.last_cloud_warning = now

        qos = QoSProfile(depth=1,
                         reliability=ReliabilityPolicy[self.cloud["qos_reliability"].upper()],
                         durability=DurabilityPolicy[self.cloud["qos_durability"].upper()])
        node.create_subscription(Clock, "/clock", clock_callback, qos_profile_sensor_data)
        node.create_subscription(PointCloud2, self.cloud["topic_name"], callback, qos)
        self.tf_listener = listener

    def snapshot(self):
        with self.cloud_lock:
            return self.cache.snapshot(time.monotonic())

    def needs_node_confirmation(self, strategy):
        if strategy != "trigger_service":
            return False
        trigger = self.export[strategy]
        return not trigger["is_dedicated_staging_file"] and os.path.lexists(trigger["expected_source_file"])

    def capability(self):
        ready = self.ready
        strategy = ready[0] if ready else None
        note = None
        if strategy == "pointcloud_topic":
            count, window = self.cloud_stats
            description = f"PointCloud2 {self.cloud['topic_name']}"
            if window is None:
                note = f"{count} points in the latest frame"
            else:
                maximum, covered = window
                note = f"{count} points covering {covered:.1f}s of a rolling {maximum:g}s window"
        elif strategy:
            description = f"{strategy} {self.export[strategy]['service_name']}"
        else:
            description = self.problem or self.reason
        result = {"ready": strategy is not None, "activeStrategy": strategy, "sourceDescription": description,
                  "requiresNodeSourceOverwriteConfirm": self.needs_node_confirmation(strategy)}
        if note:
            result["coverageNote"] = note
        return result


def read_handshake(fd):
    deadline = time.monotonic() + 2
    data = bytearray()
    while len(data) < RESPONSE_LIMIT:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            break
        part = os.read(fd, min(4096, RESPONSE_LIMIT - len(data)))
        if not part:
            break
        data.extend(part)
        if data.endswith(b"\n"):
            return json.loads(data)
    fail("WORKER_UNAVAILABLE", "The save worker did not complete its handshake", 503)


class Coordinator:
    def __init__(self, config, stack):
        self.config = config
        self.state = Storage(config["storage"], stack).state
        self.admission = threading.Lock()
        self.stop = threading.Event()
        self.worker = None
        self.supervisor = None
        self.recovering = True
        self.recovery_error = None
        self.tomo = self.tomo_status(False, None, "Checking tomogram environment")
        self.observer = Observer(config)
        self.recovery_thread = threading.Thread(target=self.recover, daemon=True, name="Map save recovery")
        self.probe_thread = threading.Thread(target=self.probe, daemon=True, name="Tomogram environment probe")
        self.recovery_thread.start()
        self.probe_thread.start()

    def tomo_status(self, available, backend, reason):
        settings = self.config["tomogram"]
        return {"available": available, "backend": backend, "defaultScene": settings["default_scene"],
                "scenes": list(settings["scenes"]), "unavailableReason": reason}

    def probe(self):
        settings = self.config["tomogram"]
        while not self.stop.is_set():
            try:
                check = subprocess.run([settings["python_executable"] or sys.executable, "-B",
                                        str(HERE / "tomogram_builder.py"), "--probe"],
                                       input=json.dumps(settings), capture_output=True, text=True, timeout=10,
                                       env=child_environment())
                result = json.loads(check.stdout)
                ready = check.returncode == 0 and result["available"]
                self.tomo = self.tomo_status(ready, result.get("backend") if ready else None,
                                             None if ready else result["error"])
            except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
                self.tomo = self.tomo_status(False, None, str(exc)[:500])
            self.stop.wait(30)

    def recovery_attempt(self):
        return subprocess.run([*WORKER, "--recover"], input=json.dumps({"config": self.config}),
                              text=True, start_new_session=True, timeout=60, env=child_environment()).returncode

    def recover(self):
        self.recovering = True
        try:
            while not self.stop.is_set():
                status = self.recovery_attempt()
                if status == 0:
                    self.recovery_error = None
                    break
                if status != 75:
                    self.recovery_error = "Map save recovery could not complete"
                    LOG.error(self.recovery_error)
                    break
                self.stop.wait(0.5)
        except (OSError, subprocess.TimeoutExpired):
            self.recovery_error = "Map save recovery could not start or timed out"
            LOG.exception(self.recovery_error)
        finally:
            self.recovering = False

    def records(self):
        active = load_json(self.state, "inflight.json")
        history = load_json(self.state, "history.json", [])
        if active and any(item["job"]["jobId"] == active["job"]["jobId"] for item in history):
            active = None
        return active, history

    def status(self):
        active, history = self.records()
        storage = self.config["storage"]
        return {"supported": True, "robotInstanceId": self.config["robot_instance_id"],
                "defaultPaths": {"pcdDirLabel": storage["pcd_dir"], "pickleDirLabel": storage["pickle_dir"]},
                "pcdExport": self.observer.capability(), "tomogram": self.tomo,
                "activeJob": self.public_job(active) if active else None,
                "recentJobs": [self.public_job(item) for item in history]}

    @staticmethod
    def public_job(record):
        job = dict(record["job"])
        job["elapsedSec"] = elapsed(job)
        return job

    def job(self, job_id):
        active, history = self.records()
        records = ([active] if active else []) + history
        for record in records:
            if record["job"]["jobId"] == job_id:
                return self.public_job(record)
        fail("JOB_NOT_FOUND", "The save job does not exist or has expired", 404)

    def cancel(self, job_id):
        job = self.job(job_id)
        if job["status"] in TERMINAL:
            fail("CANCEL_NOT_ALLOWED", "The job already finished", 409)
        changed = request_cancel(self.state, job_id)
        if changed is None:
            fail("CANCEL_NOT_ALLOWED", "The job already finished", 409)
        changed["elapsedSec"] = elapsed(changed)
        return changed

    def submit(self, payload):
        request = normalize_request(payload, self.config)
        hashed = hashlib.sha256(json.dumps(request, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        with self.admission:
            active, history = self.records()
            records = ([active] if active else []) + history
            for record in records:
                if record["job"]["clientRequestId"] == request["clientRequestId"]:
                    if record["requestHash"] != hashed:
                        fail("IDEMPOTENCY_CONFLICT", "clientRequestId was used for another request", 409)
                    return self.public_job(record)
            if self.recovering:
                fail("LOCK_BUSY", "Map save recovery is using or waiting for the writer lock", 409)
            if self.recovery_error:
                fail("WORKER_UNAVAILABLE", self.recovery_error, 503)
            if active or self.worker is not None:
                fail("JOB_IN_PROGRESS", "Another map save is in progress", 409)
            if request["format"] == "pickle" and not self.tomo["available"]:
                fail("TOMOGRAM_ENV_UNAVAILABLE", self.tomo["unavailableReason"], 503)
            strategies = list(self.observer.ready) if request["source"] == "live_mapping" else []
            # Check this again in the worker immediately before invoking Trigger.
            node_confirm = bool(strategies) and self.observer.needs_node_confirmation(strategies[0])
            job = {key: request[key] for key in ("clientRequestId", "format", "mapName", "source", "scene")
                   if key in request}
            job.update(jobId=uuid.uuid4().hex, startedAt=utc(), cancelRequested=False, artifacts=[])
            set_status(job, "queued")
            spec = {"config": self.config, "request": request, "requestHash": hashed, "job": job,
                    "strategies": strategies, "nodeConfirmRequired": node_confirm}
            self.start_worker(spec)
            return job

    def start_worker(self, spec):
        with ExitStack() as stack:
            snapshot_file = None
            if "pointcloud_topic" in spec["strategies"]:
                snapshot = self.observer.snapshot()
                if snapshot is None:
                    spec["strategies"].remove("pointcloud_topic")
                else:
                    snapshot_file = stack.enter_context(tempfile.TemporaryFile(
                        dir=f"/proc/self/fd/{self.state}"))
                    write_binary_pcd(snapshot_file, snapshot.points, len(snapshot.points),
                                     snapshot.frame_id, snapshot.intensity)
                    snapshot_file.seek(0)
                    spec["snapshot"] = {"frameId": snapshot.frame_id, "pointCount": len(snapshot.points),
                                        "startStamp": snapshot.start_stamp, "endStamp": snapshot.end_stamp}
            job_input = stack.enter_context(tempfile.TemporaryFile(dir=f"/proc/self/fd/{self.state}"))
            job_input.write(json.dumps(spec, allow_nan=False).encode())
            job_input.seek(0)
            read_handshake_fd, write_handshake_fd = os.pipe()
            try:
                read_progress_fd, write_progress_fd = os.pipe()
            except BaseException:
                os.close(read_handshake_fd)
                os.close(write_handshake_fd)
                raise
            args = [*WORKER, "--handshake-fd", str(write_handshake_fd), "--progress-fd", str(write_progress_fd)]
            fds = [write_handshake_fd, write_progress_fd]
            if snapshot_file is not None:
                args.extend(("--snapshot-fd", str(snapshot_file.fileno())))
                fds.append(snapshot_file.fileno())
            try:
                proc = subprocess.Popen(args, stdin=job_input, pass_fds=fds, start_new_session=True,
                                        env=child_environment())
            except BaseException:
                os.close(read_handshake_fd)
                os.close(read_progress_fd)
                raise
            finally:
                os.close(write_handshake_fd)
                os.close(write_progress_fd)
            self.worker = proc
            try:
                reply = read_handshake(read_handshake_fd)
            except BaseException:
                self.signal_worker(proc, signal.SIGTERM)
                raise
            finally:
                os.close(read_handshake_fd)
                self.supervisor = threading.Thread(target=self.supervise,
                                                   args=(proc, read_progress_fd, spec["request"]),
                                                   daemon=False, name="Map save supervisor")
                self.supervisor.start()
            if not reply["accepted"]:
                error = reply["error"]
                raise JobError(error["code"], error["message"], error.get("conflicts"), http=error["status"])

    @staticmethod
    def signal_worker(proc, sig):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            pass

    def supervise(self, proc, progress, request):
        budget = self.config["pcd_export"]["timeout_sec"] + 30
        if request["format"] == "pickle":
            budget += self.config["tomogram"]["build_timeout_sec"]
        deadline = time.monotonic() + budget
        terminate_at = None
        try:
            while proc.poll() is None:
                if self.stop.is_set() or time.monotonic() >= deadline:
                    if terminate_at is None:
                        self.signal_worker(proc, signal.SIGTERM)
                        terminate_at = time.monotonic() + 10
                    elif time.monotonic() >= terminate_at:
                        self.signal_worker(proc, signal.SIGKILL)
                if progress is not None and select.select([progress], [], [], 0.15)[0]:
                    if not os.read(progress, 8192):
                        os.close(progress)
                        progress = None
                elif progress is None:
                    time.sleep(0.15)
            if proc.returncode not in (0, 75):
                self.signal_worker(proc, signal.SIGKILL)
        finally:
            if progress is not None:
                os.close(progress)
            with self.admission:
                needs_recovery = proc.returncode != 0 and load_json(self.state, "inflight.json") is not None
                if needs_recovery:
                    self.recovering = True
                self.worker = None
            if needs_recovery:
                self.recover()

    def close(self):
        self.stop.set()
        self.observer.stop.set()
        self.probe_thread.join()
        self.recovery_thread.join()
        if self.supervisor is not None:
            self.supervisor.join()
        self.observer.thread.join(timeout=2)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, fmt, *args):
        LOG.debug(fmt, *args)

    def respond(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        if len(body) > RESPONSE_LIMIT:
            code = 500
            body = b'{"code":"RESPONSE_TOO_LARGE","message":"Map save response exceeded its size limit"}'
        self.connection.settimeout(5)
        self.close_connection = True
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except ConnectionError:
            LOG.debug("The HTTP peer closed the connection before reading the response")

    def send_error(self, code, message=None, explain=None):
        self.respond(code, {"code": "HTTP_ERROR", "message": message or self.responses[code][0]})

    def headers_checked(self):
        if self.headers.defects or any("\n" in value or "\r" in value
                                       for _, value in self.headers.raw_items()):
            fail("AMBIGUOUS_HEADERS", "Invalid request headers")
        values = {}
        for name in ("X-Map-Save-Token", "Content-Type", "Content-Length", "Transfer-Encoding", "Origin", "Expect"):
            items = self.headers.get_all(name, [])
            if len(items) > 1:
                fail("AMBIGUOUS_HEADERS", f"Repeated {name} header")
            values[name] = items[0].strip(" \t") if items else ""
        token = values["X-Map-Save-Token"].encode("latin-1")
        if not hmac.compare_digest(token, self.server.token):
            fail("FORBIDDEN", "Invalid or missing internal token", 403)
        transfer = values["Transfer-Encoding"].lower()
        length = values["Content-Length"]
        if (transfer and (transfer != "chunked" or "Content-Length" in self.headers)
                or ("Transfer-Encoding" in self.headers and not transfer)
                or ("Content-Length" in self.headers and not re.fullmatch(r"[0-9]+", length))):
            fail("AMBIGUOUS_HEADERS", "Invalid HTTP body framing")
        return values

    def post_framing(self, values):
        if not CONTENT_TYPE.fullmatch(values["Content-Type"]):
            fail("FORBIDDEN", "Content-Type must be application/json", 403)
        length = values["Content-Length"].lstrip("0")
        if len(length) > 4 or int(length or "0") > BODY_LIMIT:
            fail("BODY_TOO_LARGE", "Request body exceeds 4096 bytes", 413)
        return int(length or "0")

    def handle_expect_100(self):
        try:
            values = self.headers_checked()
            if self.command == "POST":
                self.post_framing(values)
        except JobError as exc:
            self.respond(exc.http, exc.error)
            return False
        return super().handle_expect_100()

    def read_body(self, values):
        length = self.post_framing(values)
        body = bytearray()
        deadline = time.monotonic() + 5

        def read(size):
            result = bytearray()
            while len(result) < size:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Request body read timed out")
                self.connection.settimeout(remaining)
                part = self.rfile.read1(min(1024, size - len(result)))
                if not part:
                    fail("INVALID_REQUEST", "Truncated request body")
                result.extend(part)
            return result

        def chunk_line():
            line = bytearray()
            while len(line) < 128 and not line.endswith(b"\n"):
                line.extend(read(1))
            return line

        if values["Transfer-Encoding"]:
            while True:
                line = chunk_line()
                if not re.fullmatch(rb"[0-9A-Fa-f]+(?:;[ -~]+)?\r\n", line):
                    fail("INVALID_REQUEST", "Invalid chunk header")
                size = int(line.split(b";", 1)[0].strip(), 16)
                if size > BODY_LIMIT - len(body):
                    fail("BODY_TOO_LARGE", "Request body exceeds 4096 bytes", 413)
                if not size:
                    if read(2) != b"\r\n":
                        fail("AMBIGUOUS_HEADERS", "Chunk trailers are unsupported")
                    break
                chunk = read(size)
                if read(2) != b"\r\n":
                    fail("INVALID_REQUEST", "Truncated chunk body")
                body.extend(chunk)
        else:
            body = read(length)
        try:
            return decode_json(body.decode("utf-8"))
        except (ValueError, RecursionError) as exc:
            raise JobError("INVALID_REQUEST", "Malformed or ambiguous JSON", http=400) from exc

    def dispatch(self):
        try:
            values = self.headers_checked()
            api = self.server.coordinator
            if self.command == "GET" and self.path == PREFIX + "/status":
                status, payload = 200, api.status()
            elif self.command == "POST" and self.path == PREFIX + "/jobs":
                status, payload = 202, api.submit(self.read_body(values))
            else:
                match = re.fullmatch(PREFIX + r"/jobs/([0-9a-f]{32})(/cancel)?", self.path)
                if match and self.command == "GET" and match[2] is None:
                    status, payload = 200, api.job(match[1])
                elif match and self.command == "POST" and match[2]:
                    if self.read_body(values) != {}:
                        fail("INVALID_REQUEST", "Cancellation requires an empty JSON object")
                    status, payload = 200, api.cancel(match[1])
                else:
                    fail("NOT_FOUND", "Unknown map save endpoint", 404)
        except JobError as exc:
            status, payload = exc.http, exc.error
        except TimeoutError:
            status, payload = 408, {"code": "REQUEST_TIMEOUT", "message": "Request body read timed out"}
        except Exception:
            LOG.exception("Map save request failed")
            status, payload = 500, {"code": "SAVE_FAILED", "message": "Map save request failed"}
        self.respond(status, payload)

    do_GET = dispatch
    do_POST = dispatch
    do_HEAD = dispatch


class Server(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, address, token, coordinator):
        host, _ = address
        if host not in ("127.0.0.1", "::1"):
            raise ValueError("Map saver must bind to 127.0.0.1 or ::1")
        self.address_family = socket.AF_INET6 if ipaddress.ip_address(host).version == 6 else socket.AF_INET
        self.token = token
        self.coordinator = coordinator
        self.slots = threading.BoundedSemaphore(8)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            body = b'{"code":"TOO_MANY_REQUESTS","message":"Map save connection limit reached"}'
            headers = (b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n"
                       b"Content-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: "
                       + str(len(body)).encode() + b"\r\n\r\n")
            try:
                request.settimeout(0.1)
                request.sendall(headers + body)
                request.shutdown(socket.SHUT_WR)
                # Avoid an abortive close if the peer already sent request data.
                request.recv(8192)
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default=HERE / "map_saver.yaml",
                        help="path to the JSON-compatible map_saver.yaml configuration")
    parser.add_argument("--host", choices=("127.0.0.1", "::1"), default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8769)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        token = validate_token(os.environ.get("MAP_SAVE_TOKEN"))
        config = load_config(args.config)
        apply_ros_environment(config)
        with ExitStack() as stack, Server((args.host, args.port), token, None) as server:
            coordinator = Coordinator(config, stack)
            server.coordinator = coordinator
            stack.callback(coordinator.close)

            def stop(_signum, _frame):
                threading.Thread(target=server.shutdown, daemon=True).start()

            signal.signal(signal.SIGTERM, stop)
            signal.signal(signal.SIGINT, stop)
            LOG.info("Map saver listening on %s port %s", *server.server_address[:2])
            server.serve_forever()
    except (TypeError, ValueError, KeyError, OSError) as exc:
        parser.exit(1, f"map_saver: {exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
