import * as THREE from "three";

/**
 * What the player's hands are doing, between the Player that moves them and the objects that want to be taken.
 *
 * An object asks to be taken or put down; the Player walks up to it, plays the action, and says when the hand is on it.
 * A body that has no such action to play says so, and things happen at once, as they always did.
 */
export interface HandTask {
  kind: "take" | "put";
  /** Where the hand goes, in the world. */
  at: THREE.Vector3;
  /** The hand is on it. */
  contact(): void;
  /** The action is over. */
  done?(): void;
}

interface Hands {
  /** The body plays taking and putting down. */
  able: boolean;
  task: HandTask | null;
  /** Who is in them, by node. */
  holding: string | null;
  /** Where a thing held is, facing the way the body does. */
  hold: THREE.Matrix4 | null;
  /** Under the feet, and ahead. */
  feet: THREE.Vector3;
  ahead: THREE.Vector3;
}

const empty = (): Hands => ({ able: false, task: null, holding: null, hold: null, feet: new THREE.Vector3(), ahead: new THREE.Vector3(0, 0, 1) });
let hands = empty();

export const playerHands = (): Hands => hands;
export const clearHands = (): void => void (hands = empty());

/** Taken up by the Player on its next step. False while the hands are busy. */
export function askHands(task: HandTask): boolean {
  if (hands.task) return false;
  if (hands.able) {
    hands.task = task;
  } else {
    task.contact();
    task.done?.();
  }
  return true;
}
