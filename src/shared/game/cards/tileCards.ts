import { num, str, type CardSchema } from "./cards";

export const TILE_ROLES = ["floor", "mark", "gap", "wall", "block", "player"] as const;
export type TileRole = (typeof TILE_ROLES)[number];
const ROLE_LABELS = ["Floor", "Marked Floor", "Gap (nothing there)", "Wall (stays put)", "Block (can be pushed)", "Player (starts here)"];
/** What a square does to whoever comes onto it, player or block. */
export const TILE_MOTIONS = ["", "slide", "send"] as const;
export type TileMotion = (typeof TILE_MOTIONS)[number];
const ROLE_COLORS: Record<TileRole, string> = { floor: "#d6c7a1", mark: "#7dd3fc", gap: "#64748b", wall: "#a8a29e", block: "#f59e0b", player: "#f472b6" };

/** "symbol | name | role | height | color | object | stands on | does | sends to": what each character of a Tile Board's drawing is. */
export const TILE_CARDS: CardSchema = {
  id: "tiles", noun: "tile", comment: "//", kindOf: () => "tile",
  kinds: [{
    id: "tile", label: "Tile", hint: "One more thing to paint on the board.", color: "#fbbf24",
    fields: [
      { id: "symbol", label: "Letter in the Drawing", kind: "text" },
      { id: "name", label: "Name (used in the rules)", kind: "text" },
      { id: "role", label: "Is a", kind: "select", options: TILE_ROLES, optionLabels: ROLE_LABELS },
      { id: "height", label: "Height (squares)", kind: "number", step: 0.5 },
      { id: "color", label: "Color", kind: "color" },
      { id: "object", label: "Looks Like Object (0: a simple shape)", kind: "number", step: 1 },
      { id: "on", label: "Stands on (letter; empty: the first floor)", kind: "text" },
      { id: "motion", label: "Whoever Comes onto It", kind: "select", options: TILE_MOTIONS, optionLabels: ["Stops There", "Slides On", "Is Sent Elsewhere"] },
      { id: "to", label: "Sent to (a tile's name; empty: the next one like it)", kind: "text" },
    ],
    sample: () => "x | crate | block | 1 | #c98a4b",
    read: (line) => {
      const [symbol, name, role, height, color, object, on, motion, to] = line.split("|").map((c) => c.trim());
      if (!symbol || [...symbol].length !== 1 || !name || !TILE_ROLES.includes(role as TileRole) || !TILE_MOTIONS.includes((motion ?? "") as TileMotion)) return null;
      return { symbol, name, role, height: num(height, 0), color: color || ROLE_COLORS[role as TileRole], object: num(object, 0), on: on ?? "", motion: motion ?? "", to: to ?? "" };
    },
    write: (v) => {
      const cells = [([...str(v.symbol).trim()].pop() ?? "x"), str(v.name) || "tile", str(v.role), str(v.height), str(v.color), num(v.object) ? str(v.object) : "", str(v.on), str(v.motion), str(v.to)].map((c) => c.replace(/\|/g, "").trim());
      while (cells[cells.length - 1] === "") cells.pop();
      return cells.join(" | ");
    },
    title: (v) => `${v.symbol}  ${v.name}`,
  }],
};
