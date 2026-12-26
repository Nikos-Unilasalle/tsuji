import * as THREE from "three";
import { actionNamed, type CharacterBehavior } from "./behavior";
import { playerHands, type HandTask } from "./hands";

/** What the player is in the middle of: taking something, putting it down, an action of the author's. One at a time. */
export interface Doing {
  name: string;
  time: number;
  seconds: number;
  /** Seconds in, when the hand touches; none for an action without a hand. */
  contact?: number;
  touched?: boolean;
  task?: HandTask;
  /** Walking up to it first, for so long. */
  coming?: number;
}

/** Near enough for a hand to reach. */
const REACH = 0.55;

export function stepDoing(now: Doing | null, b: CharacterBehavior | null, pressed: string | null, feet: THREE.Vector3, speed: number, dt: number): Doing | null {
  const hands = playerHands();
  if (!b) return null;
  let doing = now;
  if (!doing && hands.task) {
    const name = hands.task.kind === "take" ? "take" : "putdown";
    const { seconds } = actionNamed(b, name)!;
    doing = { name, time: 0, seconds, contact: seconds * (name === "take" ? b.takeContact : b.putContact), task: hands.task, coming: 0 };
  } else if (!doing && pressed) {
    const action = actionNamed(b, pressed);
    if (action) doing = { name: pressed, time: 0, seconds: action.seconds };
  }
  if (!doing) return null;
  if (doing.coming !== undefined) {
    doing.coming += dt;
    const far = Math.hypot(doing.task!.at.x - feet.x, doing.task!.at.z - feet.z);
    // There, or against something that will not let it any nearer.
    if (far > REACH && doing.coming < 1.5 && !(doing.coming > 0.4 && speed < 0.2)) return doing;
    doing.coming = undefined;
    return doing;
  }
  doing.time += dt;
  if (doing.contact !== undefined && !doing.touched && doing.time >= doing.contact) {
    doing.touched = true;
    doing.task?.contact();
  }
  if (doing.time < doing.seconds) return doing;
  doing.task?.done?.();
  if (doing.task) hands.task = null;
  return null;
}

/** Which way to go to get there, while still on the way. */
export function approach(doing: Doing | null, feet: THREE.Vector3): THREE.Vector3 | null {
  if (doing?.coming === undefined) return null;
  const to = doing.task!.at.clone().sub(feet).setY(0);
  return to.lengthSq() > 1e-6 ? to.normalize() : to;
}

/** How much the hand is drawn to what it reaches for: all of it at the moment it touches. */
export function reachWeight(doing: Doing | null): number {
  if (!doing || doing.contact === undefined || doing.coming !== undefined) return 0;
  const before = Math.min(0.35, doing.contact);
  return doing.time < doing.contact ? THREE.MathUtils.smoothstep(doing.time, doing.contact - before, doing.contact) : 1 - THREE.MathUtils.smoothstep(doing.time, doing.contact + 0.05, doing.contact + 0.35);
}
