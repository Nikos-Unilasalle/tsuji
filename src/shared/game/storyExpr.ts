/**
 * The small language of a story's conditions: numbers, "strings", variables, + - * /, comparisons, & | !, and the
 * functions event(name), seen(beat), len(text), min, max. Compiled once per text, then cheap to ask every frame.
 */

export type StoryValue = number | string;

export interface ExprScope {
  get(name: string): StoryValue;
  event(name: string): boolean;
  seen(beat: string): boolean;
}

type Node = (s: ExprScope) => StoryValue;

const TOKEN = /\s*(?:(\d*\.?\d+)|"([^"]*)"|([\p{L}_][\p{L}\p{N}_.-]*)|(<=|>=|==|!=|&&|\|\||[-+*/()<>!&|,=]))/uy;

const truthy = (v: StoryValue) => (typeof v === "number" ? v !== 0 : v !== "");
const n = (v: StoryValue) => (typeof v === "number" ? v : Number(v) || 0);
const b = (v: boolean) => (v ? 1 : 0);

interface Token {
  kind: "num" | "str" | "id" | "op";
  text: string;
}

function tokenize(source: string): Token[] {
  // "event coffre" reads better in a script than event("coffre"); the names themselves may hold a dash.
  const text = source.replace(/\b(event|seen)\s+([\p{L}_][\p{L}\p{N}_-]*)/gu, '$1("$2")');
  const out: Token[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    if (/^\s*$/.test(text.slice(TOKEN.lastIndex))) break;
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`cannot read "${text.slice(at, at + 12)}"`);
    if (m[1] !== undefined) out.push({ kind: "num", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "str", text: m[2] });
    else if (m[3] !== undefined) out.push({ kind: "id", text: m[3] });
    else out.push({ kind: "op", text: m[4] });
  }
  return out;
}

const LEVELS: string[][] = [["|", "||"], ["&", "&&"], ["==", "=", "!=", "<", ">", "<=", ">="], ["+", "-"], ["*", "/"]];

export function compileExpr(source: string): Node {
  const tokens = tokenize(source);
  let i = 0;
  const peek = () => tokens[i];
  const isOp = (text: string) => peek()?.kind === "op" && peek().text === text;
  const expect = (text: string) => {
    if (!isOp(text)) throw new Error(`expected "${text}"`);
    i++;
  };

  const unary = (): Node => {
    if (isOp("!")) {
      i++;
      const v = unary();
      return (s) => b(!truthy(v(s)));
    }
    if (isOp("-")) {
      i++;
      const v = unary();
      return (s) => -n(v(s));
    }
    const t = tokens[i++];
    if (!t) throw new Error("the condition stops short");
    if (t.kind === "num") {
      const v = Number(t.text);
      return () => v;
    }
    if (t.kind === "str") return () => t.text;
    if (t.kind === "op") {
      if (t.text !== "(") throw new Error(`unexpected "${t.text}"`);
      const v = level(0);
      expect(")");
      return v;
    }
    if (!isOp("(")) return (s) => s.get(t.text);
    i++;
    const args: Node[] = [];
    while (!isOp(")")) {
      args.push(level(0));
      if (isOp(",")) i++;
      else if (!isOp(")")) throw new Error('expected ")"');
    }
    i++;
    const arg = (k: number, s: ExprScope) => (args[k] ? args[k](s) : 0);
    switch (t.text) {
      case "event":
        return (s) => b(s.event(String(arg(0, s))));
      case "seen":
        return (s) => b(s.seen(String(arg(0, s))));
      case "len":
        return (s) => String(arg(0, s)).length;
      case "min":
        return (s) => Math.min(...args.map((a) => n(a(s))));
      case "max":
        return (s) => Math.max(...args.map((a) => n(a(s))));
      default:
        throw new Error(`no function called "${t.text}"`);
    }
  };

  const level = (k: number): Node => {
    if (k >= LEVELS.length) return unary();
    let left = level(k + 1);
    while (peek()?.kind === "op" && LEVELS[k].includes(peek().text)) {
      const op = tokens[i++].text;
      const a = left;
      const c = level(k + 1);
      left = (s) => {
        switch (op) {
          case "|": case "||": return b(truthy(a(s)) || truthy(c(s)));
          case "&": case "&&": return b(truthy(a(s)) && truthy(c(s)));
          case "==": case "=": return b(String(a(s)) === String(c(s)));
          case "!=": return b(String(a(s)) !== String(c(s)));
          case "<": return b(n(a(s)) < n(c(s)));
          case ">": return b(n(a(s)) > n(c(s)));
          case "<=": return b(n(a(s)) <= n(c(s)));
          case ">=": return b(n(a(s)) >= n(c(s)));
          case "+": {
            const x = a(s);
            const y = c(s);
            return typeof x === "string" || typeof y === "string" ? String(x) + String(y) : x + y;
          }
          case "-": return n(a(s)) - n(c(s));
          case "*": return n(a(s)) * n(c(s));
          default: return n(c(s)) === 0 ? 0 : n(a(s)) / n(c(s));
        }
      };
    }
    return left;
  };

  if (tokens.length === 0) return () => 1;
  const root = level(0);
  if (i < tokens.length) throw new Error(`unexpected "${tokens[i].text}"`);
  return root;
}

const cache = new Map<string, Node | null>();

/** Compiled and remembered; a text that does not parse is false for good (the parser reported it). */
export function evalExpr(source: string, scope: ExprScope): StoryValue {
  let node = cache.get(source);
  if (node === undefined) {
    try {
      node = compileExpr(source);
    } catch {
      node = null;
    }
    if (cache.size > 2000) cache.clear();
    cache.set(source, node);
  }
  return node ? node(scope) : 0;
}

export function isTrue(source: string, scope: ExprScope): boolean {
  return truthy(evalExpr(source, scope));
}
