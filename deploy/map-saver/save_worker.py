"""One map save job, or restart recovery, under the exclusive writer lock."""

import argparse
import datetime as dt
import errno
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

try:
    import fcntl
except ImportError:  # Allow the portable PCD and HTTP helpers to be imported on Windows.
    fcntl = None

from pcd_exporter import (await_response, digest, file_signature, open_regular, regular_stat,
                          service_class, service_ready, service_request, validate_pcd)

HERE = Path(__file__).resolve().parent
JOB_ID = re.compile(r"[0-9a-f]{32}")
TERMINAL = {"succeeded", "failed", "cancelled", "indeterminate"}
STAGES = {"queued": "Queued", "saving_pcd": "Saving PCD", "building_tomogram": "Building tomogram",
          "committing": "Publishing maps", "succeeded": "Saved", "failed": "Failed",
          "cancelled": "Cancelled", "indeterminate": "ROS save outcome is unknown"}


class JobError(Exception):
    def __init__(self, code, message, conflicts=None, http=409):
        super().__init__(message)
        self.error = {"code": code, "message": str(message)[:500]}
        if conflicts is not None:
            self.error["conflicts"] = conflicts
        self.http = http


def utc(timestamp=None):
    return (dt.datetime.now(dt.timezone.utc) if timestamp is None
            else dt.datetime.fromtimestamp(timestamp, dt.timezone.utc)).isoformat().replace("+00:00", "Z")


def elapsed(job):
    end = dt.datetime.fromisoformat(job["finishedAt"].replace("Z", "+00:00")) if "finishedAt" in job else (
        dt.datetime.now(dt.timezone.utc))
    return round(max(0.0, (end - dt.datetime.fromisoformat(job["startedAt"].replace("Z", "+00:00")))
                     .total_seconds()), 3)


def set_status(job, status, **details):
    job.update(status=status, stageLabel=STAGES[status], **details)
    if status in TERMINAL:
        job["finishedAt"] = utc()
    job["elapsedSec"] = elapsed(job)
    return job


def check_owned(fd):
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or info.st_mode & 0o022:
        raise ValueError("Map saver directories must be owned by the service UID and writable only by it")


@contextmanager
def child_dir(parent, name, create=False):
    if not name or name in (".", "..") or "/" in name:
        raise ValueError("Invalid directory component")
    if create:
        try:
            os.mkdir(name, mode=0o700, dir_fd=parent)
            os.fsync(parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


@contextmanager
def absolute_dir(path, create=False, owned=False):
    if not os.path.isabs(path) or os.path.normpath(path) != path:
        raise ValueError("Expected a normalized absolute directory")
    fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for name in Path(path).parts[1:]:
            with child_dir(fd, name, create=create) as child:
                os.close(fd)
                fd = os.dup(child)
        if owned:
            check_owned(fd)
        yield fd
    finally:
        os.close(fd)


class Storage:
    def __init__(self, config, stack):
        self.config = config
        self.paths = {key: config[f"{key}_dir"] for key in ("pcd", "pickle", "state")}
        self.dirs = {key: stack.enter_context(absolute_dir(path, create=True, owned=True))
                     for key, path in self.paths.items()}
        self.state = self.dirs["state"]

    def stage_paths(self, job_id):
        return {key: str(Path(self.paths[key]) / ".map_save_stage" / job_id) for key in ("pcd", "pickle")}

    @contextmanager
    def stage(self, root, job_id, create=False):
        if not JOB_ID.fullmatch(job_id):
            raise ValueError("Invalid stage ID")
        target = self.dirs[root]
        with child_dir(target, ".map_save_stage", create) as staging:
            check_owned(staging)
            with child_dir(staging, job_id, create) as folder:
                check_owned(folder)
                if os.fstat(folder).st_dev != os.fstat(target).st_dev:
                    raise ValueError("Staging and destination must be on the same mount")
                yield folder


@contextmanager
def lock_file(state, name, nonblocking=False):
    fd = os.open(name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=state)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("Lock must be a regular file")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | (fcntl.LOCK_NB if nonblocking else 0))
        except BlockingIOError as exc:
            raise JobError("LOCK_BUSY", "A map worker owns the writer lock") from exc
        yield
    finally:
        os.close(fd)


def unlink(dir_fd, name):
    try:
        os.unlink(name, dir_fd=dir_fd)
    except FileNotFoundError:
        pass


def load_json(dir_fd, name, default=None):
    try:
        with open_regular(dir_fd, name) as stream:
            return json.load(stream)
    except FileNotFoundError:
        return default


def durable_json(dir_fd, name, value):
    pending = name + ".tmp"
    unlink(dir_fd, pending)
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dir_fd)
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        json.dump(value, stream, allow_nan=False, separators=(",", ":"))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(pending, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
    os.fsync(dir_fd)


def persist_history(state, record):
    history = load_json(state, "history.json", [])
    history = [item for item in history if item["job"]["jobId"] != record["job"]["jobId"]]
    durable_json(state, "history.json", [record, *history][:16])


def notify(fd, value):
    if fd is None:
        return
    data = json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode() + b"\n"
    while data:
        try:
            delivered = os.write(fd, data)
        except BrokenPipeError:
            return
        data = data[delivered:]


def update_state(state, record, progress, status=None, phase=None, cancel_event=None):
    with lock_file(state, "cancel.lock"):
        current = load_json(state, "inflight.json")
        job = record["job"]
        if current is not None:
            job["cancelRequested"] = current["job"]["cancelRequested"]
        if cancel_event is not None and (job["cancelRequested"] or cancel_event[0]):
            job["cancelRequested"] = True
            if status == "committing" or phase == "ros_invoked":
                raise JobError("CANCELLED", "Map save cancelled")
        if status:
            set_status(job, status)
        if phase:
            record["phase"] = phase
        durable_json(state, "inflight.json", record)
    notify(progress, job)


def request_cancel(state, job_id):
    with lock_file(state, "cancel.lock"):
        record = load_json(state, "inflight.json")
        if record is None or record["job"]["jobId"] != job_id:
            return None
        job = record["job"]
        if job["status"] in TERMINAL or job["status"] == "committing":
            raise JobError("CANCEL_NOT_ALLOWED", "The job has reached publication or already finished")
        job["cancelRequested"] = True
        durable_json(state, "inflight.json", record)
        return job


def is_cancelled(state, record, signal_flag):
    current = load_json(state, "inflight.json")
    flag = signal_flag[0] or current["job"]["cancelRequested"]
    record["job"]["cancelRequested"] |= flag
    return flag


def remove_tree(parent, name):
    with child_dir(parent, name) as folder:
        for entry in os.listdir(folder):
            info = os.stat(entry, dir_fd=folder, follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                remove_tree(folder, entry)
            else:
                os.unlink(entry, dir_fd=folder)
        os.fsync(folder)
    os.rmdir(name, dir_fd=parent)
    os.fsync(parent)


def cleanup_stages(storage, job_id):
    if not JOB_ID.fullmatch(job_id):
        raise ValueError("Invalid stage ID")
    for root in ("pcd", "pickle"):
        try:
            with child_dir(storage.dirs[root], ".map_save_stage") as staging:
                check_owned(staging)
                remove_tree(staging, job_id)
        except FileNotFoundError:
            continue


def target_plan(request, storage):
    name = request["mapName"]
    plan = []
    if request["source"] == "live_mapping":
        plan.append(("pcd", name + ".pcd", "pcd"))
    if request["format"] == "pickle":
        plan.append(("pickle", name + ".pickle", "pickle"))
        meta = name + ".meta.json"
        if storage.config["write_meta_json"]:
            plan.append(("pickle", meta, "metadata"))
        elif regular_stat(storage.dirs["pickle"], meta) is not None:
            plan.append(("pickle", meta, None))
    return plan


def check_conflicts(storage, plan, request):
    existing = {}
    conflicts = []
    for root, name, _ in plan:
        info = regular_stat(storage.dirs[root], name)
        if info is None:
            continue
        token = f"{info.st_size}:{info.st_mtime_ns}"
        existing[name] = info
        conflicts.append({"relativePath": name, "sizeBytes": info.st_size,
                          "mtimeIso": utc(info.st_mtime), "versionToken": token})
    if conflicts and not request["overwrite"]:
        raise JobError("FILE_EXISTS", "One or more map files already exist", conflicts)
    if request["overwrite"] and {item["relativePath"]: item["versionToken"] for item in conflicts} != (
            request["expectedConflictVersions"]):
        raise JobError("CONFLICT_VERSION_CHANGED", "The confirmed map files have changed", conflicts)
    return existing


def copy_file(source, dir_fd, name, previous=None):
    source.seek(0)
    fd = os.open(name, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dir_fd)
    with os.fdopen(fd, "w+b") as target:
        shutil.copyfileobj(source, target, 1024 * 1024)
        target.flush()
        if previous is not None:
            os.fchmod(target.fileno(), stat.S_IMODE(previous.st_mode) & 0o777)
            os.utime(target.fileno(), ns=(previous.st_atime_ns, previous.st_mtime_ns))
        os.fsync(target.fileno())
        return digest(target)


def inode(info):
    return [info.st_dev, info.st_ino] if info is not None else None


def matches_copy(dir_fd, name, info, expected):
    if info is None or info.st_size != expected["size"] or info.st_mtime_ns != expected["mtime"]:
        return False
    with open_regular(dir_fd, name) as stream:
        return inode(os.fstat(stream.fileno())) == inode(info) and digest(stream) == expected["sha256"]


def rollback(storage, journal):
    job_id = journal["jobId"]
    for entry in reversed(journal["entries"]):
        root, name, old, new = (entry[key] for key in ("root", "name", "old", "new"))
        target = storage.dirs[root]
        current = regular_stat(target, name)
        published = new is not None and inode(current) == new["inode"]
        if old is None:
            if published:
                unlink(target, name)
        elif published or current is None:
            with storage.stage(root, job_id) as staged:
                with open_regular(staged, old["backup"]) as backup:
                    if digest(backup) != old["sha256"]:
                        raise ValueError(f"Backup hash mismatch for {name}")
                    restore = "restore-" + name
                    unlink(staged, restore)
                    copy_file(backup, staged, restore, os.fstat(backup.fileno()))
                os.fsync(staged)
                os.replace(restore, name, src_dir_fd=staged, dst_dir_fd=target)
                os.fsync(staged)
        elif inode(current) != old["inode"] and not matches_copy(target, name, current, old):
            raise ValueError(f"Cannot roll back a foreign replacement of {name}")
        os.fsync(target)


def publish_file(target, staged, name, overwrite, entry):
    current = regular_stat(target, name)
    if (list(file_signature(current)) if current else None) != (
            entry["old"]["signature"] if entry["old"] else None):
        raise JobError("CONFLICT_VERSION_CHANGED", "A destination changed before publication")
    if entry["new"] is None:
        os.unlink(name, dir_fd=target)
    elif overwrite and entry["old"] is not None:
        os.replace(name, name, src_dir_fd=staged, dst_dir_fd=target)
    else:
        os.link(name, name, src_dir_fd=staged, dst_dir_fd=target, follow_symlinks=False)
        os.unlink(name, dir_fd=staged)
    os.fsync(target)
    os.fsync(staged)


def commit(storage, request, record, plan, result, source_check=None):
    job_id = record["job"]["jobId"]
    existing = check_conflicts(storage, plan, request)
    entries = []
    for root, name, kind in plan:
        target = storage.dirs[root]
        with storage.stage(root, job_id, create=True) as staged:
            old = new = None
            if kind:
                with open_regular(staged, name) as stream:
                    os.fsync(stream.fileno())
                    new = {"inode": inode(os.fstat(stream.fileno())), "sha256": digest(stream)}
            previous = existing.get(name)
            if previous is not None:
                with open_regular(target, name) as stream:
                    if file_signature(os.fstat(stream.fileno())) != file_signature(previous):
                        raise JobError("CONFLICT_VERSION_CHANGED", "A destination changed before backup")
                    sha = copy_file(stream, staged, "old-" + name, previous)
                    if file_signature(os.fstat(stream.fileno())) != file_signature(previous):
                        raise JobError("CONFLICT_VERSION_CHANGED", "A destination changed during backup")
                old = {"signature": list(file_signature(previous)), "inode": inode(previous),
                       "size": previous.st_size, "mtime": previous.st_mtime_ns, "sha256": sha,
                       "backup": "old-" + name}
            os.fsync(staged)
        entries.append({"root": root, "name": name, "old": old, "new": new})
    if source_check is not None:
        source_check()
    journal = {"jobId": job_id, "phase": "committing", "stagePaths": storage.stage_paths(job_id),
               "entries": entries, "result": result}
    journal_name = job_id + ".json"
    with child_dir(storage.state, "commit_journal", create=True) as logs:
        check_owned(logs)
        durable_json(logs, journal_name, journal)
        try:
            for entry in entries:
                root = entry["root"]
                with storage.stage(root, job_id) as staged:
                    publish_file(storage.dirs[root], staged, entry["name"], request["overwrite"], entry)
        except Exception:
            rollback(storage, journal)
            unlink(logs, journal_name)
            os.fsync(logs)
            raise
        journal["phase"] = "committed"
        durable_json(logs, journal_name, journal)


def same_source(storage, name, source, before, sha):
    try:
        current = regular_stat(storage.dirs["pcd"], name)
        same = (current is not None and file_signature(current) == before
                and file_signature(os.fstat(source.fileno())) == before
                and digest(source) == sha
                and file_signature(os.fstat(source.fileno())) == before)
        current = regular_stat(storage.dirs["pcd"], name)
        if same and current is not None and file_signature(current) == before:
            return
    except (OSError, ValueError):
        pass
    raise JobError("SOURCE_PCD_CHANGED", "The source PCD changed during conversion")


def offline_copy(storage, name, source, staged):
    before = file_signature(os.fstat(source.fileno()))
    sha = copy_file(source, staged, name)
    try:
        info = validate_pcd(source)
    except ValueError:
        same_source(storage, name, source, before, sha)
        raise
    same_source(storage, name, source, before, sha)
    return info, before


def export_live(spec, request, storage, record, stage, pcd_name, snapshot_fd, progress, signal_flag):
    state = storage.state
    config = spec["config"]["pcd_export"]
    job_id = record["job"]["jobId"]
    fallback_deadline = time.monotonic() + min(2, config["timeout_sec"])
    for strategy in spec["strategies"]:
        if is_cancelled(state, record, signal_flag):
            raise JobError("CANCELLED", "Map save cancelled")
        options = config[strategy]
        if strategy == "pointcloud_topic":
            if snapshot_fd is None:
                continue
            with os.fdopen(os.dup(snapshot_fd), "rb") as snapshot:
                info = validate_pcd(snapshot)
                if (info["pointCount"] != spec["snapshot"]["pointCount"]
                        or info["frameId"] != spec["snapshot"]["frameId"]
                        or copy_file(snapshot, stage, pcd_name) != info["sha256"]):
                    raise ValueError("The PointCloud2 snapshot did not match its handoff metadata")
            return info, info["frameId"]
        try:
            import rclpy
            from rclpy.node import NodeNameNonExistentError
            srv = service_class(strategy)
        except ImportError:
            continue
        rclpy.init(args=[])
        node = rclpy.create_node(f"map_saver_worker_{os.getpid()}")
        try:
            client = node.create_client(srv, options["service_name"])
            while True:
                try:
                    if service_ready(node, client, strategy, options):
                        break
                except NodeNameNonExistentError:
                    pass
                if time.monotonic() >= fallback_deadline or is_cancelled(state, record, signal_flag):
                    break
                rclpy.spin_once(node, timeout_sec=0.05)
            try:
                ready = service_ready(node, client, strategy, options)
            except NodeNameNonExistentError:
                ready = False
            if not ready:
                continue
            if strategy == "pgo_save_maps":
                target = Path(storage.stage_paths(job_id)["pcd"]) / "export"
                try:
                    os.stat("export", dir_fd=stage, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    raise ValueError("PGO export directory already exists")
                source_dir = None
                before = None
            else:
                target = Path(options["expected_source_file"])
                if target == Path(storage.paths["pcd"]) / pcd_name:
                    raise JobError("UNSAFE_NODE_SOURCE", "The node's fixed source matches the map destination")
                source_dir = target.parent
            with ExitStack() as source_stack:
                if source_dir is not None:
                    source_fd = source_stack.enter_context(absolute_dir(str(source_dir)))
                    before = regular_stat(source_fd, target.name)
                    destination = regular_stat(storage.dirs["pcd"], pcd_name)
                    if before is not None and inode(before) == inode(destination):
                        raise JobError("UNSAFE_NODE_SOURCE", "The node's fixed source aliases the map destination")
                    if before and not (options["is_dedicated_staging_file"]
                                       or request["allowOverwriteNodeSource"]):
                        raise JobError("NODE_SOURCE_CONFIRM_REQUIRED", "Confirm overwriting the node's source PCD")
                ros_request = service_request(strategy, srv, target)
                update_state(state, record, progress, phase="ros_invoked", cancel_event=signal_flag)
                future = client.call_async(ros_request)
                try:
                    await_response(rclpy, node, future, target, config["timeout_sec"])
                except ValueError:
                    if future.done() and future.exception() is None:
                        update_state(state, record, progress, phase="working")
                    raise
                update_state(state, record, progress, phase="working")
                if strategy == "pgo_save_maps":
                    source_fd = source_stack.enter_context(child_dir(stage, "export"))
                    filename = "map.pcd"
                else:
                    filename = target.name
                with open_regular(source_fd, filename) as capture:
                    current = file_signature(os.fstat(capture.fileno()))
                    if before is not None and file_signature(before) == current:
                        raise ValueError("ROS service did not update its source PCD")
                    pcd = validate_pcd(capture)
                    copied = copy_file(capture, stage, pcd_name)
                    final = regular_stat(source_fd, filename)
                    if (copied != pcd["sha256"] or final is None or file_signature(final) != current
                            or file_signature(os.fstat(capture.fileno())) != current):
                        raise ValueError("ROS export changed during validation")
                return pcd, pcd["frameId"] or options["frame_id"]
        finally:
            node.destroy_node()
            rclpy.try_shutdown()
    if is_cancelled(state, record, signal_flag):
        raise JobError("CANCELLED", "Map save cancelled")
    raise JobError("NO_MAP_SOURCE", "No configured live map source is ready")


def artifact(kind, filename, info):
    return {"kind": kind, "relativePath": filename, "sizeBytes": info["sizeBytes"],
            "sha256Prefix": info["sha256"][:12],
            **{key: info[key] for key in ("pointCount", "sliceCount", "resolution") if key in info}}


def build_pickle(spec, request, storage, record, pcd_stage, pickle_stage, pcd, frame, signal_flag):
    from tomogram_builder import write_metadata

    config = spec["config"]["tomogram"]
    name = request["mapName"]
    pickle_name = name + ".pickle"
    builder = [config["python_executable"] or sys.executable, "-B", str(HERE / "tomogram_builder.py"),
               "--pcd", f"/proc/self/fd/{pcd_stage}/{name}.pcd",
               "--output", f"/proc/self/fd/{pickle_stage}/{pickle_name}", "--scene", request["scene"]]
    try:
        process = subprocess.Popen(builder, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   pass_fds=tuple({pcd_stage, pickle_stage}))
    except OSError as exc:
        raise JobError("TOMOGRAM_ENV_UNAVAILABLE", "Cannot start the configured tomogram Python", http=503) from exc
    with process as proc:
        pending = json.dumps(config).encode()
        deadline = time.monotonic() + config["build_timeout_sec"]
        try:
            while True:
                try:
                    output, _ = proc.communicate(pending, timeout=0.2)
                    break
                except subprocess.TimeoutExpired:
                    pending = None
                    if is_cancelled(storage.state, record, signal_flag):
                        raise JobError("CANCELLED", "Map save cancelled")
                    if time.monotonic() >= deadline:
                        raise JobError("TOMOGRAM_BUILD_FAILED", "Tomogram build timed out")
        except BaseException:
            proc.kill()
            proc.wait()
            raise
    info = json.loads(output)
    if proc.returncode:
        raise JobError(info["code"], info["error"], http=503 if info["code"] ==
                       "TOMOGRAM_ENV_UNAVAILABLE" else 500)
    with open_regular(pickle_stage, pickle_name) as actual:
        if os.fstat(actual.fileno()).st_size != info["sizeBytes"] or digest(actual) != info["sha256"]:
            raise ValueError("Tomogram output does not match builder metadata")
    artifacts = [artifact("pickle", pickle_name, info)]
    if storage.config["write_meta_json"]:
        required = storage.config.get("metadata_required_frame")
        if not frame:
            raise JobError("FRAME_MISMATCH", "A known source frame is required for map metadata")
        if required and frame != required:
            raise JobError("FRAME_MISMATCH", f"Map metadata requires the {required} frame")
        filename = name + ".meta.json"
        fd = os.open(filename, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=pickle_stage)
        with os.fdopen(fd, "w", encoding="utf-8") as metadata:
            write_metadata(metadata, frame, name + ".pcd", pcd["sha256"], info["sha256"])
            metadata.flush()
            os.fsync(metadata.fileno())
        with open_regular(pickle_stage, filename) as metadata:
            artifacts.append(artifact("metadata", filename, {
                "sizeBytes": os.fstat(metadata.fileno()).st_size, "sha256": digest(metadata)}))
    return artifacts


def finish(storage, record, progress):
    state = storage.state
    job = record["job"]
    with lock_file(state, "cancel.lock"):
        current = load_json(state, "inflight.json")
        if current is not None and current["job"]["jobId"] == job["jobId"]:
            job["cancelRequested"] |= current["job"]["cancelRequested"]
            if (job["status"] == "failed" and job["cancelRequested"]
                    and current["job"]["status"] != "committing"):
                job.pop("error", None)
                set_status(job, "cancelled")
        persist_history(state, record)
        if job["status"] != "indeterminate":
            cleanup_stages(storage, job["jobId"])
        with child_dir(state, "commit_journal", create=True) as logs:
            unlink(logs, job["jobId"] + ".json")
            os.fsync(logs)
        if current is not None and current["job"]["jobId"] == job["jobId"]:
            unlink(state, "inflight.json")
            os.fsync(state)
    notify(progress, job)


def run_job(spec, storage, handshake, progress, snapshot, signal_flag):
    request, job = spec["request"], spec["job"]
    state, job_id, name = storage.state, job["jobId"], request["mapName"]
    pcd_name = name + ".pcd"
    record = {"phase": "working", "job": job, "requestHash": spec["requestHash"],
              "stagePaths": storage.stage_paths(job_id)}
    with ExitStack() as stack:
        plan = target_plan(request, storage)
        check_conflicts(storage, plan, request)
        if load_json(state, "inflight.json") is not None:
            raise JobError("LOCK_BUSY", "An interrupted job is awaiting recovery")
        source = None
        if request["source"] == "existing_pcd":
            try:
                source = stack.enter_context(open_regular(storage.dirs["pcd"], pcd_name))
            except FileNotFoundError as exc:
                raise JobError("EXISTING_PCD_NOT_FOUND", "The requested source PCD does not exist") from exc
        elif not spec["strategies"]:
            raise JobError("NO_MAP_SOURCE", "No configured live map source is ready")
        if spec.get("nodeConfirmRequired") and not request["allowOverwriteNodeSource"]:
            raise JobError("NODE_SOURCE_CONFIRM_REQUIRED", "Confirm overwriting the node's source PCD")
        update_state(state, record, progress)
        notify(handshake, {"accepted": True})
        os.close(handshake)
        try:
            update_state(state, record, progress, status="saving_pcd")
            if is_cancelled(state, record, signal_flag):
                raise JobError("CANCELLED", "Map save cancelled")
            pcd_stage = stack.enter_context(storage.stage("pcd", job_id, create=True))
            if source is None:
                info, frame = export_live(spec, request, storage, record, pcd_stage, pcd_name,
                                          snapshot, progress, signal_flag)
                artifacts = [artifact("pcd", pcd_name, info)]
                if (request["format"] == "pcd" and pcd_name in request["expectedConflictVersions"]
                        and regular_stat(storage.dirs["pickle"], name + ".pickle")):
                    job["warning"] = "A same-name Pickle may no longer match this PCD."
            else:
                info, source_before = offline_copy(storage, pcd_name, source, pcd_stage)
                frame = info["frameId"] or storage.config.get("existing_pcd_frame_id")
                artifacts = []
            if is_cancelled(state, record, signal_flag):
                raise JobError("CANCELLED", "Map save cancelled")
            if request["format"] == "pickle":
                update_state(state, record, progress, status="building_tomogram")
                pickle_stage = stack.enter_context(storage.stage("pickle", job_id, create=True))
                artifacts += build_pickle(spec, request, storage, record, pcd_stage, pickle_stage,
                                          info, frame, signal_flag)
            update_state(state, record, progress, status="committing", phase="committing",
                         cancel_event=signal_flag)
            result = {**record, "phase": "committed",
                      "job": set_status(dict(job), "succeeded", artifacts=artifacts)}
            source_check = (None if source is None else
                            lambda: same_source(storage, pcd_name, source, source_before, info["sha256"]))
            commit(storage, request, record, target_plan(request, storage), result, source_check)
        except Exception as exc:
            # A durable journal still present here needs recovery before replying.
            with child_dir(state, "commit_journal", create=True) as logs:
                if regular_stat(logs, job_id + ".json") is not None:
                    raise
            error = exc.error if isinstance(exc, JobError) else {
                "code": "SAVE_FAILED", "message": str(exc)[:500]}
            if record["phase"] == "ros_invoked":
                set_status(job, "indeterminate", error={"code": "ROS_OUTCOME_UNKNOWN",
                                                       "message": str(exc)[:500]})
            elif error["code"] == "CANCELLED":
                set_status(job, "cancelled", cancelRequested=True)
            else:
                set_status(job, "failed", error=error)
            result = record
        finish(storage, result, progress)


def recover(storage):
    state = storage.state
    with child_dir(state, "commit_journal", create=True) as logs:
        check_owned(logs)
        for name in sorted(os.listdir(logs)):
            if re.fullmatch(r"[0-9a-f]{32}\.json\.tmp", name):
                unlink(logs, name)
                os.fsync(logs)
                continue
            if not re.fullmatch(r"[0-9a-f]{32}\.json", name):
                continue
            journal = load_json(logs, name)
            if (journal["jobId"] + ".json" != name
                    or journal["stagePaths"] != storage.stage_paths(journal["jobId"])):
                raise ValueError("Commit journal does not match configured storage paths")
            if journal["phase"] == "committed":
                finish(storage, journal["result"], None)
            else:
                rollback(storage, journal)
                unlink(logs, name)
                os.fsync(logs)
    inflight = load_json(state, "inflight.json")
    if inflight:
        job = inflight["job"]
        if "stagePaths" in inflight and inflight["stagePaths"] != storage.stage_paths(job["jobId"]):
            raise ValueError("Inflight job does not match configured storage paths")
        history = load_json(state, "history.json", [])
        previous = next((item for item in history if item["job"]["jobId"] == job["jobId"]), None)
        if previous is None:
            if inflight["phase"] == "ros_invoked":
                set_status(job, "indeterminate", error={"code": "ROS_OUTCOME_UNKNOWN",
                                                       "message": "Worker stopped after initiating a ROS write"})
            elif job["cancelRequested"] and job["status"] != "committing":
                set_status(job, "cancelled")
            else:
                set_status(job, "failed", error={"code": "WORKER_INTERRUPTED",
                                                "message": "Map save worker was interrupted"})
        finish(storage, previous or inflight, None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--handshake-fd", type=int)
    parser.add_argument("--progress-fd", type=int)
    parser.add_argument("--snapshot-fd", type=int)
    parser.add_argument("--recover", action="store_true")
    args = parser.parse_args()
    spec = json.load(sys.stdin)
    signal_flag = [False]

    def stop(_signum, _frame):
        signal_flag[0] = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        if fcntl is None:
            raise RuntimeError("The map saver worker requires POSIX flock and dir_fd support")
        with ExitStack() as stack:
            storage = Storage(spec["config"]["storage"], stack)
            with lock_file(storage.state, "map_saver.lock", nonblocking=True):
                if args.recover:
                    recover(storage)
                else:
                    run_job(spec, storage, args.handshake_fd, args.progress_fd, args.snapshot_fd, signal_flag)
        return 0
    except (JobError, OSError, ValueError, RuntimeError) as exc:
        if isinstance(exc, JobError):
            rejection = {"status": exc.http, **exc.error}
        else:
            unsafe = isinstance(exc, ValueError) or getattr(exc, "errno", None) in (errno.ELOOP, errno.ENOTDIR)
            rejection = {"status": 409 if unsafe else 500,
                         "code": "UNSAFE_STORAGE" if unsafe else "SAVE_FAILED",
                         "message": str(exc)[:500]}
        if args.handshake_fd is not None:
            try:
                notify(args.handshake_fd, {"accepted": False, "error": rejection})
            except OSError as write_error:
                if write_error.errno != errno.EBADF:
                    raise
        if args.recover:
            print(json.dumps(rejection), file=sys.stderr)
        return 75 if rejection["code"] == "LOCK_BUSY" else 1


if __name__ == "__main__":
    raise SystemExit(main())
