import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { copyWithoutLights, placeLightCopy } from "./lightCopies";

const lights = (o: THREE.Object3D) => {
  const found: THREE.Object3D[] = [];
  o.traverse((c) => void (c instanceof THREE.Light && found.push(c)));
  return found;
};

describe("a light inside a group, seen in a second view", () => {
  const sky = () => {
    const [group, sun] = [new THREE.Group(), new THREE.DirectionalLight(0xffffff, 3)];
    sun.position.set(0, 2, 0);
    group.position.set(5, 0, 0);
    group.add(new THREE.Mesh(), sun, sun.target);
    return { group, sun };
  };

  it("does not come with the copy of the group: its own copy shines already", () => {
    const { group, sun } = sky();
    const shining = new Set<string>();
    const copy = copyWithoutLights(group, shining);
    expect(lights(copy)).toHaveLength(0);
    expect(copy.children.some((c) => c instanceof THREE.Mesh)).toBe(true);
    expect(lights(group)).toEqual([sun]);
    expect(shining.has(sun.uuid)).toBe(true);
  });

  it("shines from where the group puts it, and only while the group is drawn", () => {
    const { group, sun } = sky();
    const kept = sun.clone();
    placeLightCopy(sun, kept, new Set([sun.uuid]));
    expect(kept.position.toArray()).toEqual([5, 2, 0]);
    expect(kept.target.position.toArray()).toEqual([5, 0, 0]);
    expect(kept.visible).toBe(true);
    group.visible = false;
    const shining = new Set<string>();
    copyWithoutLights(group, shining);
    placeLightCopy(sun, kept, shining);
    expect(kept.visible).toBe(false);
  });

  it("is left to itself when nothing holds it", () => {
    const lamp = new THREE.PointLight();
    const kept = lamp.clone();
    placeLightCopy(lamp, kept, new Set());
    expect(kept.visible).toBe(true);
  });
});
