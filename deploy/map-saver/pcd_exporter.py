"""PCD validation, PointCloud2 snapshots and built-in ROS save adapters."""

import hashlib
import io
import math
import os
import re
import stat
import struct
import time
from collections import Counter, OrderedDict
from dataclasses import dataclass
from itertools import chain

MIB = 1024 * 1024
LZF_LIMIT = 512 * MIB
BASENAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
FLOAT = re.compile(rb"[+-]?(?:(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|inf(?:inity)?|nan)", re.I)
INTEGER = re.compile(rb"[+-]?[0-9]+")
SERVICE_TYPES = {"pgo_save_maps": "pgo_interfaces/srv/SaveMaps",
                 "trigger_service": "std_srvs/srv/Trigger"}


def valid_basename(value):
    return (isinstance(value, str) and BASENAME.fullmatch(value) is not None
            and ".." not in value and not value.lower().endswith((".pcd", ".pickle", ".meta.json")))


def digest(stream):
    stream.seek(0)
    result = hashlib.sha256()
    for block in iter(lambda: stream.read(MIB), b""):
        result.update(block)
    return result.hexdigest()


@dataclass(frozen=True)
class Field:
    name: str
    type: str
    size: int
    count: int
    offset: int


@dataclass(frozen=True)
class Header:
    fields: tuple
    points: int
    stride: int
    encoding: str
    frame_id: str | None


def read_header(stream):
    stream.seek(0)
    items = {}
    frame = None
    for _ in range(128):
        raw = stream.readline(4097)
        if not raw.endswith(b"\n") or len(raw) > 4096:
            raise ValueError("Missing or oversized PCD header line")
        words = raw.decode("ascii").split()
        if not words:
            continue
        key, *values = words
        if key.startswith("#"):
            if key == "#" and len(values) == 2 and values[0] == "FRAME_ID":
                if frame is not None:
                    raise ValueError("Duplicate PCD frame ID")
                frame = values[1]
            continue
        if key in items:
            raise ValueError("Duplicate PCD header field")
        items[key] = values
        if key == "DATA":
            break
    try:
        encoding, = items["DATA"]
        points_text, = items["POINTS"]
        points = int(points_text)
        names = items["FIELDS"]
        sizes = list(map(int, items["SIZE"]))
        types = items["TYPE"]
        counts = list(map(int, items.get("COUNT", ["1"] * len(names))))
        if "WIDTH" in items or "HEIGHT" in items:
            width, = items["WIDTH"]
            height, = items["HEIGHT"]
            if min(int(width), int(height)) <= 0 or int(width) * int(height) != points:
                raise ValueError("Invalid PCD dimensions")
    except (KeyError, ValueError) as exc:
        raise ValueError("Invalid PCD header") from exc
    if (encoding not in ("binary", "ascii", "binary_compressed") or points <= 0
            or not len(names) == len(sizes) == len(counts) == len(types)
            or len(set(names) - {"_"}) != len([name for name in names if name != "_"])):
        raise ValueError("Invalid PCD fields, point count or encoding")
    fields = []
    offset = 0
    for name, size, kind, count in zip(names, sizes, types, counts):
        if (kind not in ("F", "I", "U") or size not in (1, 2, 4, 8)
                or (kind == "F" and size not in (4, 8)) or count <= 0):
            raise ValueError("Unsupported PCD field")
        fields.append(Field(name, kind, size, count, offset))
        offset += size * count
    if {field.name for field in fields if field.type == "F" and field.count == 1}.intersection(
            ("x", "y", "z")) != {"x", "y", "z"}:
        raise ValueError("PCD requires scalar floating-point x, y and z")
    return Header(tuple(fields), points, offset, encoding, frame)


def lzf_decompress(data, size):
    if not 0 < size <= LZF_LIMIT:
        raise ValueError("LZF output exceeds the 512 MiB limit or is empty")
    stream = data if hasattr(data, "read") else io.BytesIO(data)
    output = bytearray(size)
    written = 0
    for marker in iter(lambda: stream.read(1), b""):
        control = marker[0]
        if control < 32:
            run = control + 1
            literal = stream.read(run)
            if len(literal) != run or written + run > size:
                raise ValueError("Invalid LZF literal")
            output[written:written + run] = literal
        else:
            run = control >> 5
            distance = ((control & 31) << 8) + 1
            if run == 7:
                extension = stream.read(1)
                if not extension:
                    raise ValueError("Truncated LZF length")
                run += extension[0]
            run += 2
            low = stream.read(1)
            if not low:
                raise ValueError("Truncated LZF offset")
            distance += low[0]
            start = written - distance
            if start < 0 or written + run > size:
                raise ValueError("Invalid LZF back-reference")
            if run <= distance:
                output[written:written + run] = output[start:start + run]
            else:
                pattern = output[start:written]
                output[written:written + run] = (pattern * ((run + distance - 1) // distance))[:run]
        written += run
    if written != size:
        raise ValueError("LZF output length does not match header")
    return output


def binary_payload(stream, header, load):
    remaining = os.fstat(stream.fileno()).st_size - stream.tell()
    expected = header.points * header.stride
    if header.encoding == "binary":
        if remaining != expected:
            raise ValueError("Binary PCD byte count does not match header")
        if load:
            data = stream.read(expected)
            if len(data) != expected:
                raise ValueError("Truncated PCD payload")
            return data
        return None

    sizes = stream.read(8)
    if len(sizes) != 8:
        raise ValueError("Missing compressed PCD sizes")
    compressed, uncompressed = struct.unpack("<II", sizes)
    if uncompressed != expected or not 0 < uncompressed <= LZF_LIMIT:
        raise ValueError("Invalid compressed PCD size or LZF output exceeds 512 MiB")
    if compressed != remaining - 8 or not 0 < compressed <= 2 * uncompressed:
        raise ValueError("Invalid compressed PCD byte count")
    return lzf_decompress(stream, uncompressed)


def ascii_rows(stream, header):
    # Token format and scalar count are checked even when coordinates are unused.
    columns = sum(field.count for field in header.fields)
    row = []
    points = 0
    for line in iter(lambda: stream.readline(MIB + 1), b""):
        if len(line) > MIB:
            raise ValueError("Oversized ASCII PCD line")
        for value in line.split():
            row.append(value)
            if len(row) != columns:
                continue
            coords = {}
            index = 0
            for field in header.fields:
                for token in row[index:index + field.count]:
                    if field.type == "F":
                        if not FLOAT.fullmatch(token):
                            raise ValueError("Invalid ASCII PCD float")
                        if field.name in ("x", "y", "z"):
                            coords[field.name] = float(token)
                    else:
                        if not INTEGER.fullmatch(token):
                            raise ValueError("Invalid ASCII PCD integer")
                        number = int(token)
                        bits = field.size * 8
                        lower, upper = (0, 1 << bits) if field.type == "U" else (
                            -(1 << (bits - 1)), 1 << (bits - 1))
                        if not lower <= number < upper:
                            raise ValueError("ASCII PCD integer out of range")
                index += field.count
            points += 1
            if points > header.points:
                raise ValueError("Extra ASCII PCD data")
            yield coords["x"], coords["y"], coords["z"]
            row.clear()
    if row or points != header.points:
        raise ValueError("ASCII PCD point count does not match header")


def validate_pcd(stream):
    if not hasattr(stream, "read"):
        with open(stream, "rb") as handle:
            return validate_pcd(handle)
    header = read_header(stream)
    if header.encoding == "ascii":
        for _ in ascii_rows(stream, header):
            pass
    else:
        binary_payload(stream, header, load=False)
    return {"pointCount": header.points, "sha256": digest(stream),
            "sizeBytes": os.fstat(stream.fileno()).st_size, "frameId": header.frame_id}


def read_xyz(stream, np):
    header = read_header(stream)
    if header.encoding == "ascii":
        return np.fromiter(chain.from_iterable(ascii_rows(stream, header)), dtype=np.float32).reshape(-1, 3)
    data = binary_payload(stream, header, load=True)
    coords = {}
    for field in header.fields:
        if field.name not in ("x", "y", "z"):
            continue
        dtype = f"<f{field.size}"
        if header.encoding == "binary":
            column = np.ndarray(header.points, dtype=dtype, buffer=data,
                                offset=field.offset, strides=(header.stride,))
        else:
            column = np.frombuffer(data, dtype=dtype, count=header.points,
                                   offset=field.offset * header.points)
        coords[field.name] = column
    return np.column_stack([coords[key] for key in ("x", "y", "z")]).astype(np.float32, copy=False)


def write_binary_pcd(stream, points, point_count, frame_id, intensity=False):
    fields = "x y z intensity" if intensity else "x y z"
    dims = 4 if intensity else 3
    if point_count <= 0 or not frame_id or not re.fullmatch(r"[!-~]+", frame_id):
        raise ValueError("Invalid PCD point count or frame")
    stream.write((f"# .PCD v0.7\n# FRAME_ID {frame_id}\nVERSION 0.7\nFIELDS {fields}\n"
                  f"SIZE {' '.join(['4'] * dims)}\nTYPE {' '.join(['F'] * dims)}\n"
                  f"COUNT {' '.join(['1'] * dims)}\nWIDTH {point_count}\nHEIGHT 1\n"
                  f"VIEWPOINT 0 0 0 1 0 0 0\nPOINTS {point_count}\nDATA binary\n").encode("ascii"))
    pack = struct.Struct("<" + "f" * dims).pack
    chunk = bytearray()
    written = 0
    for point in points:
        chunk.extend(pack(*point))
        written += 1
        if len(chunk) >= MIB:
            stream.write(chunk)
            chunk.clear()
    stream.write(chunk)
    if written != point_count:
        raise ValueError("Snapshot point count changed")


def file_signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def regular_stat(dir_fd, name):
    try:
        info = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f"Expected a regular file: {name}")
    return info


def open_regular(dir_fd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError(f"Expected a regular file: {name}")
    except BaseException:
        os.close(fd)
        raise
    return os.fdopen(fd, "rb")


@dataclass(frozen=True)
class Snapshot:
    points: tuple
    frame_id: str
    start_stamp: float
    end_stamp: float
    intensity: bool


class CloudCache:
    """The observer serializes callbacks and cache access under its cloud lock."""

    def __init__(self, config):
        self.mode = config["mode"]
        self.limit = config["max_points"]
        self.window = config["accumulate_window_sec"]
        self.voxel = config["voxel_size_m"]
        self.cells = OrderedDict()
        self.frame = self.stamp = self.latest = None
        self.intensity = False

    def expire(self, now):
        while self.cells:
            first = next(iter(self.cells.values()))
            if now - first[0] <= self.window:
                break
            self.cells.popitem(last=False)

    def reset(self):
        self.cells.clear()
        self.frame = self.stamp = self.latest = None

    def observe_stamp(self, stamp):
        if self.stamp is not None and stamp < self.stamp - 2.0:
            self.reset()
        self.stamp = stamp if self.stamp is None else max(self.stamp, stamp)

    def add(self, points, frame, stamp, now, intensity):
        self.observe_stamp(stamp)
        if self.mode == "single_frame":
            points = tuple(points)
            if points and len(points) <= self.limit:
                self.latest = Snapshot(points, frame, stamp, stamp, intensity)
            return
        self.expire(now)
        if self.frame != frame or self.intensity != intensity:
            self.cells.clear()
            self.frame, self.intensity = frame, intensity
        for point in points:
            key = tuple(math.floor(value / self.voxel) for value in point[:3])
            self.cells[key] = (now, stamp, point)
            self.cells.move_to_end(key)
            if len(self.cells) > self.limit:
                self.cells.popitem(last=False)

    def describe(self, now):
        if self.mode == "single_frame":
            if self.latest is not None:
                return len(self.latest.points), None
            return 0, None
        self.expire(now)
        if not self.cells:
            return 0, None
        first = next(iter(self.cells.values()))[0]
        last = self.cells[next(reversed(self.cells))][0]
        return len(self.cells), (self.window, max(0.0, last - first))

    def snapshot(self, now):
        if self.mode == "single_frame":
            return self.latest
        self.expire(now)
        if not self.cells:
            return None
        stamps = [item[1] for item in self.cells.values()]
        return Snapshot(tuple(item[2] for item in self.cells.values()), self.frame,
                        min(stamps), max(stamps), self.intensity)


def decode_pointcloud(msg, transform=None):
    """Decode organized and unorganized PointCloud2, including row padding."""
    fields = {field.name: field for field in msg.fields}
    names = ["x", "y", "z"]
    if "intensity" in fields:
        names.append("intensity")
    formats = {1: "b", 2: "B", 3: "h", 4: "H", 5: "i", 6: "I", 7: "f", 8: "d"}
    endian = ">" if msg.is_bigendian else "<"
    unpackers = []
    for name in names:
        field = fields.get(name)
        if field is None or field.count != 1 or field.datatype not in formats:
            raise ValueError("Invalid PointCloud2 field")
        unpacker = struct.Struct(endian + formats[field.datatype])
        if field.offset < 0 or field.offset + unpacker.size > msg.point_step:
            raise ValueError("PointCloud2 field extends past point_step")
        unpackers.append((field.offset, unpacker))
    if (msg.width <= 0 or msg.height <= 0 or msg.row_step < msg.width * msg.point_step
            or len(msg.data) != msg.row_step * msg.height):
        raise ValueError("Invalid PointCloud2 dimensions")

    def points():
        for row in range(msg.height):
            for col in range(msg.width):
                start = row * msg.row_step + col * msg.point_step
                point = tuple(unpacker.unpack_from(msg.data, start + offset)[0]
                              for offset, unpacker in unpackers)
                if not all(math.isfinite(value) and abs(value) <= 3.4028234663852886e38 for value in point):
                    continue
                if transform is not None:
                    point = (*transform(*point[:3]), *point[3:])
                    if not all(math.isfinite(value) and abs(value) <= 3.4028234663852886e38
                               for value in point[:3]):
                        continue
                yield point

    return points(), len(names) == 4


def point_transform(transform):
    t, q = transform.translation, transform.rotation
    norm = math.hypot(q.x, q.y, q.z, q.w)
    if not norm or not all(math.isfinite(value) for value in (norm, t.x, t.y, t.z)):
        raise ValueError("Invalid TF transform")
    a, b, c, w = q.x / norm, q.y / norm, q.z / norm, q.w / norm

    def apply(x, y, z):
        u, v, s = 2 * (b * z - c * y), 2 * (c * x - a * z), 2 * (a * y - b * x)
        return (x + w * u + b * s - c * v + t.x,
                y + w * v + c * u - a * s + t.y,
                z + w * s + a * v - b * u + t.z)

    return apply


def unique_service_owner(node, name, service_type, allow):
    if dict(node.get_service_names_and_types()).get(name) != [service_type]:
        return False
    nodes = Counter(node.get_node_names_and_namespaces())
    providers = []
    for (node_name, namespace), count in nodes.items():
        services = dict(node.get_service_names_and_types_by_node(node_name, namespace))
        if name in services:
            if services[name] != [service_type] or count != 1:
                return False
            providers.append(f"{namespace.rstrip('/')}/{node_name}")
    return len(providers) == 1 and providers[0] in allow


def service_class(strategy):
    if strategy == "pgo_save_maps":
        from pgo_interfaces.srv import SaveMaps
        return SaveMaps
    from std_srvs.srv import Trigger
    return Trigger


def service_ready(node, client, strategy, config):
    return (client.service_is_ready() and unique_service_owner(
        node, config["service_name"], SERVICE_TYPES[strategy], config["allowed_owners"]))


def service_request(strategy, service, path):
    if strategy == "pgo_save_maps":
        return service.Request(file_path=str(path), save_patches=False)
    return service.Request()


def await_response(rclpy, node, future, path, timeout):
    deadline = time.monotonic() + timeout
    while not future.done():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("ROS save response timed out")
        rclpy.spin_once(node, timeout_sec=min(remaining, 0.2))
    response = future.result()
    if not response.success:
        raise ValueError("ROS save service reported failure")
    if response.message != f"Map saved to {path}":
        raise ValueError("ROS save service returned an unexpected path")
