#!/usr/bin/env python3
"""
Generates Tsuji's built-in equirectangular Radiance (.hdr) environment maps:
  - public/hdri/forest.hdr  (default — Blender-inspired sunlit outdoor clearing)
  - public/hdri/studio.hdr  (neutral 3-point softbox studio cyclorama)
  - public/hdri/sunset.hdr  (warm golden-hour horizon + cool twilight sky)

Every pixel is evaluated directly from its 3D unit sphere direction (dx, dy, dz)
so there are zero seams at u=0/1 or at the zenith/nadir poles.
"""

from __future__ import annotations

import os
import struct
from pathlib import Path
import numpy as np


def encode_rgbe(rgb: np.ndarray) -> np.ndarray:
    """Convert float32 (H, W, 3) linear HDR RGB to uint8 (H, W, 4) Radiance RGBE."""
    rgb = np.maximum(rgb, 0.0).astype(np.float32)
    max_c = np.max(rgb, axis=-1)
    h, w = max_c.shape
    rgbe = np.zeros((h, w, 4), dtype=np.uint8)

    nonzero = max_c >= 1e-32
    mantissa, exponent = np.frexp(max_c[nonzero])
    scale = (mantissa * 256.0) / max_c[nonzero]

    for c in range(3):
        vals = np.clip(np.floor(rgb[..., c][nonzero] * scale), 0, 255).astype(np.uint8)
        rgbe[..., c][nonzero] = vals
    rgbe[..., 3][nonzero] = np.clip(exponent + 128, 0, 255).astype(np.uint8)
    return rgbe


def rle_encode_channel(chan: np.ndarray) -> bytes:
    """Radiance adaptive RLE for a single 1D uint8 channel scanline."""
    n = len(chan)
    out = bytearray()
    i = 0
    while i < n:
        # Look for a run of >= 4 identical bytes
        run_val = int(chan[i])
        run_len = 1
        while i + run_len < n and run_len < 127 and int(chan[i + run_len]) == run_val:
            run_len += 1
        if run_len >= 4:
            out.append(128 + run_len)
            out.append(run_val)
            i += run_len
            continue

        # Otherwise emit a non-run literal packet up to 128 bytes, stopping before a >=4 run
        lit_start = i
        lit_len = 0
        while i + lit_len < n and lit_len < 128:
            # Peek if a run of >= 4 starts here
            if i + lit_len + 3 < n:
                v = int(chan[i + lit_len])
                if (
                    int(chan[i + lit_len + 1]) == v
                    and int(chan[i + lit_len + 2]) == v
                    and int(chan[i + lit_len + 3]) == v
                ):
                    if lit_len > 0:
                        break
            lit_len += 1
        if lit_len == 0:
            lit_len = 1
        out.append(lit_len)
        out.extend(chan[lit_start : lit_start + lit_len].tobytes())
        i += lit_len
    return bytes(out)


def write_hdr(path: Path, rgb: np.ndarray) -> None:
    """Write a standard 32-bit_rle_rgbe Radiance .hdr file."""
    h, w, _ = rgb.shape
    rgbe = encode_rgbe(rgb)
    header = (
        "#?RADIANCE\n"
        "# Generated for Tsuji built-in HDRI library\n"
        "FORMAT=32-bit_rle_rgbe\n\n"
        f"-Y {h} +X {w}\n"
    ).encode("ascii")

    scan_hdr = struct.pack(">BBBB", 2, 2, (w >> 8) & 0xFF, w & 0xFF)
    chunks = [header]
    for y in range(h):
        chunks.append(scan_hdr)
        row = rgbe[y]
        for c in range(4):
            chunks.append(rle_encode_channel(row[:, c]))

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"".join(chunks))


def sphere_dirs(w: int, h: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Unit direction vectors (dx, dy, dz) matching Three.js EquirectangularReflectionMapping."""
    u = (np.arange(w, dtype=np.float32) + 0.5) / w
    v = (np.arange(h, dtype=np.float32) + 0.5) / h
    uu, vv = np.meshgrid(u, v)
    # phi: azimuth around Y; theta: polar angle from +Y zenith (0 at top, pi at bottom)
    phi = (uu - 0.5) * (2.0 * np.pi)
    theta = vv * np.pi
    sin_t = np.sin(theta)
    dx = sin_t * np.sin(phi)
    dy = np.cos(theta)
    dz = sin_t * np.cos(phi)
    return dx, dy, dz


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def value_noise_3d(x: np.ndarray, y: np.ndarray, z: np.ndarray, seed: int = 0) -> np.ndarray:
    """Fast vectorized trilinear 3D value noise on grid coordinates."""
    ix = np.floor(x).astype(np.int32)
    iy = np.floor(y).astype(np.int32)
    iz = np.floor(z).astype(np.int32)
    fx = x - ix
    fy = y - iy
    fz = z - iz
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)
    uz = fz * fz * (3.0 - 2.0 * fz)

    def h(nx: np.ndarray, ny: np.ndarray, nz: np.ndarray) -> np.ndarray:
        n = (
            nx.astype(np.int64) * 374761393
            + ny.astype(np.int64) * 668265263
            + nz.astype(np.int64) * 2147483647
            + np.int64(seed) * 1597334677
        ) & 0x7FFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0x7FFFFFFF
        n = (n ^ (n >> 16)) & 0x7FFFFFFF
        return n.astype(np.float32) / float(0x7FFFFFFF)

    c000 = h(ix, iy, iz)
    c100 = h(ix + 1, iy, iz)
    c010 = h(ix, iy + 1, iz)
    c110 = h(ix + 1, iy + 1, iz)
    c001 = h(ix, iy, iz + 1)
    c101 = h(ix + 1, iy, iz + 1)
    c011 = h(ix, iy + 1, iz + 1)
    c111 = h(ix + 1, iy + 1, iz + 1)

    x00 = c000 + (c100 - c000) * ux
    x10 = c010 + (c110 - c010) * ux
    x01 = c001 + (c101 - c001) * ux
    x11 = c011 + (c111 - c011) * ux
    y0 = x00 + (x10 - x00) * uy
    y1 = x01 + (x11 - x01) * uy
    return y0 + (y1 - y0) * uz


def fbm3(dx: np.ndarray, dy: np.ndarray, dz: np.ndarray, base_freq: float, octaves: int, seed: int) -> np.ndarray:
    acc = np.zeros_like(dx)
    amp = 0.5
    freq = base_freq
    norm = 0.0
    for i in range(octaves):
        acc += amp * value_noise_3d(dx * freq, dy * freq, dz * freq, seed + i * 31)
        norm += amp
        freq *= 2.07
        amp *= 0.5
    return acc / norm


def make_forest(w: int = 1024, h: int = 512) -> np.ndarray:
    """Blender-style sunlit outdoor clearing with sky, clouds, treeline, sun lobe & ground."""
    dx, dy, dz = sphere_dirs(w, h)
    sun = np.array([0.55, 0.58, 0.60], dtype=np.float32)
    sun /= np.linalg.norm(sun)
    cos_sun = np.clip(dx * sun[0] + dy * sun[1] + dz * sun[2], -1.0, 1.0)

    # Sky dome
    sky_t = np.clip(dy, 0.0, 1.0)
    zenith = np.array([0.28, 0.54, 1.15], dtype=np.float32)
    horizon_sky = np.array([1.05, 1.12, 1.18], dtype=np.float32)
    sky = horizon_sky * (1.0 - sky_t ** 0.55)[..., None] + zenith * (sky_t ** 0.55)[..., None]

    # Soft organic clouds
    cloud_noise = fbm3(dx * 1.4, dy * 2.2, dz * 1.4, base_freq=2.6, octaves=5, seed=7)
    clouds = smoothstep(0.47, 0.74, cloud_noise) * smoothstep(0.02, 0.35, dy)
    cloud_lit = np.array([1.75, 1.72, 1.65], dtype=np.float32) + np.array([0.6, 0.5, 0.35], dtype=np.float32) * np.clip(cos_sun, 0.0, 1.0)[..., None]
    sky = sky * (1.0 - 0.65 * clouds[..., None]) + cloud_lit * (0.65 * clouds[..., None])

    # Distant forest / hill treeline band around horizon
    ridge = 0.08 + 0.14 * fbm3(dx, np.zeros_like(dy), dz, base_freq=4.5, octaves=4, seed=19)
    canopy_tex = fbm3(dx * 2.0, dy * 4.0, dz * 2.0, base_freq=10.0, octaves=4, seed=43)
    tree_mask = smoothstep(ridge + 0.025, ridge - 0.015, dy) * smoothstep(-0.12, 0.02, dy)

    canopy_dark = np.array([0.11, 0.18, 0.09], dtype=np.float32)
    canopy_warm = np.array([0.30, 0.37, 0.17], dtype=np.float32)
    canopy_col = canopy_dark + (canopy_warm - canopy_dark) * canopy_tex[..., None]
    # Sunlit foliage rim
    canopy_col += np.array([0.28, 0.25, 0.12], dtype=np.float32) * (np.clip(cos_sun, 0.0, 1.0) ** 2.0)[..., None]

    # Ground meadow/earth bounce below horizon
    ground_t = np.clip(-dy, 0.0, 1.0)
    ground_var = fbm3(dx, dy, dz, base_freq=6.0, octaves=4, seed=101)
    ground_hi = np.array([0.24, 0.25, 0.16], dtype=np.float32)
    ground_lo = np.array([0.09, 0.09, 0.07], dtype=np.float32)
    ground = (ground_hi * (1.0 - ground_t ** 0.6)[..., None] + ground_lo * (ground_t ** 0.6)[..., None]) * (0.75 + 0.5 * ground_var[..., None])

    # Blend sky -> ground -> treeline
    horizon_blend = smoothstep(-0.02, 0.02, dy)[..., None]
    env = ground * (1.0 - horizon_blend) + sky * horizon_blend
    env = env * (1.0 - tree_mask[..., None]) + canopy_col * tree_mask[..., None]

    # High-dynamic-range sun disc + Mie atmospheric corona (above treeline)
    sun_vis = smoothstep(0.05, 0.20, dy)
    mie = (np.maximum(0.0, cos_sun) ** 14.0) * 1.6 + (np.maximum(0.0, cos_sun) ** 120.0) * 5.5
    disc = smoothstep(0.9965, 0.9992, cos_sun) * 20.0
    sun_rgb = np.array([1.0, 0.92, 0.76], dtype=np.float32) * (mie + disc)[..., None] * sun_vis[..., None]
    env += sun_rgb

    return env


def make_studio(w: int = 1024, h: int = 512) -> np.ndarray:
    """Clean 3-point softbox studio cyclorama HDRI for neutral lookdev."""
    dx, dy, dz = sphere_dirs(w, h)

    # Smooth neutral studio ambient dome
    up = np.clip(dy, -1.0, 1.0)
    ceiling = np.array([0.34, 0.36, 0.40], dtype=np.float32)
    wall = np.array([0.22, 0.23, 0.25], dtype=np.float32)
    floor = np.array([0.07, 0.07, 0.08], dtype=np.float32)
    env = np.where(
        up[..., None] >= 0,
        wall + (ceiling - wall) * (np.clip(up, 0, 1) ** 0.7)[..., None],
        wall + (floor - wall) * (np.clip(-up, 0, 1) ** 0.6)[..., None],
    )

    def softbox(dir_vec: list[float], rx: float, ry: float, color: list[float], power: float) -> np.ndarray:
        d = np.array(dir_vec, dtype=np.float32)
        d /= np.linalg.norm(d)
        up_ref = np.array([0.0, 1.0, 0.0], dtype=np.float32)
        right = np.cross(up_ref, d)
        right /= np.linalg.norm(right)
        local_up = np.cross(d, right)

        front = dx * d[0] + dy * d[1] + dz * d[2]
        u_proj = dx * right[0] + dy * right[1] + dz * right[2]
        v_proj = dx * local_up[0] + dy * local_up[1] + dz * local_up[2]

        # Soft rectangular softbox falloff on front hemisphere
        sx = 1.0 - smoothstep(rx * 0.72, rx, np.abs(u_proj))
        sy = 1.0 - smoothstep(ry * 0.72, ry, np.abs(v_proj))
        mask = sx * sy * smoothstep(0.1, 0.35, front)
        # Subtle softbox diffuser center hotspot
        hotspot = 0.75 + 0.35 * np.exp(-((u_proj / rx) ** 2 + (v_proj / ry) ** 2) * 1.5)
        return np.array(color, dtype=np.float32) * (power * mask * hotspot)[..., None]

    # Key softbox (warm-white, front-left-top)
    env += softbox([-0.6, 0.65, 0.55], 0.34, 0.24, [1.0, 0.96, 0.90], 10.5)
    # Cool fill softbox (front-right)
    env += softbox([0.82, 0.22, 0.48], 0.42, 0.34, [0.82, 0.90, 1.0], 3.2)
    # Crisp overhead rim strip (back-top)
    env += softbox([0.15, 0.72, -0.78], 0.55, 0.14, [0.98, 0.99, 1.0], 6.0)
    # Subtle warm bounce strip low-back
    env += softbox([-0.4, -0.15, -0.85], 0.6, 0.18, [0.95, 0.85, 0.75], 1.1)

    return env


def make_sunset(w: int = 1024, h: int = 512) -> np.ndarray:
    """Warm golden-hour sunset with deep indigo zenith and glowing horizon."""
    dx, dy, dz = sphere_dirs(w, h)
    sun = np.array([-0.65, 0.16, 0.74], dtype=np.float32)
    sun /= np.linalg.norm(sun)
    cos_sun = np.clip(dx * sun[0] + dy * sun[1] + dz * sun[2], -1.0, 1.0)

    sky_t = np.clip(dy, 0.0, 1.0)
    zenith = np.array([0.12, 0.18, 0.48], dtype=np.float32)
    mid_sky = np.array([0.55, 0.34, 0.52], dtype=np.float32)
    horizon_warm = np.array([1.45, 0.62, 0.28], dtype=np.float32)

    sky = np.where(
        sky_t[..., None] < 0.28,
        horizon_warm + (mid_sky - horizon_warm) * (sky_t / 0.28)[..., None],
        mid_sky + (zenith - mid_sky) * (np.maximum(0.0, (sky_t - 0.28) / 0.72) ** 0.75)[..., None],
    )

    # Wispy backlit sunset clouds
    cloud_noise = fbm3(dx * 1.8, dy * 3.5, dz * 1.8, base_freq=3.0, octaves=5, seed=23)
    clouds = smoothstep(0.49, 0.74, cloud_noise) * smoothstep(0.01, 0.30, dy)
    cloud_rim = np.array([2.2, 0.95, 0.42], dtype=np.float32) * (0.25 + 0.75 * np.maximum(0.0, cos_sun))[..., None]
    sky = sky * (1.0 - 0.55 * clouds[..., None]) + cloud_rim * (0.55 * clouds[..., None])

    # Dusk ground bounce
    ground_t = np.clip(-dy, 0.0, 1.0)
    ground_hi = np.array([0.22, 0.14, 0.12], dtype=np.float32)
    ground_lo = np.array([0.05, 0.04, 0.06], dtype=np.float32)
    ground = ground_hi * (1.0 - ground_t ** 0.6)[..., None] + ground_lo * (ground_t ** 0.6)[..., None]

    hb = smoothstep(-0.02, 0.025, dy)[..., None]
    env = ground * (1.0 - hb) + sky * hb

    # Warm golden sun + horizon glow
    mie = (np.maximum(0.0, cos_sun) ** 8.0) * 1.4 + (np.maximum(0.0, cos_sun) ** 90.0) * 5.0
    disc = smoothstep(0.9965, 0.9992, cos_sun) * 22.0
    env += np.array([1.0, 0.62, 0.25], dtype=np.float32) * (mie + disc)[..., None] * smoothstep(-0.02, 0.05, dy)[..., None]

    return env


def save_preview_png(hdr: np.ndarray, png_path: Path) -> None:
    """ACES-like filmic tonemap + sRGB preview PNG for quick visual inspection."""
    from PIL import Image

    x = hdr * 0.8
    a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14
    mapped = np.clip((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0)
    srgb = np.where(mapped <= 0.0031308, mapped * 12.92, 1.055 * (mapped ** (1.0 / 2.4)) - 0.055)
    img = Image.fromarray((np.clip(srgb, 0.0, 1.0) * 255.0).astype(np.uint8), mode="RGB")
    png_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(png_path)


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    out_dir = root / "public" / "hdri"
    specs = {
        "forest": make_forest(),
        "studio": make_studio(),
        "sunset": make_sunset(),
    }
    preview_dir = os.environ.get("HDRI_PREVIEW_DIR")
    for name, hdr in specs.items():
        hdr_path = out_dir / f"{name}.hdr"
        write_hdr(hdr_path, hdr)
        print(f"Wrote {hdr_path} ({hdr_path.stat().st_size / 1024:.1f} KB), max={hdr.max():.2f}, mean={hdr.mean():.3f}")
        if preview_dir:
            save_preview_png(hdr, Path(preview_dir) / f"{name}_preview.png")


if __name__ == "__main__":
    main()
