"""PCT projection and traversability kernels shared by NumPy and CuPy."""

import math
from contextlib import nullcontext

UNKNOWN = 1e6


def project(xp, points, center, shape, resolution, first, step, *, gpu):
    slices, width, height = shape
    # PCT's getIndexLine takes float16 arguments, promotes them to float,
    # then uses C round (ties away from zero) after division by the resolution.
    with nullcontext() if gpu else xp.errstate(over="ignore", invalid="ignore"):
        xy = points[:, :2].astype(xp.float16).astype(xp.float32)
        origin = xp.asarray(center, dtype=xp.float16).astype(xp.float32)
        scaled = (xy - origin).astype(xp.float64) / resolution
        rounded = xp.copysign(xp.floor(xp.abs(scaled) + 0.5), scaled)
    rounded += xp.asarray((width // 2, height // 2), dtype=xp.float64)
    valid = ((rounded[:, 0] >= 0) & (rounded[:, 0] < width)
             & (rounded[:, 1] >= 0) & (rounded[:, 1] < height))
    ix, iy = rounded[valid].astype(xp.int64).T
    z = points[valid, 2]
    thresholds = xp.asarray([first + i * step for i in range(slices)], dtype=xp.float32)
    bucket = xp.searchsorted(thresholds, z, side="left")
    plane = width * height
    cell = ix * height + iy
    ground = xp.full(shape, -UNKNOWN, dtype=xp.float32)
    ceiling = xp.full(shape, UNKNOWN, dtype=xp.float32)

    # Each point updates its first ground slice and its last ceiling slice.
    # Prefix maxima and suffix minima then apply the same point to the other slices.
    if gpu:
        scatter = xp.ElementwiseKernel(
            "int64 bucket, int64 cell, float32 z, int64 plane, int64 slices",
            "raw float32 ground, raw float32 ceiling",
            """
            if (bucket < slices)
                update(&ground[bucket * plane + cell], z, true);
            if (bucket > 0)
                update(&ceiling[(bucket - 1) * plane + cell], z, false);
            """, "pct_scatter_extrema", preamble="""
            __device__ void update(float* destination, float z, bool maximum) {
                auto bits = reinterpret_cast<int*>(destination);
                int observed = atomicCAS(bits, 0, 0);
                int expected;
                do {
                    expected = observed;
                    float value = __int_as_float(expected);
                    float next = maximum ? fmaxf(value, z) : fminf(value, z);
                    observed = atomicCAS(bits, expected, __float_as_int(next));
                } while (observed != expected);
            }
            """)
        scatter(bucket.astype(xp.int64), cell, z, xp.int64(plane), xp.int64(slices), ground, ceiling)
    else:
        keep_ground, keep_ceiling = bucket < slices, bucket > 0
        xp.maximum.at(ground.ravel(), bucket[keep_ground] * plane + cell[keep_ground], z[keep_ground])
        xp.minimum.at(ceiling.ravel(), (bucket[keep_ceiling] - 1) * plane + cell[keep_ceiling], z[keep_ceiling])
    for i in range(1, slices):
        xp.maximum(ground[i - 1], ground[i], out=ground[i])
        j = slices - i - 1
        xp.minimum(ceiling[j + 1], ceiling[j], out=ceiling[j])
    return ground, ceiling


def shifted_views(width, height, radius):
    for dy in range(-min(radius, height - 1), min(radius, height - 1) + 1):
        for dx in range(-min(radius, width - 1), min(radius, width - 1) + 1):
            dst = (slice(None), slice(max(-dx, 0), width - max(dx, 0)),
                   slice(max(-dy, 0), height - max(dy, 0)))
            src = (slice(None), slice(max(dx, 0), width - max(-dx, 0)),
                   slice(max(dy, 0), height - max(-dy, 0)))
            yield dx, dy, dst, src


def inpaint(xp, ground, steps):
    valid = ground > -1e5
    seen = valid.any(axis=0)
    hole = (~seen & (xp.cumsum(seen, axis=0) > 0)
            & (xp.cumsum(seen[::-1], axis=0)[::-1] > 0)
            & (xp.cumsum(seen, axis=1) > 0)
            & (xp.cumsum(seen[:, ::-1], axis=1)[:, ::-1] > 0))
    todo = xp.broadcast_to(hole, ground.shape).copy()
    current = xp.where(valid, ground, xp.nan).astype(xp.float64)
    nearby = {(dx, dy): (dst, src) for dx, dy, dst, src in shifted_views(*ground.shape[1:], 1)}
    for _ in range(steps):
        if not bool(todo.any()):
            break
        total = xp.zeros_like(current)
        count = xp.zeros(ground.shape, dtype=xp.uint8)
        for offset in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            dst, src = nearby[offset]
            values = current[src]
            known = ~xp.isnan(values)
            total[dst] += xp.where(known, values, 0)
            count[dst] += known
        update = todo & (count > 0)
        current[update] = total[update] / count[update]
        todo &= ~update
    return xp.where(xp.isnan(current), -UNKNOWN, current).astype(xp.float32)


def traversal_cost(xp, ground, ceiling, resolution, trav, cost):
    _, width, height = ground.shape
    delta_x = xp.maximum((ground[:, 1:-1, 1:-1] - ground[:, :-2, 1:-1]) ** 2,
                         (ground[:, 1:-1, 1:-1] - ground[:, 2:, 1:-1]) ** 2)
    delta_y = xp.maximum((ground[:, 1:-1, 1:-1] - ground[:, 1:-1, :-2]) ** 2,
                         (ground[:, 1:-1, 1:-1] - ground[:, 1:-1, 2:]) ** 2)
    grad_sum = xp.zeros_like(ground)
    grad_max = xp.zeros_like(ground)
    grad_sum[:, 1:-1, 1:-1] = delta_x + delta_y
    grad_max[:, 1:-1, 1:-1] = xp.maximum(delta_x, delta_y)
    del delta_x, delta_y

    stand_sq = (cost["standing_slope_factor"] * resolution * math.tan(trav["slope_max"])) ** 2
    cross_sq = trav["step_max"] ** 2
    half = trav["kernel_size"] // 2
    threshold = int(trav["standable_ratio"] * (2 * half + 1) ** 2) - 1
    standable = grad_sum.astype(xp.float64) < stand_sq
    count = xp.zeros(ground.shape, dtype=xp.int32)
    for _, _, dst, src in shifted_views(width, height, half):
        count[dst] += standable[src]
    interval = (ceiling - ground).astype(xp.float64)
    clearance = xp.maximum(0, cost["clearance_weight"] * (trav["interval_free"] - interval)).astype(xp.float32)
    slope = grad_sum.astype(xp.float64) <= stand_sq
    steps = (grad_max.astype(xp.float64) <= cross_sq) & (count >= threshold)
    extra = xp.where(slope, cost["slope_weight"] * grad_sum.astype(xp.float64) / stand_sq,
                     cost["step_weight"] * grad_max.astype(xp.float64) / cross_sq)
    return xp.where((interval < trav["interval_min"]) | (~slope & ~steps),
                    trav["cost_barrier"], clearance + extra).astype(xp.float32)


def inflation(xp, raw, resolution, trav, cost):
    _, width, height = raw.shape
    safe, radius = trav["safe_margin"], trav["inflation"]
    half = int((safe + radius) / resolution)
    barrier = raw.astype(xp.float64) >= trav["cost_barrier"] - 0.001
    distance = xp.full_like(raw, UNKNOWN)
    for dx, dy, dst, src in shifted_views(width, height, half):
        d = math.hypot(dx, dy)
        xp.minimum(distance[dst], xp.where(barrier[src], xp.float32(d), xp.float32(UNKNOWN)),
                   out=distance[dst])
    influence = xp.float32(cost["distance_influence_factor"] * safe / resolution)
    adjusted = xp.where(barrier, raw, xp.maximum(xp.float32(0.001), raw - raw * (distance / influence)))
    result = xp.zeros_like(raw)
    for dx, dy, dst, src in shifted_views(width, height, half):
        score = xp.float32(max(0.0, min(1.0, 1 - (math.hypot(dx, dy) * resolution - radius)
                                      / (safe + resolution))))
        xp.maximum(result[dst], adjusted[src] * score, out=result[dst])
    return result


def kept_slices(xp, ground, inflated, trav, keep_all):
    size = ground.shape[0]
    if keep_all:
        return list(range(size))
    kept = [0]
    if size > 1:
        last, middle = 0, 1
        while middle < size - 2:
            unique = (((ground[middle] - ground[last] > 0) | (inflated[last] > inflated[middle]))
                      & (ground[middle + 1] - ground[middle] > 0)
                      & (inflated[middle] < trav["cost_barrier"]))
            if bool(xp.any(unique)):
                kept.append(middle)
                last = middle
            middle += 1
        kept.append(middle)
    return kept


def channels(xp, ground, ceiling, inflated, kept, *, gpu):
    indices = xp.asarray(kept)
    trav = inflated[indices]
    ground = ground[indices]
    ceiling = ceiling[indices]
    output = xp.zeros((5, *trav.shape), dtype=xp.float16)
    with nullcontext() if gpu else xp.errstate(over="ignore", invalid="ignore"):
        output[0] = trav
        output[1, :, 1:-1, :] = trav[:, 2:, :] - trav[:, :-2, :]
        output[2, :, :, 1:-1] = trav[:, :, 2:] - trav[:, :, :-2]
        output[3] = xp.where(ground > -UNKNOWN, ground, xp.nan)
        output[4] = xp.where(ceiling < UNKNOWN, ceiling, xp.nan)
    return output
