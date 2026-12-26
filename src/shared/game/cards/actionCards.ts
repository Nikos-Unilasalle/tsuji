import { num, str, type CardSchema } from "./cards";

/** "name | key | gesture | event | seconds": what a character can do besides the usual (Character Behavior). */
export const ACTION_CARDS: CardSchema = {
  id: "actions", noun: "action", comment: "//", kindOf: () => "action",
  kinds: [{
    id: "action", label: "Action", hint: "Something more this character can do.", color: "#86efac",
    fields: [
      { id: "name", label: "Name (a Story says: action name)", kind: "text" },
      { id: "key", label: "Key (empty: only the Story)", kind: "text" },
      { id: "gesture", label: "Looks Like, with nothing wired", kind: "text", from: "gestures" },
      { id: "event", label: "Tells the Story (event)", kind: "text", from: "events" },
      { id: "seconds", label: "Lasts (s, 0: its own length)", kind: "number", step: 0.1 },
    ],
    sample: () => "greet | g | wave",
    read: (line) => {
      const [name, key, gesture, event, seconds] = line.split("|").map((c) => c.trim());
      return name ? { name, key: key ?? "", gesture: gesture || "none", event: event ?? "", seconds: num(seconds, 0) } : null;
    },
    write: (v) => {
      const cells = [str(v.name) || "action", str(v.key), str(v.gesture), str(v.event), num(v.seconds) ? str(v.seconds) : ""].map((c) => c.replace(/\|/g, "").trim());
      while (cells.length > 1 && cells[cells.length - 1] === "") cells.pop();
      return cells.join(" | ");
    },
    title: (v) => `${v.name}${v.key ? ` (${String(v.key).toUpperCase()})` : ""}`,
  }],
};
