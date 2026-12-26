import { num, str, type CardSchema } from "./cards";

/** When something happens to a square. */
export const TILE_MOMENTS = ["enter", "leave", "covered", "uncovered"] as const;
export type TileMoment = (typeof TILE_MOMENTS)[number];

const name = (v: unknown, fallback: string) => str(v as string).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_") || fallback;
/** What follows a word of the line, up to the next one that counts. */
const after = (line: string, word: string, until: string) => line.match(new RegExp(`\\s${word}\\s+(.*?)${until}$`))?.[1].trim() ?? "";

/**
 * What goes on on a Tile Board besides walking and pushing, one thing per line:
 *
 *   var keys 0                                        a number of the board's own, undone and restarted with it
 *   when enter key set keys = keys + 1 becomes floor   something changes as a square is stepped on, left or covered
 *   show door open if keys > 0                        what a thing's own Timeline plays while something is true
 */
export const TILE_EVENT_CARDS: CardSchema = {
  id: "tile_events", noun: "line", comment: "//", kindOf: (line) => line.split(/\s+/)[0].toLowerCase(),
  kinds: [
    {
      id: "var", label: "Variable", hint: "A number the rules can use: keys, coins, a door that is open.", color: "#7dd3fc",
      fields: [
        { id: "name", label: "Name", kind: "text" },
        { id: "value", label: "At the Start", kind: "number", step: 1 },
      ],
      sample: () => "var keys 0",
      read: (line) => {
        const m = line.match(/^var\s+(\S+)(?:\s+(\S+))?$/i);
        return m ? { name: name(m[1], "keys"), value: num(m[2], 0) } : null;
      },
      write: (v) => `var ${name(v.name, "keys")} ${str(v.value) || 0}`,
      title: (v) => `${v.name} = ${v.value}`,
    },
    {
      id: "when", label: "When a Square…", hint: "Take a key, open a door, press a button, break the ice.", color: "#86efac",
      fields: [
        { id: "moment", label: "When", kind: "select", options: TILE_MOMENTS, optionLabels: ["The Player Enters", "The Player Leaves", "A Block Covers", "A Block Uncovers"] },
        { id: "tile", label: "Tile (its name)", kind: "text" },
        { id: "if", label: "Only If (empty: always)", kind: "expr", placeholder: "keys < 3" },
        { id: "set", label: "Changes (; between two)", kind: "expr", placeholder: "keys = keys + 1" },
        { id: "becomes", label: "The Square Becomes (a tile; empty: stays)", kind: "text", placeholder: "floor" },
      ],
      sample: () => "when enter key set keys = keys + 1 becomes floor",
      read: (line) => {
        const m = line.match(/^when\s+(\S+)\s+(\S+)(\s.*)?$/i);
        if (!m || !TILE_MOMENTS.includes(m[1].toLowerCase() as TileMoment)) return null;
        const rest = m[3] ?? "";
        const becomes = after(rest, "becomes", "");
        const given = { if: after(rest, "if", "(?:\\sset\\s.*|\\sbecomes\\s.*)?"), set: after(rest, "set", "(?:\\sbecomes\\s.*)?"), becomes: becomes && name(becomes, "") };
        return rest.trim() && !given.if && !given.set && !given.becomes ? null : { moment: m[1].toLowerCase(), tile: name(m[2], "tile"), ...given };
      },
      write: (v) => [`when ${v.moment} ${name(v.tile, "tile")}`, str(v.if).trim() && `if ${str(v.if).trim()}`, str(v.set).trim() && `set ${str(v.set).trim()}`, str(v.becomes).trim() && `becomes ${name(v.becomes, "floor")}`].filter(Boolean).join(" "),
      title: (v) => `${v.moment} ${v.tile}`,
    },
    {
      id: "show", label: "Show a Sequence While…", hint: "A door stays open, a lamp stays lit: the sequence of its own Timeline that shows it.", color: "#f9a8d4",
      fields: [
        { id: "tile", label: "Tile (its name)", kind: "text" },
        { id: "sequence", label: "Sequence of Its Timeline", kind: "text", from: "sequences" },
        { id: "if", label: "While (empty: always)", kind: "expr", placeholder: "keys > 0" },
      ],
      sample: () => "show door open if keys > 0",
      read: (line) => {
        const m = line.match(/^show\s+(\S+)\s+(.+?)(?:\s+if\s+(.+))?$/i);
        return m ? { tile: name(m[1], "tile"), sequence: m[2].trim(), if: m[3]?.trim() ?? "" } : null;
      },
      write: (v) => `show ${name(v.tile, "tile")} ${str(v.sequence).trim() || "idle"}${str(v.if).trim() ? ` if ${str(v.if).trim()}` : ""}`,
      title: (v) => `${v.tile}: ${v.sequence}`,
    },
  ],
};
