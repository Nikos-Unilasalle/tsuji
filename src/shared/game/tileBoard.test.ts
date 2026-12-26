import { describe, expect, it } from "vitest";
import { readCards } from "./cards/cards";
import { TILE_EVENT_CARDS } from "./cards/tileEventCards";
import { buildLevel, firstState, isWon, readHappenings, readLegend, readLevels, ruleProblems, solveBoard, stepBoard, writeLevels, type TileRules } from "./tileBoard";

const PLAIN: TileRules = { stepIf: "", wonIf: "", lightTurns: 0, shadowLength: 1 };
function board(legend: string, levels: string, rules: Partial<TileRules>) {
  const { kinds, errors } = readLegend(legend);
  expect(errors).toEqual([]);
  const { level, problems } = buildLevel(readLevels(levels).drafts[0], kinds);
  expect(problems).toEqual([]);
  return { level: level!, rules: { ...PLAIN, ...rules }, kinds };
}
const arrows = (s: ReturnType<typeof solveBoard>) => (typeof s === "string" ? s : s.steps.map((w) => "URDL"[w]).join(""));

describe("one board, several games", () => {
  it("a maze: walls, a gap, a way out", () => {
    const { level, rules } = board(". | floor | floor\n# | wall | wall | 1\n~ | hole | gap\n@ | me | player\nX | exit | mark", "== Maze\n@.#X\n#..~\n~#..", { wonIf: "on_exit" });
    expect(solveBoard(level, rules)).toBe("none");
    const open = board(". | floor | floor\n# | wall | wall | 1\n@ | me | player\nX | exit | mark", "@.#X\n#...", { wonIf: "on_exit" });
    expect(arrows(solveBoard(open.level, open.rules))).toBe("RDRRU");
  });

  it("crates to bring home, one of them already there", () => {
    const { level, rules, kinds } = board(". | floor | floor\n# | wall | wall | 1\n@ | me | player\no | home | mark\nx | crate | block | 1\n* | crate | block | 1 | | | o", "######\n#@x.o#\n#..*.#\n######", { wonIf: "crate_on_home == crate" });
    expect(isWon(level, rules, firstState(level))).toBe(false);
    expect(arrows(solveBoard(level, rules))).toBe("RR");
    expect(ruleProblems("Won If", rules.wonIf, kinds)).toEqual([]);
    expect(ruleProblems("Won If", "crates > 2", kinds)).toEqual(['Won If: nothing is called "crates"']);
    // A crate against a wall stays there.
    expect(stepBoard(level, rules, { ...firstState(level), at: 9, pieces: level.pieces.map((p) => p.cell) }, 0).result).toBe("blocked");
  });

  it("walking in the shade of a light that turns", () => {
    const shade = board(
      ". | floor | floor\n~ | gap | gap\n3 | column | wall | 3\nb | block | block | 2\nc | block | block | 3\n@ | me | player\n* | well | mark",
      "~c.3.\n..b@~\n*.cb3\n....~\n.....", { stepIf: "shade", wonIf: "on_well", lightTurns: 1 },
    );
    const s = solveBoard(shade.level, shade.rules);
    console.log(s, arrows(s));
    expect(s).toMatchObject({ ways: 1 });
    expect(stepBoard(shade.level, shade.rules, firstState(shade.level), 0).result).toBe("blocked");
  });

  it("a rule that counts, and levels written back as they were read", () => {
    const { level, rules } = board(". | floor | floor\n@ | me | player\nX | exit | mark", "@..X", { wonIf: "on_exit & steps >= 5" });
    expect(arrows(solveBoard(level, rules))).toHaveLength(5);
    const text = "== One\nhint Go.\nshadows east\n@..X\n\n== Two\n@X\n";
    expect(writeLevels(readLevels(text).drafts)).toBe(text);
  });
});

describe("what happens on a square", () => {
  const LEGEND = ". | floor | floor\n~ | hole | gap\n@ | me | player\nX | exit | mark\nk | key | mark\nD | door | mark\ni | ice | floor | | | | | slide\nx | crate | block | 1\n# | wall | wall | 1\n0 | portal | mark | | | | | send\n1 | chute | mark | | | | | send | landing\nL | landing | mark\nb | button | mark\nt | thin | floor";
  const play = (levels: string, happens: string, rules: Partial<TileRules> = {}) => {
    const b = board(LEGEND, levels, rules);
    const read = readHappenings(happens, b.kinds);
    expect(read.errors).toEqual([]);
    const all = { ...b.rules, happens: read.happens };
    const walk = (ways: string) => [...ways].reduce((s, w) => stepBoard(b.level, all, s, "URDL".indexOf(w)).state, firstState(b.level, all));
    return { ...b, rules: all, walk, solve: () => arrows(solveBoard(b.level, all)), step: (s: ReturnType<typeof walk>, w: string) => stepBoard(b.level, all, s, "URDL".indexOf(w)) };
  };
  const KEYS = "var keys 0\nwhen enter key set keys = keys + 1 becomes floor\nwhen enter door if keys > 0 set keys = keys - 1 becomes floor";

  it("a key is taken once, a door takes it back, and the solver goes round by the key", () => {
    const g = play("k@DX", KEYS, { stepIf: "!on_door | keys > 0", wonIf: "on_exit" });
    expect(g.step(g.walk(""), "R").result).toBe("refused");
    expect(g.walk("L").vars).toEqual({ keys: 1 });
    expect(g.walk("LRL").vars).toEqual({ keys: 1 });
    expect(g.walk("LRR").vars).toEqual({ keys: 0 });
    expect(g.solve()).toBe("LRRR");
    expect(play("k@DDX", KEYS, { stepIf: "!on_door | keys > 0", wonIf: "on_exit" }).solve()).toBe("none");
    // What the level is made of has not moved.
    expect(g.walk("").vars).toEqual({ keys: 0 });
  });

  it("ice carries the player to its end, up to a wall or where the rule says no", () => {
    const g = play("@iii.X", "");
    expect(g.step(g.walk(""), "R")).toMatchObject({ result: "walk", state: { at: 4, steps: 1 } });
    expect(g.step(g.walk(""), "R").path.map((m) => m.by)).toEqual(["step", "step", "slide", "slide", "slide"]);
    expect(play("@ii#", "").walk("R").at).toBe(2);
    expect(play("@iiD", "", { stepIf: "!on_door" }).walk("R").at).toBe(2);
    // Taken on the way, though one does not stop there.
    expect(play("@ii~", "var n 0\nwhen enter ice set n = n + 1").walk("R").vars).toEqual({ n: 2 });
  });

  it("a block slides too, and stops against another", () => {
    const g = play("@xiiix.", "");
    expect(g.walk("R")).toMatchObject({ at: 1, pieces: [4, 5], pushes: 1 });
  });

  it("is sent to the next one like it, or to where it is told, unless something is there", () => {
    expect(play("@0.0.", "").walk("R").at).toBe(3);
    expect(play("@0.0.", "").walk("RL").at).toBe(2);
    expect(play("@1..L", "").walk("R").at).toBe(4);
    expect(play("@x0.0", "").walk("R")).toMatchObject({ at: 1, pieces: [4] });
    const full = board(`${LEGEND}\ny | crate | block | 1 | | | 0`, "@0.y", {});
    expect(stepBoard(full.level, full.rules, firstState(full.level), 1).state.at).toBe(1);
  });

  it("a floor that breaks behind one, a button a block holds down", () => {
    const thin = play("@ttX", "when leave thin becomes hole", { wonIf: "on_exit" });
    expect(thin.step(thin.walk("RR"), "L").result).toBe("blocked");
    expect(thin.solve()).toBe("RRR");
    const button = play("@xb.D", "var open 0\nwhen covered button set open = open + 1\nwhen uncovered button set open = open - 1");
    expect(button.walk("R").vars).toEqual({ open: 1 });
    expect(button.walk("RR").vars).toEqual({ open: 0 });
    expect(button.step(button.walk(""), "R").cues.filter((c) => c.heard)).toMatchObject([{ who: "piece", moment: "covered", cell: 2 }]);
  });

  it("is written back as it was read, and says what it cannot do", () => {
    const text = 'var keys 2\nwhen enter key if keys < 3 | steps > 4 set keys = min(keys, 2) + 1; keys = keys * 2 becomes floor\nwhen leave thin becomes hole\nshow door wide open if keys > 0\nshow door shut';
    expect(readCards(TILE_EVENT_CARDS, text).map((c) => c.kind!.write(c.values)).join("\n")).toBe(text);
    const { kinds } = readLegend(LEGEND);
    expect(readHappenings("var crate 1\nwhen enter lava becomes floor\nwhen enter key set coins = 1\nwhen enter key set keys\nwhen enter key becomes wall\ndance", kinds).errors).toEqual([
      'What Happens, line 1: "crate" already means something on this board', 'What Happens, line 2: no tile is called "lava"', 'What Happens, line 3: there is no variable called "coins"',
      'What Happens, line 4: "keys" is not a change, such as keys = keys + 1', 'What Happens, line 5: no floor or gap is called "wall"', 'What Happens, line 6: "dance" is not understood',
    ]);
    expect(readLegend("0 | portal | mark | | | | | send | nowhere").errors).toEqual(['Tiles, portal: no floor is called "nowhere"']);
  });
});
