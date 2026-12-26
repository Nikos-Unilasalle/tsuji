/** Two records showing the same thing: vectors and colours by what they hold, since reading a keyed one makes a new object each time. */
export function sameValues(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || a.constructor !== b.constructor) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => sameValues(v, (b as unknown[])[i]));
  if (typeof (a as { equals?: unknown }).equals === "function") return (a as { equals(o: unknown): boolean }).equals(b);
  // Anything else with a class of its own (a mesh, a texture) is itself or nothing.
  if (Object.getPrototypeOf(a) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameValues((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
