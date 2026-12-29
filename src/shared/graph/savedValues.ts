/**
 * What nodes remember that belongs in a saved game: a Counter's score, the keys in a pocket.
 *
 * Such a node says its value here as it goes, once per render loop. A Story that saves takes them all along, and one
 * that is taken up again puts them back; the node then finds its own on its next frame. Neither knows the other.
 */

const live = new Map<string, Map<string, number>>();
let given: { stamp: number; values: ReadonlyMap<string, number> } = { stamp: 0, values: new Map() };

/** Which one it is: the node, and the group's turn it is evaluated in. */
export const savedKey = (nodeId: string, scope = ""): string => `${nodeId}|${scope}`;

/** Says what a node is worth in this session; null when it is not to be saved. */
export function keepValue(session: string, key: string, value: number | null): void {
  const mine = live.get(session);
  if (value === null) mine?.delete(key);
  else if (mine) mine.set(key, value);
  else live.set(session, new Map([[key, value]]));
}

/** All there is to save, for the nodes that still exist. */
export function valuesToSave(session: string, exists: (nodeId: string) => boolean): [string, number][] {
  return [...(live.get(session) ?? [])].filter(([key]) => exists(key.slice(0, key.indexOf("|"))));
}

export function forgetSavedSession(session: string): void {
  live.delete(session);
}

/** A saved game is taken up again. */
export function giveValuesBack(values: readonly (readonly [string, number])[]): void {
  given = { stamp: given.stamp + 1, values: new Map(values) };
}

/** How many games were taken up so far: a node that starts now has nothing to take from those. */
export const givenStamp = (): number => given.stamp;
export const givenValue = (key: string): number | undefined => given.values.get(key);
