"""Standalone Point Cloud Tomography builder. Pass the tomogram configuration as JSON on stdin."""

import argparse
import json
import math
import os
import pickle
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pcd_exporter import digest, read_xyz, valid_basename
from tomogram_kernels import channels, inpaint, inflation, kept_slices, project, traversal_cost


class BackendUnavailable(RuntimeError):
    pass


def select_backend(config):
    choice = config["backend"]
    if choice != "numpy_cpu":
        try:
            import cupy
        except ImportError as exc:
            unavailable = f"CuPy import failed: {exc}"
        else:
            try:
                if cupy.cuda.runtime.getDeviceCount() > 0:
                    # Check that the device can actually be initialized.
                    cupy.cuda.runtime.memGetInfo()
                    return "cupy", cupy
                unavailable = "No CUDA device"
            except cupy.cuda.runtime.CUDARuntimeError as exc:
                if exc.status not in (35, 100):
                    raise
                unavailable = "No usable CUDA device or driver"
        if choice == "cupy":
            raise BackendUnavailable(unavailable)
    if not config["numpy_cpu_enabled"]:
        raise BackendUnavailable("NumPy CPU backend is disabled")
    try:
        import numpy
    except ImportError as exc:
        raise BackendUnavailable("NumPy is unavailable") from exc
    return "numpy_cpu", numpy


def available_memory():
    bounds = []
    if os.name == "posix":
        bounds.append(os.sysconf("SC_AVPHYS_PAGES") * os.sysconf("SC_PAGE_SIZE"))
        for limit, used in (("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current"),
                            ("/sys/fs/cgroup/memory/memory.limit_in_bytes",
                             "/sys/fs/cgroup/memory/memory.usage_in_bytes")):
            if Path(limit).is_file():
                cap = Path(limit).read_text().strip()
                if cap != "max":
                    bounds.append(max(0, int(cap) - int(Path(used).read_text())))
    return min(bounds, default=2**63 - 1)


def validate_tomogram(record):
    import numpy as np

    data, center = record["data"], record["center"]
    if (not isinstance(data, np.ndarray) or data.dtype.kind != "f" or data.ndim != 4
            or data.shape[0] != 5 or not 1 <= data.shape[1] <= 4096 or min(data.shape[2:]) <= 0):
        raise ValueError("Tomogram data must have shape (5, S, X, Y) with 1 <= S <= 4096")
    if (not isinstance(center, np.ndarray) or center.shape != (2,)
            or center.dtype.kind != "f" or not np.isfinite(center).all()):
        raise ValueError("Tomogram center must contain two finite floats")
    resolution, first, step = (record[key] for key in ("resolution", "slice_h0", "slice_dh"))
    if (not all(math.isfinite(value) for value in (resolution, first, step))
            or resolution <= 0 or step <= 0):
        raise ValueError("Invalid tomogram resolution or slice heights")
    with np.errstate(over="ignore"):
        for coordinate, size in zip(center, data.shape[2:]):
            edges = [float(coordinate) + (i - size // 2) * resolution for i in (0, size - 1)]
            if not np.isfinite(np.asarray(edges, dtype=np.float32)).all():
                raise ValueError("Tomogram coordinates exceed float32 range")
        for i in range(data.shape[1]):
            ground, cost = data[3, i], data[0, i]
            if np.any((ground > -99) & np.isfinite(ground.astype(np.float32))
                      & np.isfinite(cost.astype(np.float32))):
                return
    raise ValueError("Tomogram has no finite ground cell with a finite cost")


def build_tomogram(points, scene, cost, max_grid_cells, xp, *, gpu=False):
    import numpy as np

    mapping, trav = scene["map"], scene["trav"]
    res, step = float(mapping["resolution"]), float(mapping["slice_dh"])
    base = np.float32(mapping["ground_h"])
    first = float(base) + step
    points = np.asarray(points, dtype=np.float32)
    points = points[np.isfinite(points).all(axis=1)]
    if not len(points):
        raise ValueError("PCD contains no finite XYZ points")
    low, high = points.min(axis=0), points.max(axis=0)
    with np.errstate(over="ignore", invalid="ignore"):
        intervals = [*(high[:2] - low[:2]).astype(np.float64) / res, float(high[2] - base) / step]
        center = ((high[:2] + low[:2]) / 2).astype(np.float32)
    if not all(math.isfinite(value) for value in intervals) or not np.isfinite(center).all():
        raise ValueError("Point cloud bounds exceed the supported grid range")
    cells_x, cells_y, slices = (math.ceil(value) for value in intervals)
    shape = (slices, cells_x + 4, cells_y + 4)
    cells = math.prod(shape)
    if not 1 <= slices or cells > max_grid_cells:
        raise ValueError("Tomogram grid is empty or exceeds max_grid_cells")
    if mapping["keep_all_slices"] and slices > 4096:
        raise ValueError("Tomogram exceeds the 4096 slice limit")
    # Include temporaries for traversal, optional inpainting and export.
    estimate = cells * 96 + len(points) * 112
    free = available_memory()
    if gpu:
        free = min(free, xp.cuda.runtime.memGetInfo()[0])
    if estimate > free * 0.8:
        raise ValueError("Estimated tomogram peak memory exceeds available memory")

    ground, ceiling = project(xp, xp.asarray(points), center, shape, res, first, step, gpu=gpu)
    if mapping["fill_holes"]:
        ground = inpaint(xp, ground, int(mapping["fill_holes_distance"] / res))
    raw = traversal_cost(xp, ground, ceiling, res, trav, cost)
    inflated = inflation(xp, raw, res, trav, cost)
    del raw
    indices = kept_slices(xp, ground, inflated, trav, mapping["keep_all_slices"])
    if len(indices) > 4096:
        raise ValueError("Tomogram exceeds the 4096 slice limit")
    data = channels(xp, ground, ceiling, inflated, indices, gpu=gpu)
    record = {"data": xp.asnumpy(data) if gpu else data, "center": center,
              "resolution": res, "slice_h0": first, "slice_dh": step}
    validate_tomogram(record)
    return record, indices


def write_metadata(stream, frame_id, source_pcd, pcd_hash, tomogram_hash):
    if (not frame_id or not re.fullmatch(r"[A-Za-z0-9_/.-]{1,128}", frame_id)
            or not source_pcd or not source_pcd.endswith(".pcd") or not valid_basename(source_pcd[:-4])):
        raise ValueError("Invalid source PCD name or unknown frame for metadata")
    json.dump({"schema_version": 1, "frame_id": frame_id, "source_pcd": source_pcd,
               "source_pcd_sha256": pcd_hash, "tomogram_sha256": tomogram_hash}, stream, indent=2)
    stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--pcd", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--scene")
    parser.add_argument("--metadata", type=Path)
    parser.add_argument("--frame-id")
    parser.add_argument("--source-pcd")
    args = parser.parse_args()
    try:
        config = json.load(sys.stdin)
        backend, xp = select_backend(config)
        if args.probe:
            print(json.dumps({"available": True, "backend": backend}))
            return 0
        if not (args.pcd and args.output and args.scene):
            parser.error("--pcd, --output and --scene are required for a build")
        import numpy as np
        with args.pcd.open("rb") as source:
            points = read_xyz(source, np)
            source_hash = digest(source) if args.metadata else None
        record, indices = build_tomogram(points, config["scenes"][args.scene], config["cost"],
                                         config["max_grid_cells"], xp, gpu=backend == "cupy")
        with args.output.open("xb+") as output:
            pickle.dump(record, output, protocol=pickle.HIGHEST_PROTOCOL)
            output.flush()
            os.fsync(output.fileno())
            metadata = {"backend": backend, "resolution": record["resolution"],
                        "sliceCount": len(indices), "sizeBytes": os.fstat(output.fileno()).st_size,
                        "sha256": digest(output)}
        if args.metadata:
            with args.metadata.open("x", encoding="utf-8") as output:
                write_metadata(output, args.frame_id, args.source_pcd, source_hash, metadata["sha256"])
                output.flush()
                os.fsync(output.fileno())
        print(json.dumps(metadata, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"available": False, "error": str(exc)[:500],
                          "code": "TOMOGRAM_ENV_UNAVAILABLE" if isinstance(exc, BackendUnavailable)
                          else "TOMOGRAM_BUILD_FAILED"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
