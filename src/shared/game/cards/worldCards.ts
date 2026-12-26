import { num, pathHandles, round, spotHandle, str, type CardField, type CardKind, type CardSchema, type CardValues } from "./cards";

const N = (id: string, label: string, step = 1): CardField => ({ id, label, kind: "number", step });

/* Landscape ------------------------------------------------------------------ */

interface FeatureSpec {
  id: string;
  label: string;
  hint: string;
  group: string;
  color: string;
  /** In the order the line has them, with the value they take when the line stops short. */
  args: [CardField, number | string][];
  path?: "path" | "area";
  sample: (x: number, z: number) => string;
  title?: (v: CardValues) => string;
}

/** Features drawn with noise: the same numbers can give another mountain. */
const SHAPED = new Set(["island", "noise", "mountain", "ridge", "terrace", "crater", "rough", "paint", "paintline", "paintheight"]);
const SHAPE: CardField = { id: "shape", label: "Variation (empty: its own)", kind: "text" };

const BIOME: CardField = { id: "biome", label: "Ground", kind: "text", from: "biomes" };
const X: [CardField, number] = [N("x", "X"), 0];
const Z: [CardField, number] = [N("z", "Z"), 0];

function feature(s: FeatureSpec): CardKind {
  return {
    id: s.id, label: s.label, hint: s.hint, group: s.group, color: s.color,
    fields: [...s.args.map(([f]) => f), ...(SHAPED.has(s.id) ? [SHAPE] : []), ...(s.path ? [{ id: "points", label: s.path === "area" ? "Outline" : "Points", kind: "path" as const }] : [])],
    sample: s.sample,
    read: (line) => {
      const bar = line.indexOf("|");
      const words = (bar >= 0 ? line.slice(0, bar) : line).trim().split(/\s+/).slice(1);
      const v: CardValues = {};
      const own = words.findIndex((w) => w.startsWith("shape="));
      if (own >= 0) v.shape = words.splice(own, 1)[0].slice(6);
      s.args.forEach(([f, fallback], i) => (v[f.id] = f.kind === "number" ? num(words[i], fallback as number) : (words[i] ?? fallback)));
      if (s.path) v.points = bar >= 0 ? line.slice(bar + 1).trim() : "";
      return v;
    },
    write: (v) => `${s.id} ${s.args.map(([f]) => str(v[f.id]) || "0").join(" ")}${str(v.shape).trim() ? ` shape=${str(v.shape).trim()}` : ""}${s.path ? ` | ${v.points}` : ""}`,
    title: (v) => [s.title ? s.title(v) : "", v.x !== undefined && s.args.some(([f]) => f.id === "x") ? `at ${str(v.x)}, ${str(v.z)}` : ""].filter(Boolean).join(" ") || s.label,
    handles: s.path ? pathHandles("points") : s.args.some(([f]) => f.id === "x") ? spotHandle : undefined,
  };
}

const around = (x: number, z: number, d = 12) => `${round(x - d)} ${round(z)}, ${round(x)} ${round(z + d * 0.4)}, ${round(x + d)} ${round(z)}`;
const square = (x: number, z: number, d = 20) => `${round(x - d)} ${round(z - d)}, ${round(x + d)} ${round(z - d)}, ${round(x + d)} ${round(z + d)}, ${round(x - d)} ${round(z + d)}`;
const LAND = "#84cc16";
const WATERY = "#38bdf8";
const PAINT = "#f59e0b";

const FEATURES: FeatureSpec[] = [
  { id: "base", label: "Sea bed", hint: "The height everything starts from. Below 0 is under water.", group: "Relief", color: LAND, args: [[N("h", "Height"), 0]], sample: () => "base -8" },
  { id: "island", label: "Island", hint: "A broad piece of land with a ragged coast.", group: "Relief", color: LAND, args: [X, Z, [N("rx", "Width", 5), 100], [N("rz", "Depth", 5), 100], [N("h", "Height", 0.5), 5], [N("edge", "Shore Softness", 0.05), 0.2], [N("wobble", "Ragged Coast", 0.02), 0.15]], sample: (x, z) => `island ${x} ${z} 90 80 4 0.2 0.15` },
  { id: "mountain", label: "Mountain", hint: "One summit, with ridges and gullies.", group: "Relief", color: LAND, args: [X, Z, [N("r", "Radius", 2), 50], [N("h", "Height", 2), 40], [N("rough", "Ruggedness", 0.05), 0.4]], sample: (x, z) => `mountain ${x} ${z} 45 35 0.6` },
  { id: "ridge", label: "Mountain range", hint: "A crest following a line.", group: "Relief", color: LAND, args: [[N("w", "Width", 2), 30], [N("h", "Height", 2), 30], [N("rough", "Ruggedness", 0.05), 0.4]], path: "path", sample: (x, z) => `ridge 24 25 0.6 | ${around(x, z, 40)}` },
  { id: "terrace", label: "Cliff plateau", hint: "Flat high ground with a cliff all round.", group: "Relief", color: LAND, args: [[N("h", "Height"), 20], [N("fall", "Cliff Width", 0.5), 4], [N("wobble", "Broken Edge", 0.5), 6]], path: "area", sample: (x, z) => `terrace 18 4 5 | ${square(x, z, 30)}` },
  { id: "crater", label: "Crater", hint: "A round hollow with a floor of its own height.", group: "Relief", color: LAND, args: [X, Z, [N("r", "Radius"), 20], [N("floor", "Floor Height"), 50], [N("rim", "Rim Width"), 12]], sample: (x, z) => `crater ${x} ${z} 14 10 8` },
  { id: "noise", label: "Rolling ground", hint: "Small hills and hollows everywhere there is land.", group: "Relief", color: LAND, args: [[N("amp", "Height", 0.2), 1], [N("freq", "Fineness", 0.005), 0.02], [N("oct", "Detail"), 4]], sample: () => "noise 2 0.03 4" },
  { id: "rough", label: "Broken ground", hint: "Lava field, rubble, moraine.", group: "Relief", color: LAND, args: [X, Z, [N("r", "Radius", 2), 40], [N("amp", "Height", 0.2), 2], [N("freq", "Fineness", 0.01), 0.12]], sample: (x, z) => `rough ${x} ${z} 30 3 0.1` },
  { id: "flat", label: "Clearing", hint: "Levels the ground: for a village, a camp.", group: "Ways", color: WATERY, args: [X, Z, [N("r", "Radius"), 10], [{ ...N("h", "Height (empty: as it is)", 0.5), kind: "text" }, "NaN"], [N("fall", "Softness"), 6]], sample: (x, z) => `flat ${x} ${z} 10 NaN 8` },
  { id: "trail", label: "Path", hint: "Ground levelled along a line, so it can be walked.", group: "Ways", color: WATERY, args: [[N("w", "Width", 0.2), 3], [N("soft", "Softness", 0.5), 6], [N("strength", "Strength", 0.1), 1]], path: "path", sample: (x, z) => `trail 2.5 5 1 | ${around(x, z, 20)}` },
  { id: "carve", label: "River bed", hint: "A trench along a line, to lay a river in.", group: "Ways", color: WATERY, args: [[N("w", "Width", 0.5), 4], [N("depth", "Depth", 0.2), 2], [N("soft", "Softness", 0.5), 4]], path: "path", sample: (x, z) => `carve 4 2 5 | ${around(x, z, 25)}` },
  { id: "bowl", label: "Hollow", hint: "A dip in the ground: a pond, a pool.", group: "Ways", color: WATERY, args: [X, Z, [N("r", "Radius", 0.5), 6], [N("depth", "Depth", 0.1), 1]], sample: (x, z) => `bowl ${x} ${z} 8 1.5` },
  { id: "paint", label: "Paint a spot", hint: "Changes what the ground is made of.", group: "Paint", color: PAINT, args: [[BIOME, "grass"], X, Z, [N("r", "Radius", 2), 20], [N("soft", "Softness"), 10], [N("strength", "Strength", 0.1), 1]], sample: (x, z) => `paint meadow ${x} ${z} 20 10 1`, title: (v) => `Paint ${v.biome}` },
  { id: "paintline", label: "Paint a line", hint: "A worn track, a stripe of sand.", group: "Paint", color: PAINT, args: [[BIOME, "path"], [N("w", "Width", 0.2), 2], [N("soft", "Softness", 0.2), 2], [N("strength", "Strength", 0.1), 1]], path: "path", sample: (x, z) => `paintline path 1 1.2 0.8 | ${around(x, z, 20)}`, title: (v) => `Paint ${v.biome} along a line` },
  { id: "paintheight", label: "Paint by height", hint: "Sand at the water's edge, snow on the tops.", group: "Paint", color: PAINT, args: [[BIOME, "sand"], [N("lo", "From (Y)"), -100], [N("hi", "To (Y)", 0.5), 2], [N("soft", "Softness", 0.2), 1]], sample: () => "paintheight sand -20 1.5 1", title: (v) => `${v.biome} from ${v.lo} to ${v.hi}` },
  { id: "biome", label: "New ground", hint: "A ground of your own: two colours, and what grows on it.", group: "Paint", color: PAINT, args: [[{ id: "name", label: "Name", kind: "text" }, "mine"], [{ id: "a", label: "Colour 1", kind: "color" }, "#6a7a3a"], [{ id: "b", label: "Colour 2", kind: "color" }, "#4a5a2a"], [N("grass", "Grass (0–1)", 0.05), 0], [N("flowers", "Flowers (0–1)", 0.05), 0], [N("wet", "Wet (0–1)", 0.05), 0], [N("cling", "Covers Cliffs (0–1)", 0.1), 0]], sample: () => "biome mine #6a7a3a #4a5a2a 0.5 0 0 0", title: (v) => `Ground: ${v.name}` },
];

export const LANDSCAPE_CARDS: CardSchema = {
  id: "landscape", noun: "feature", comment: "#", kinds: FEATURES.map(feature),
  kindOf: (line) => line.split(/\s+/)[0].toLowerCase(),
};

export const BUILTIN_BIOMES = ["grass", "meadow", "moss", "sand", "lava", "rock", "sulfur", "rhyolite", "snow", "ice", "ash", "path"];

/* Zones ---------------------------------------------------------------------- */

const zone = (mode: "use" | "enter"): CardKind => ({
  id: mode, label: mode === "use" ? "Press a key here" : "Walk in here", color: mode === "use" ? "#fbbf24" : "#a78bfa",
  hint: mode === "use" ? "Shows a prompt and waits for the key." : "Tells the story as soon as the player comes in.",
  fields: [
    { id: "name", label: "Name", kind: "text", from: "events" }, N("x", "X", 0.5), N("z", "Z", 0.5), N("r", "Radius", 0.5),
    ...(mode === "use" ? [{ id: "prompt", label: "Prompt", kind: "text" as const, placeholder: "Open the door" }] : []),
    { id: "when", label: "Only if", kind: "expr", from: "vars", placeholder: "always" }, { id: "top", label: "Height above Ground (empty: any)", kind: "text" },
  ],
  sample: (x, z) => (mode === "use" ? `door | ${x} ${z} 2 | use | Open` : `clearing | ${x} ${z} 5 | enter`),
  read: (line) => {
    const [name, where, , prompt, ...when] = line.split("|").map((c) => c.trim());
    const [x, z, r, top] = (where ?? "").split(/\s+/);
    if (!name || !Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) return null;
    return { name, x: num(x), z: num(z), r: num(r, 2), top: top ?? "", prompt: prompt ?? "", when: when.join("|") };
  },
  write: (v) => {
    const cells = [v.name, [v.x, v.z, v.r].map(str).join(" ") + (v.top !== "" && v.top !== undefined ? ` ${str(v.top)}` : ""), mode, v.prompt ?? "", v.when ?? ""];
    while (cells.length > 3 && cells[cells.length - 1] === "") cells.pop();
    return cells.join(" | ");
  },
  title: (v) => String(v.name),
  handles: spotHandle,
});

export const ZONE_CARDS: CardSchema = { id: "zones", noun: "zone", comment: "//", kinds: [zone("use"), zone("enter")], kindOf: (line) => (line.split("|")[2]?.trim() === "use" ? "use" : "enter") };

/* Pickups -------------------------------------------------------------------- */

export const PICKUP_CARDS: CardSchema = {
  id: "pickups", noun: "item", comment: "//", kindOf: () => "item",
  kinds: [{
    id: "item", label: "Item", hint: "One more to find.", color: "#fbbf24",
    fields: [{ id: "name", label: "Name", kind: "text", from: "events" }, N("x", "X", 0.5), N("z", "Z", 0.5), { id: "h", label: "Height (empty: the usual)", kind: "text" }, { id: "hidden", label: "Hidden until an Echo", kind: "boolean" }],
    sample: (x, z) => `item ${x} ${z}`,
    read: (line) => {
      const hidden = line.endsWith("?");
      const [name, x, z, h] = line.replace(/\?$/, "").trim().split(/\s+/);
      return Number.isFinite(Number(x)) && Number.isFinite(Number(z)) && x !== undefined && z !== undefined ? { name, x: num(x), z: num(z), h: h ?? "", hidden } : null;
    },
    write: (v) => [str(v.name).replace(/\s+/g, "-"), str(v.x), str(v.z), str(v.h), v.hidden ? "?" : ""].filter((w) => w !== "").join(" "),
    title: (v) => String(v.name),
    handles: spotHandle,
  }],
};

/* Kitbash -------------------------------------------------------------------- */

const SHAPES: [string, string][] = [["box", "Box"], ["cylinder", "Cylinder"], ["hex", "Hexagon"], ["cone", "Cone"], ["pyramid", "Pyramid"], ["sphere", "Sphere"], ["torus", "Ring"], ["roof", "Roof"], ["rock", "Rock"], ["crystal", "Crystal"]];
const EXTRA = ["glow", "seed", "rough", "detail", "taper", "tip", "tube", "round", "tone"] as const;

const shape = ([id, label]: [string, string]): CardKind => ({
  id, label, hint: `Adds a ${label.toLowerCase()}.`, color: "#34d399",
  fields: [
    N("x", "X", 0.1), N("y", "Y", 0.1), N("z", "Z", 0.1), N("sx", "Width", 0.1), N("sy", "Height", 0.1), N("sz", "Depth", 0.1), N("rx", "Tilt (°)", 5), N("ry", "Turn (°)", 5), N("rz", "Lean (°)", 5),
    { id: "color", label: "Colour", kind: "color" }, N("glow", "Glow", 0.2), N("tone", "Uneven Colour", 0.02),
    ...(id === "rock" ? [N("seed", "Shape", 1), N("rough", "Roughness", 0.05), { id: "moss", label: "Moss (colour)", kind: "text" as const, placeholder: "#6d7f35" }] : []),
    ...(id === "box" ? [N("round", "Rounded Edges", 0.02)] : []),
    ...(id === "cylinder" || id === "hex" ? [N("taper", "Taper", 0.05)] : []), ...(id === "crystal" ? [N("tip", "Point", 0.05)] : []),
  ],
  sample: () => `${id} 0 0.5 0  1 1 1  #b8a48c`,
  read: (line) => {
    const words = line.split(/\s+/).slice(1);
    const p = words.filter((w) => w !== "" && Number.isFinite(Number(w))).map(Number);
    const sx = p[3] ?? 1;
    const v: CardValues = { x: p[0] ?? 0, y: p[1] ?? 0, z: p[2] ?? 0, sx, sy: p[4] ?? sx, sz: p[5] ?? sx, rx: p[6] ?? 0, ry: p[7] ?? 0, rz: p[8] ?? 0, color: words.find((w) => w.startsWith("#")) ?? "#8a8580", glow: 0, seed: 1, rough: 0.28, taper: 1, tip: 0.3, moss: "", detail: "", tube: "", round: 0, tone: id === "rock" ? 0.28 : 0.12 };
    for (const w of words) {
      const [k, val] = w.split("=");
      if (val !== undefined) v[k] = Number.isFinite(Number(val)) ? Number(val) : val;
    }
    return v;
  },
  write: (v) => {
    const turned = num(v.rx) || num(v.ry) || num(v.rz);
    const plain: Record<string, number> = { glow: 0, seed: 1, rough: 0.28, taper: 1, tip: 0.3, round: 0, tone: id === "rock" ? 0.28 : 0.12 };
    const extra = EXTRA.filter((k) => v[k] !== undefined && v[k] !== "" && v[k] !== plain[k]).map((k) => `${k}=${str(v[k])}`);
    if (v.moss) extra.push(`moss=${v.moss}`);
    return [id, [v.x, v.y, v.z].map(str).join(" "), [v.sx, v.sy, v.sz].map(str).join(" "), turned ? [v.rx, v.ry, v.rz].map(str).join(" ") : "", String(v.color), extra.join(" ")].filter(Boolean).join("  ");
  },
  title: () => label,
});

const COLUMNS: CardKind = {
  id: "columns", label: "Basalt columns", hint: "A whole stand of six-sided stone.", color: "#34d399",
  fields: [N("x", "X", 0.5), N("y", "Y", 0.5), N("z", "Z", 0.5), N("r", "Radius", 0.5), N("lo", "Lowest", 0.5), N("hi", "Highest", 0.5), N("size", "Thickness", 0.05), { id: "color", label: "Colour", kind: "color" }, N("seed", "Shape", 1)],
  sample: () => "columns 0 0 0  3 1 5 0.8  #4c4744 seed=1",
  read: (line) => {
    const words = line.split(/\s+/).slice(1);
    const p = words.filter((w) => w !== "" && Number.isFinite(Number(w))).map(Number);
    return { x: p[0] ?? 0, y: p[1] ?? 0, z: p[2] ?? 0, r: p[3] ?? 3, lo: p[4] ?? 1, hi: p[5] ?? 5, size: p[6] ?? 0.8, color: words.find((w) => w.startsWith("#")) ?? "#4c4744", seed: num(words.find((w) => w.startsWith("seed="))?.slice(5), 1) };
  },
  write: (v) => `columns ${[v.x, v.y, v.z].map(str).join(" ")}  ${[v.r, v.lo, v.hi, v.size].map(str).join(" ")}  ${v.color} seed=${str(v.seed)}`,
  title: () => "Basalt columns",
};

const OBJECT: CardKind = {
  id: "object", label: "Object", hint: "Places what is wired into the node.", color: "#38bdf8",
  fields: [N("from", "Which Object", 1), N("x", "X", 0.1), N("y", "Y", 0.1), N("z", "Z", 0.1), N("sx", "Scale X", 0.1), N("sy", "Scale Y", 0.1), N("sz", "Scale Z", 0.1), N("rx", "Tilt (°)", 5), N("ry", "Turn (°)", 5), N("rz", "Lean (°)", 5)],
  sample: () => "object  0 0 0  1 1 1  from=1",
  read: (line) => {
    const words = line.split(/\s+/).slice(1);
    const p = words.filter((w) => w !== "" && Number.isFinite(Number(w))).map(Number);
    const sx = p[3] ?? 1;
    return { from: num(words.find((w) => w.startsWith("from="))?.slice(5), 1), x: p[0] ?? 0, y: p[1] ?? 0, z: p[2] ?? 0, sx, sy: p[4] ?? sx, sz: p[5] ?? sx, rx: p[6] ?? 0, ry: p[7] ?? 0, rz: p[8] ?? 0 };
  },
  write: (v) => ["object", [v.x, v.y, v.z].map(str).join(" "), [v.sx, v.sy, v.sz].map(str).join(" "), num(v.rx) || num(v.ry) || num(v.rz) ? [v.rx, v.ry, v.rz].map(str).join(" ") : "", `from=${str(v.from)}`].filter(Boolean).join("  "),
  title: (v) => `Object ${v.from}`,
};

export const KITBASH_CARDS: CardSchema = { id: "kitbash", noun: "shape", comment: "//", kinds: [OBJECT, ...SHAPES.map(shape), COLUMNS], kindOf: (line) => line.split(/\s+/)[0].toLowerCase() };
