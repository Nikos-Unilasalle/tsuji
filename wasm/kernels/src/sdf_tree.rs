//! Analytic SDF tree → indexed surface: the Rust build of
//! src/shared/graph/offthread/sdfTreeMesh.ts, bit for bit (sdfTreeMesh.test.ts
//! compares them). Same program records (mesh/sdfTree.ts), same grid (laid
//! out on the JS side by sdfTreeGrid), same brick pruning, same arithmetic in
//! the same order — no fused multiply-adds, no `hypot`.

const RECORD: usize = 24;
const OPC_SHAPE: f32 = 1.0;
const BRICK: usize = 8;
const SUPER: usize = 4;
const S1: usize = BRICK + 1;
const CELLS: usize = BRICK * BRICK * BRICK;

const EDGES: [(usize, usize, usize); 12] = [
    (0, 1, 0), (2, 3, 0), (4, 5, 0), (6, 7, 0),
    (0, 2, 1), (1, 3, 1), (4, 6, 1), (5, 7, 1),
    (0, 4, 2), (1, 5, 2), (2, 6, 2), (3, 7, 2),
];

pub struct Grid {
    pub origin: [f64; 3],
    pub cell: f64,
    pub n: [usize; 3],
}

#[inline]
fn len3(x: f64, y: f64, z: f64) -> f64 {
    (x * x + y * y + z * z).sqrt()
}

#[inline]
fn len2(x: f64, y: f64) -> f64 {
    // Matches the JS len(x, y) = sqrt(x² + y² + 0²).
    (x * x + y * y + 0.0 * 0.0).sqrt()
}

#[inline]
fn jmin(a: f64, b: f64) -> f64 {
    if a < b { a } else { b }
}

#[inline]
fn jmax(a: f64, b: f64) -> f64 {
    if a > b { a } else { b }
}

#[allow(clippy::too_many_arguments)]
fn sd_shape(id: f64, x: f64, y: f64, z: f64, a: f64, b: f64, c: f64, round: f64) -> f64 {
    match id as i32 {
        0 => len3(x, y, z) - a,
        1 => {
            let r = jmin(jmin(jmin(round, a), b), c);
            let qx = x.abs() - a + r;
            let qy = y.abs() - b + r;
            let qz = z.abs() - c + r;
            len3(jmax(qx, 0.0), jmax(qy, 0.0), jmax(qz, 0.0)) + jmin(jmax(jmax(qx, qy), qz), 0.0) - r
        }
        2 => {
            let r = jmin(jmin(round, a), b);
            let dx = len2(x, z) - a + r;
            let dy = y.abs() - b + r;
            jmin(jmax(dx, dy), 0.0) + len2(jmax(dx, 0.0), jmax(dy, 0.0)) - r
        }
        3 => {
            let cy = y - jmax(-b, jmin(b, y));
            len3(x, cy, z) - a
        }
        4 => len2(len2(x, z) - a, y) - b,
        5 => {
            let qx = len2(x, z);
            let qy = y;
            let (h, r1, r2) = (b, a, c);
            let k2x = r2 - r1;
            let k2y = 2.0 * h;
            let cax = qx - jmin(qx, if qy < 0.0 { r1 } else { r2 });
            let cay = qy.abs() - h;
            let k2d = k2x * k2x + k2y * k2y;
            let t = if k2d > 0.0 { jmax(0.0, jmin(1.0, ((r2 - qx) * k2x + (h - qy) * k2y) / k2d)) } else { 0.0 };
            let cbx = qx - r2 + k2x * t;
            let cby = qy - h + k2y * t;
            let s = if cbx < 0.0 && cay < 0.0 { -1.0 } else { 1.0 };
            s * jmin(cax * cax + cay * cay, cbx * cbx + cby * cby).sqrt() - round
        }
        6 => {
            let rx = jmax(a, 1e-6);
            let ry = jmax(b, 1e-6);
            let rz = jmax(c, 1e-6);
            let k0 = len3(x / rx, y / ry, z / rz);
            let k1 = len3(x / (rx * rx), y / (ry * ry), z / (rz * rz));
            if k1 > 1e-12 { (k0 * (k0 - 1.0)) / k1 } else { -jmin(jmin(rx, ry), rz) }
        }
        7 => {
            let qx = len2(x, z);
            let qy = y + b;
            let h = 2.0 * b;
            let d = a - c;
            if h <= d.abs() {
                return jmin(len2(qx, qy) - a, len2(qx, qy - h) - c);
            }
            let sb = d / h;
            let sa = (1.0 - sb * sb).sqrt();
            let k = -sb * qx + sa * qy;
            if k < 0.0 {
                return len2(qx, qy) - a;
            }
            if k > sa * h {
                return len2(qx, qy - h) - c;
            }
            qx * sa + qy * sb - a
        }
        _ => f64::INFINITY,
    }
}

const KEEP: u8 = 0;
const USE_B: u8 = 1;
const USE_A: u8 = 2;

const OPC_COMBINE: f32 = 2.0;
const OPC_GRID: f32 = 3.0;
const OPC_PUSH: f32 = 4.0;
const OPC_POP: f32 = 5.0;
const GRID_HEADER: usize = 7;

// ---------------------------------------------------------------- noise (src/shared/math/valueNoise.ts)

const HX: i32 = 0x27d4eb2d;
const HY: i32 = 0x165667b1;
const HZ: i32 = 0x61c88647;

fn hash_corner(hx: i32, hy: i32, hz: i32) -> f64 {
    let mut h = (hx ^ hy ^ hz) as u32;
    h = (h ^ (h >> 15)).wrapping_mul(0x2c1b3c6d);
    h = (h ^ (h >> 12)).wrapping_mul(0x297a2d39);
    h ^= h >> 15;
    h as f64 / 4294967296.0
}

/// JS `x | 0` for the lattice coordinates.
fn to_i32(x: f64) -> i32 {
    (x as i64) as i32
}

fn octave(x: f64, y: f64, z: f64) -> f64 {
    let x0 = x.floor();
    let y0 = y.floor();
    let z0 = z.floor();
    let mut fx = x - x0;
    let mut fy = y - y0;
    let mut fz = z - z0;
    fx = fx * fx * (3.0 - 2.0 * fx);
    fy = fy * fy * (3.0 - 2.0 * fy);
    fz = fz * fz * (3.0 - 2.0 * fz);
    let hx0 = to_i32(x0).wrapping_mul(HX);
    let hx1 = hx0.wrapping_add(HX);
    let hy0 = to_i32(y0).wrapping_mul(HY);
    let hy1 = hy0.wrapping_add(HY);
    let hz0 = to_i32(z0).wrapping_mul(HZ);
    let hz1 = hz0.wrapping_add(HZ);

    let mut a = hash_corner(hx0, hy0, hz0);
    let mut b = hash_corner(hx1, hy0, hz0);
    let ab0 = a + (b - a) * fx;
    a = hash_corner(hx0, hy1, hz0);
    b = hash_corner(hx1, hy1, hz0);
    let cd0 = a + (b - a) * fx;
    let p0 = ab0 + (cd0 - ab0) * fy;
    a = hash_corner(hx0, hy0, hz1);
    b = hash_corner(hx1, hy0, hz1);
    let ab1 = a + (b - a) * fx;
    a = hash_corner(hx0, hy1, hz1);
    b = hash_corner(hx1, hy1, hz1);
    let cd1 = a + (b - a) * fx;
    let p1 = ab1 + (cd1 - ab1) * fy;
    p0 + (p1 - p0) * fz
}

fn value_noise3(x: f64, y: f64, z: f64, octaves: f64) -> f64 {
    if !x.is_finite() || !y.is_finite() || !z.is_finite() {
        return 0.0;
    }
    let mut total = 0.0;
    let mut amplitude = 0.5;
    let mut frequency = 1.0;
    let mut i = 0.0;
    while i < octaves {
        total += amplitude * octave(x * frequency + i * 17.31, y * frequency + i * 5.77, z * frequency + i * 11.13);
        amplitude *= 0.5;
        frequency *= 2.0;
        i += 1.0;
    }
    total
}

fn noise_max(octaves: f64) -> f64 {
    let mut w = 1.0;
    let mut i = 0.0;
    while i < octaves {
        w *= 0.5;
        i += 1.0;
    }
    1.0 - w
}

const POINT_SLOT: usize = 4;

#[allow(clippy::too_many_arguments)]
fn box_distance(x: f64, y: f64, z: f64, x0: f64, y0: f64, z0: f64, x1: f64, y1: f64, z1: f64) -> f64 {
    let dx = jmax(jmax(x0 - x, 0.0), x - x1);
    let dy = jmax(jmax(y0 - y, 0.0), y - y1);
    let dz = jmax(jmax(z0 - z, 0.0), z - z1);
    len3(dx, dy, dz)
}

fn repeat_axis(q: f64, spacing: f64, count: f64) -> f64 {
    if !(spacing > 0.0) || count <= 1.0 {
        return q;
    }
    let half = (count - 1.0) / 2.0;
    let i = jmin(count - 1.0, jmax(0.0, (q / spacing + half + 0.5).floor()));
    q - spacing * (i - half)
}

fn sample_grid(data: &[f32], o: usize, x: f64, y: f64, z: f64) -> f64 {
    let nx = data[o] as f64;
    let ny = data[o + 1] as f64;
    let nz = data[o + 2] as f64;
    if nx < 2.0 || ny < 2.0 || nz < 2.0 {
        return f64::INFINITY;
    }
    let voxel = data[o + 6] as f64;
    let inv = 1.0 / voxel;
    let mut fx = (x - data[o + 3] as f64) * inv;
    let mut fy = (y - data[o + 4] as f64) * inv;
    let mut fz = (z - data[o + 5] as f64) * inv;
    let mut outside = 0.0;
    if fx < 0.0 || fx > nx - 1.0 || fy < 0.0 || fy > ny - 1.0 || fz < 0.0 || fz > nz - 1.0 {
        let cx = jmin(jmax(fx, 0.0), nx - 1.0);
        let cy = jmin(jmax(fy, 0.0), ny - 1.0);
        let cz = jmin(jmax(fz, 0.0), nz - 1.0);
        outside = len3(fx - cx, fy - cy, fz - cz) * voxel;
        fx = cx;
        fy = cy;
        fz = cz;
    }
    let x0 = jmin(fx.floor(), nx - 2.0);
    let y0 = jmin(fy.floor(), ny - 2.0);
    let z0 = jmin(fz.floor(), nz - 2.0);
    let (tx, ty, tz) = (fx - x0, fy - y0, fz - z0);
    let (nxu, sxy) = (nx as usize, (nx * ny) as usize);
    let i = o + GRID_HEADER + x0 as usize + nxu * y0 as usize + sxy * z0 as usize;
    let v = |k: usize| data[k] as f64;
    let c00 = v(i) + (v(i + 1) - v(i)) * tx;
    let c10 = v(i + nxu) + (v(i + nxu + 1) - v(i + nxu)) * tx;
    let c01 = v(i + sxy) + (v(i + sxy + 1) - v(i + sxy)) * tx;
    let c11 = v(i + sxy + nxu) + (v(i + sxy + nxu + 1) - v(i + sxy + nxu)) * tx;
    let c0 = c00 + (c10 - c00) * ty;
    let c1 = c01 + (c11 - c01) * ty;
    c0 + (c1 - c0) * tz + outside
}

/// The program as a tree of record indices, its interpreter (SdfMachine in
/// mesh/sdfTree.ts) over post-order lists of them, and the per-region
/// specialisation (Field in sdfTreeMesh.ts).
struct Field<'a> {
    rec: &'a [f32],
    grids: &'a [f32],
    offsets: Vec<usize>,
    left: Vec<i32>,
    right: Vec<i32>,
    start: Vec<usize>,
    paints: Vec<u8>,
    guarded: Vec<u8>,
    root: Option<usize>,
    vals: Vec<f64>,
    full: Vec<i32>,
    dist: Vec<f64>,
    col: Vec<f64>,
    has: Vec<u8>,
    pts: Vec<f64>,
}

impl<'a> Field<'a> {
    fn new(rec: &'a [f32], count: usize, depth: usize, point_depth: usize, grids: &'a [f32]) -> Self {
        let mut left = vec![-1i32; count];
        let mut right = vec![-1i32; count];
        let mut start = vec![0usize; count];
        let mut paints = vec![0u8; count];
        let mut guarded = vec![0u8; count];
        let mut stack: Vec<usize> = Vec::new();
        let mut opens: Vec<usize> = Vec::new();
        let mut root = None;
        for i in 0..count {
            let o = i * RECORD;
            let opc = rec[o];
            if opc == OPC_PUSH {
                opens.push(i);
                continue;
            }
            if opc == OPC_SHAPE || opc == OPC_GRID {
                start[i] = i;
                paints[i] = if rec[o + 22] != 0.0 { 1 } else { 0 };
            } else if opc == OPC_POP {
                let child = stack.pop().unwrap_or(i);
                start[i] = opens.pop().unwrap_or(i);
                paints[i] = paints[child];
                let id = rec[o + 1];
                guarded[i] = if id == 2.0 || id == 3.0 { 1 } else { guarded[child] };
            } else {
                let b = stack.pop().unwrap_or(0);
                let a = stack.pop().unwrap_or(0);
                left[i] = a as i32;
                right[i] = b as i32;
                start[i] = start[a];
                paints[i] = paints[a] | paints[b];
                guarded[i] = guarded[a] | guarded[b];
            }
            stack.push(i);
            root = Some(i);
        }
        let mut offsets = Vec::new();
        let mut o = 0usize;
        while o + GRID_HEADER <= grids.len() {
            offsets.push(o);
            o += GRID_HEADER + (grids[o] as usize) * (grids[o + 1] as usize) * (grids[o + 2] as usize);
        }
        let n = depth.max(1);
        Field {
            rec,
            grids,
            offsets,
            left,
            right,
            start,
            paints,
            guarded,
            root,
            vals: vec![0.0; count],
            full: (0..count as i32).collect(),
            dist: vec![0.0; n],
            col: vec![0.0; n * 3],
            has: vec![0; n],
            pts: vec![0.0; point_depth.max(1) * POINT_SLOT],
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn run(&mut self, list: &[i32], x: f64, y: f64, z: f64, colors: bool, record: bool, rgb: Option<&mut [f64; 3]>) -> f64 {
        let r = self.rec;
        let mut sp = 0usize;
        let mut pp = 0usize;
        let (mut px, mut py, mut pz) = (x, y, z);
        for &li in list {
            let i = li as usize;
            let o = i * RECORD;
            let f = |k: usize| r[o + k] as f64;
            let opc = r[o];
            if opc == OPC_SHAPE || opc == OPC_GRID {
                let lx = f(2) * px + f(3) * py + f(4) * pz + f(5);
                let ly = f(6) * px + f(7) * py + f(8) * pz + f(9);
                let lz = f(10) * px + f(11) * py + f(12) * pz + f(13);
                let d = if opc == OPC_SHAPE {
                    sd_shape(f(1), lx, ly, lz, f(15), f(16), f(17), f(18))
                } else {
                    let slot = r[o + 1] as usize;
                    if slot < self.offsets.len() { sample_grid(self.grids, self.offsets[slot], lx, ly, lz) } else { f64::INFINITY }
                };
                self.dist[sp] = d * f(14);
                if colors {
                    self.has[sp] = if r[o + 22] != 0.0 { 1 } else { 0 };
                    self.col[sp * 3] = f(19);
                    self.col[sp * 3 + 1] = f(20);
                    self.col[sp * 3 + 2] = f(21);
                }
                if record {
                    self.vals[i] = self.dist[sp];
                }
                sp += 1;
                continue;
            }
            if opc == OPC_PUSH {
                let mut qx = f(2) * px + f(3) * py + f(4) * pz + f(5);
                let mut qy = f(6) * px + f(7) * py + f(8) * pz + f(9);
                let mut qz = f(10) * px + f(11) * py + f(12) * pz + f(13);
                let slot = pp * POINT_SLOT;
                self.pts[slot] = px;
                self.pts[slot + 1] = py;
                self.pts[slot + 2] = pz;
                self.pts[slot + 3] = if r[o + 21] != 0.0 { box_distance(qx, qy, qz, f(15), f(16), f(17), f(18), f(19), f(20)) } else { -1.0 };
                pp += 1;
                match r[o + 1] as i32 {
                    0 => {
                        let k = f(15);
                        let axis = f(14);
                        let side = f(16);
                        if axis == 0.0 {
                            qx = side * (qx * qx + k * k).sqrt();
                        } else if axis == 1.0 {
                            qy = side * (qy * qy + k * k).sqrt();
                        } else {
                            qz = side * (qz * qz + k * k).sqrt();
                        }
                    }
                    1 => {
                        qx = repeat_axis(qx, f(14), f(17));
                        qy = repeat_axis(qy, f(15), f(18));
                        qz = repeat_axis(qz, f(16), f(19));
                    }
                    2 => {
                        let a = f(14) * qy;
                        let (c, s) = (a.cos(), a.sin());
                        let tx = c * qx - s * qz;
                        qz = s * qx + c * qz;
                        qx = tx;
                    }
                    3 => {
                        let a = f(14) * qx;
                        let (c, s) = (a.cos(), a.sin());
                        let tx = c * qx - s * qy;
                        qy = s * qx + c * qy;
                        qx = tx;
                    }
                    _ => {}
                }
                px = qx;
                py = qy;
                pz = qz;
                continue;
            }
            if opc == OPC_POP {
                let mut d = self.dist[sp - 1];
                let id = r[o + 1] as i32;
                if id == 4 {
                    d = d.abs() - f(3);
                } else if id == 5 {
                    let (fr, octaves, seed) = (f(4), f(5), f(6));
                    let noise = value_noise3(px * fr + seed * 7.13, py * fr + seed * 3.71, pz * fr + seed * 5.19, octaves);
                    d = d + f(3) * (noise * (2.0 / noise_max(octaves)) - 1.0);
                }
                pp -= 1;
                let slot = pp * POINT_SLOT;
                let guard = self.pts[slot + 3];
                self.dist[sp - 1] = if guard > 0.0 { guard * f(9) } else { d * f(2) };
                if record {
                    self.vals[i] = self.dist[sp - 1];
                }
                px = self.pts[slot];
                py = self.pts[slot + 1];
                pz = self.pts[slot + 2];
                continue;
            }
            let op = f(1);
            let k = f(2);
            let (ia, ib) = (sp - 2, sp - 1);
            let (a, b) = (self.dist[ia], self.dist[ib]);
            let x0 = if op == 0.0 { a } else { -a };
            let y0 = if op == 2.0 { -b } else { b };
            let h;
            let d;
            if k > 0.0 {
                h = jmax(0.0, jmin(1.0, 0.5 + (0.5 * (y0 - x0)) / k));
                d = x0 * h + y0 * (1.0 - h) - k * h * (1.0 - h);
            } else {
                h = if x0 < y0 { 1.0 } else { 0.0 };
                d = if h != 0.0 { x0 } else { y0 };
            }
            self.dist[ia] = if op == 0.0 { d } else { -d };
            if colors {
                let (ha, hb) = (self.has[ia], self.has[ib]);
                if ha != 0 && hb != 0 {
                    for c in 0..3 {
                        self.col[ia * 3 + c] = self.col[ia * 3 + c] * h + self.col[ib * 3 + c] * (1.0 - h);
                    }
                } else if hb != 0 {
                    for c in 0..3 {
                        self.col[ia * 3 + c] = self.col[ib * 3 + c];
                    }
                    self.has[ia] = 1;
                }
            }
            if record {
                self.vals[i] = self.dist[ia];
            }
            sp -= 1;
        }
        if let Some(out) = rgb {
            if sp > 0 && self.has[0] != 0 {
                *out = [self.col[0], self.col[1], self.col[2]];
            } else {
                *out = [1.0, 1.0, 1.0];
            }
        }
        if sp > 0 { self.dist[0] } else { f64::INFINITY }
    }

    fn specialise(&self, parent: Option<&[u8]>, reach: f64, colors: bool, out: &mut Vec<i32>, dec: &mut [u8]) {
        out.clear();
        if let Some(root) = self.root {
            self.visit(root, parent, reach, colors, out, dec);
        }
    }

    fn visit(&self, i: usize, parent: Option<&[u8]>, reach: f64, colors: bool, out: &mut Vec<i32>, dec: &mut [u8]) {
        if self.rec[i * RECORD] != OPC_COMBINE {
            for k in self.start[i]..=i {
                out.push(k as i32);
            }
            return;
        }
        let a = self.left[i] as usize;
        let b = self.right[i] as usize;
        let mut d = match parent {
            Some(p) => p[i],
            None => KEEP,
        };
        if d == KEEP && self.guarded[a] == 0 && self.guarded[b] == 0 {
            let o = i * RECORD;
            let op = self.rec[o + 1] as f64;
            let k = self.rec[o + 2] as f64;
            let (va, vb) = (self.vals[a], self.vals[b]);
            let diff = (if op == 2.0 { -vb } else { vb }) - (if op == 0.0 { va } else { -va });
            if diff + 2.0 * reach < -k {
                if op != 1.0 && !(colors && self.paints[a] != 0 && self.paints[b] == 0) {
                    d = USE_B;
                }
            } else if diff - 2.0 * reach > k && !(colors && self.paints[b] != 0 && self.paints[a] == 0) {
                d = USE_A;
            }
        }
        dec[i] = d;
        if d == USE_B {
            self.visit(b, parent, reach, colors, out, dec);
        } else if d == USE_A {
            self.visit(a, parent, reach, colors, out, dec);
        } else {
            self.visit(a, parent, reach, colors, out, dec);
            self.visit(b, parent, reach, colors, out, dec);
            out.push(i as i32);
        }
    }
}

/// Tetrahedral gradient, ×4e (sdfTreeMesh.ts gradientAt).
fn gradient(f: &mut Field, list: &[i32], px: f64, py: f64, pz: f64, e: f64) -> [f64; 3] {
    let k0 = f.run(list, px + e, py - e, pz - e, false, false, None);
    let k1 = f.run(list, px - e, py - e, pz + e, false, false, None);
    let k2 = f.run(list, px - e, py + e, pz - e, false, false, None);
    let k3 = f.run(list, px + e, py + e, pz + e, false, false, None);
    [k0 - k1 - k2 + k3, -k0 - k1 + k2 + k3, -k0 + k1 - k2 + k3]
}

#[derive(Default)]
pub struct SdfTree {
    records: Vec<f32>,
    grids: Vec<f32>,
    vertex_of: Vec<Vec<i32>>,
    edge_bits: Vec<Vec<u8>>,
    pub position: Vec<f32>,
    pub normal: Vec<f32>,
    pub color: Vec<f32>,
    pub index: Vec<u32>,
}

impl SdfTree {
    pub fn records_ptr(&mut self, count: usize) -> *mut f32 {
        self.records.resize(count * RECORD, 0.0);
        self.records.as_mut_ptr()
    }

    /// Room for the packed grids (packSdfGrids on the JS side), `len` floats.
    pub fn grids_ptr(&mut self, len: usize) -> *mut f32 {
        self.grids.resize(len, 0.0);
        self.grids.as_mut_ptr()
    }

    /// Returns the vertex count; the index count is `self.index.len()`.
    #[allow(clippy::too_many_arguments)]
    pub fn run(&mut self, g: &Grid, count: usize, depth: usize, point_depth: usize, max_vertices: usize, max_indices: usize, colors: bool) -> usize {
        let count = count.min(self.records.len() / RECORD);
        self.position.clear();
        self.normal.clear();
        self.color.clear();
        self.index.clear();
        let records = std::mem::take(&mut self.records);
        let grids = std::mem::take(&mut self.grids);
        let mut f = Field::new(&records, count, depth, point_depth, &grids);
        let h = g.cell;
        let nbx = (g.n[0] + BRICK - 1) / BRICK;
        let nby = (g.n[1] + BRICK - 1) / BRICK;
        let nbz = (g.n[2] + BRICK - 1) / BRICK;
        let brick_count = nbx * nby * nbz;
        let nsx = (nbx + SUPER - 1) / SUPER;
        let nsy = (nby + SUPER - 1) / SUPER;
        let nsz = (nbz + SUPER - 1) / SUPER;
        let brick_reach = 3f64.sqrt() * 0.5 * BRICK as f64 * h;
        let super_reach = brick_reach * SUPER as f64;
        let brick_span = brick_reach + h;
        let super_span = super_reach + h;
        let mut super_list: Vec<i32> = Vec::with_capacity(count);
        let mut super_dec = vec![0u8; count];
        let mut list: Vec<i32> = Vec::with_capacity(count);
        let mut dec = vec![0u8; count];
        let e = h * 0.25;
        let [ox0, oy0, oz0] = g.origin;

        let mut samples = vec![0f64; S1 * S1 * S1];
        let mut slot = vec![-1i32; brick_count];
        let mut corner = [0f64; 8];
        let mut surface_bricks = 0usize;
        let mut vertices = 0usize;

        for sz in 0..nsz {
            for sy in 0..nsy {
                for sx in 0..nsx {
                    let half = (SUPER * BRICK) as f64 * 0.5;
                    let full = std::mem::take(&mut f.full);
                    let d_super = f.run(
                        &full,
                        ox0 + ((sx * SUPER * BRICK) as f64 + half) * h,
                        oy0 + ((sy * SUPER * BRICK) as f64 + half) * h,
                        oz0 + ((sz * SUPER * BRICK) as f64 + half) * h,
                        false,
                        true,
                        None,
                    );
                    f.full = full;
                    if d_super.abs() > super_reach {
                        continue;
                    }
                    f.specialise(None, super_span, colors, &mut super_list, &mut super_dec);
                    for bz in sz * SUPER..nbz.min((sz + 1) * SUPER) {
                        for by in sy * SUPER..nby.min((sy + 1) * SUPER) {
                            for bx in sx * SUPER..nbx.min((sx + 1) * SUPER) {
                                let (gx0, gy0, gz0) = (bx * BRICK, by * BRICK, bz * BRICK);
                                let hb = BRICK as f64 * 0.5;
                                let d_brick = f.run(&super_list, ox0 + (gx0 as f64 + hb) * h, oy0 + (gy0 as f64 + hb) * h, oz0 + (gz0 as f64 + hb) * h, false, true, None);
                                if d_brick.abs() > brick_reach {
                                    continue;
                                }
                                f.specialise(Some(&super_dec), brick_span, colors, &mut list, &mut dec);
                                let mut inside = 0usize;
                                for lz in 0..S1 {
                                    let pz = oz0 + ((gz0 + lz) as f64) * h;
                                    for ly in 0..S1 {
                                        let py = oy0 + ((gy0 + ly) as f64) * h;
                                        for lx in 0..S1 {
                                            let v = -f.run(&list, ox0 + ((gx0 + lx) as f64) * h, py, pz, false, false, None);
                                            samples[lx + S1 * (ly + S1 * lz)] = v;
                                            if v > 0.0 {
                                                inside += 1;
                                            }
                                        }
                                    }
                                }
                                if inside == 0 || inside == S1 * S1 * S1 {
                                    continue;
                                }
                                let b = bx + nbx * (by + nby * bz);
                                let sb = surface_bricks;
                                surface_bricks += 1;
                                slot[b] = sb as i32;
                                if self.vertex_of.len() <= sb {
                                    self.vertex_of.push(vec![-1; CELLS]);
                                    self.edge_bits.push(vec![0; CELLS]);
                                }
                                self.vertex_of[sb].fill(-1);
                                self.edge_bits[sb].fill(0);

                                'z: for lz in 0..BRICK {
                                    let cz = gz0 + lz;
                                    if cz >= g.n[2] {
                                        break 'z;
                                    }
                                    'y: for ly in 0..BRICK {
                                        let cy = gy0 + ly;
                                        if cy >= g.n[1] {
                                            break 'y;
                                        }
                                        for lx in 0..BRICK {
                                            let cx = gx0 + lx;
                                            if cx >= g.n[0] {
                                                break;
                                            }
                                            let mut mask = 0u32;
                                            for c in 0..8 {
                                                let v = samples[lx + (c & 1) + S1 * (ly + ((c >> 1) & 1) + S1 * (lz + (c >> 2)))];
                                                corner[c] = v;
                                                if v > 0.0 {
                                                    mask |= 1 << c;
                                                }
                                            }
                                            let cell_index = lx + BRICK * (ly + BRICK * lz);
                                            self.edge_bits[sb][cell_index] = ((mask & 1)
                                                | (((mask ^ (mask >> 1)) & 1) << 1)
                                                | (((mask ^ (mask >> 2)) & 1) << 2)
                                                | (((mask ^ (mask >> 4)) & 1) << 3)) as u8;
                                            if mask == 0 || mask == 255 || vertices >= max_vertices {
                                                continue;
                                            }
                                            let (mut ox, mut oy, mut oz) = (0f64, 0f64, 0f64);
                                            let mut crossings = 0u32;
                                            for &(ca, cb, axis) in EDGES.iter() {
                                                let va = corner[ca];
                                                let vb = corner[cb];
                                                if (va > 0.0) == (vb > 0.0) {
                                                    continue;
                                                }
                                                let mu = va / (va - vb);
                                                let (ax, ay, az) = ((ca & 1) as f64, ((ca >> 1) & 1) as f64, (ca >> 2) as f64);
                                                ox += if axis == 0 { mu } else { ax };
                                                oy += if axis == 1 { mu } else { ay };
                                                oz += if axis == 2 { mu } else { az };
                                                crossings += 1;
                                            }
                                            let n = crossings as f64;
                                            let x0 = ox0 + cx as f64 * h;
                                            let y0 = oy0 + cy as f64 * h;
                                            let z0 = oz0 + cz as f64 * h;
                                            let mut vx = x0 + (ox / n) * h;
                                            let mut vy = y0 + (oy / n) * h;
                                            let mut vz = z0 + (oz / n) * h;

                                            let d = f.run(&list, vx, vy, vz, false, false, None);
                                            let gr = gradient(&mut f, &list, vx, vy, vz, e);
                                            let l2 = gr[0] * gr[0] + gr[1] * gr[1] + gr[2] * gr[2];
                                            if l2 > 1e-24 {
                                                let step = (d * 4.0 * e) / l2;
                                                vx = jmin(x0 + h, jmax(x0, vx - step * gr[0]));
                                                vy = jmin(y0 + h, jmax(y0, vy - step * gr[1]));
                                                vz = jmin(z0 + h, jmax(z0, vz - step * gr[2]));
                                            }
                                            let gr = gradient(&mut f, &list, vx, vy, vz, e);
                                            let mut nl = (gr[0] * gr[0] + gr[1] * gr[1] + gr[2] * gr[2]).sqrt();
                                            let (mut nx, mut ny, mut nz) = (0.0, 1.0, 0.0);
                                            if nl > 1e-12 {
                                                nl = 1.0 / nl;
                                                nx = gr[0] * nl;
                                                ny = gr[1] * nl;
                                                nz = gr[2] * nl;
                                            }
                                            self.position.extend_from_slice(&[vx as f32, vy as f32, vz as f32]);
                                            self.normal.extend_from_slice(&[nx as f32, ny as f32, nz as f32]);
                                            if colors {
                                                let mut rgb = [0f64; 3];
                                                f.run(&list, vx, vy, vz, true, false, Some(&mut rgb));
                                                self.color.extend_from_slice(&[rgb[0] as f32, rgb[1] as f32, rgb[2] as f32]);
                                            }
                                            self.vertex_of[sb][cell_index] = vertices as i32;
                                            vertices += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        drop(f);
        self.records = records;
        self.grids = grids;

        let vertex_of = &self.vertex_of;
        let vertex_at = |cx: isize, cy: isize, cz: isize| -> i32 {
            if cx < 0 || cy < 0 || cz < 0 {
                return -1;
            }
            let (cx, cy, cz) = (cx as usize, cy as usize, cz as usize);
            let sb = slot[(cx >> 3) + nbx * ((cy >> 3) + nby * (cz >> 3))];
            if sb < 0 {
                return -1;
            }
            vertex_of[sb as usize][(cx & 7) + BRICK * ((cy & 7) + BRICK * (cz & 7))]
        };
        let index = &mut self.index;
        let mut quad = |v0: i32, v1: i32, v2: i32, v3: i32| {
            if v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0 || index.len() + 6 > max_indices {
                return;
            }
            index.extend_from_slice(&[v0 as u32, v1 as u32, v2 as u32, v0 as u32, v2 as u32, v3 as u32]);
        };
        for b in 0..brick_count {
            let sb = slot[b];
            if sb < 0 {
                continue;
            }
            let bx = b % nbx;
            let by = (b / nbx) % nby;
            let bz = b / (nbx * nby);
            let bits_of = &self.edge_bits[sb as usize];
            for lz in 0..BRICK {
                for ly in 0..BRICK {
                    for lx in 0..BRICK {
                        let bits = bits_of[lx + BRICK * (ly + BRICK * lz)];
                        if bits < 2 {
                            continue;
                        }
                        let cx = (bx * BRICK + lx) as isize;
                        let cy = (by * BRICK + ly) as isize;
                        let cz = (bz * BRICK + lz) as isize;
                        let inside = bits & 1 == 1;
                        if bits & 2 != 0 {
                            let (a, c, d, q) = (vertex_at(cx, cy - 1, cz - 1), vertex_at(cx, cy, cz - 1), vertex_at(cx, cy, cz), vertex_at(cx, cy - 1, cz));
                            if inside { quad(a, c, d, q) } else { quad(a, q, d, c) }
                        }
                        if bits & 4 != 0 {
                            let (a, c, d, q) = (vertex_at(cx - 1, cy, cz - 1), vertex_at(cx - 1, cy, cz), vertex_at(cx, cy, cz), vertex_at(cx, cy, cz - 1));
                            if inside { quad(a, c, d, q) } else { quad(a, q, d, c) }
                        }
                        if bits & 8 != 0 {
                            let (a, c, d, q) = (vertex_at(cx - 1, cy - 1, cz), vertex_at(cx, cy - 1, cz), vertex_at(cx, cy, cz), vertex_at(cx - 1, cy, cz));
                            if inside { quad(a, c, d, q) } else { quad(a, q, d, c) }
                        }
                    }
                }
            }
        }
        vertices
    }
}
