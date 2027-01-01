/**
 * Whose saved games these are.
 *
 * Every game played on the site shares one localStorage, and most stories are called "main". Tsuji's own keep the plain
 * names they always had; a project opened from somebody's link gets a place of its own, so that it can neither read nor
 * overwrite another's.
 */
let scope = "";

export function setSaveScope(identity: string): void {
  scope = identity ? `${identity}|` : "";
}

export const scopedName = (name: string): string => scope + name;
