import * as THREE from "three";

/**
 * A second view of the same scene holds copies: of what is drawn, made anew on every frame, and of the lights, one each,
 * kept (a new sun would need a new shadow map every time). So a light inside a group must not come with the copy of that
 * group as well, or it would shine twice.
 */
export function copyWithoutLights(object: THREE.Object3D, shining: Set<string>): THREE.Object3D {
  object.traverseVisible((o) => void (o instanceof THREE.Light && shining.add(o.uuid)));
  const copy = object.clone(true);
  const inside: THREE.Object3D[] = [];
  copy.traverse((o) => void (o instanceof THREE.Light && inside.push(o)));
  for (const light of inside) light.removeFromParent();
  return copy;
}

/** Puts the kept copy of a light where the original is in the world, and out when what holds the original is not drawn. */
export function placeLightCopy(light: THREE.Light, copy: THREE.Light, shining: Set<string>): void {
  if (!light.parent || light.parent instanceof THREE.Scene) return;
  copy.visible = shining.has(light.uuid);
  light.updateWorldMatrix(true, false);
  light.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
  const target = (light as THREE.DirectionalLight).target;
  const copyTarget = (copy as THREE.DirectionalLight).target;
  if (target && copyTarget) {
    target.updateWorldMatrix(true, false);
    copyTarget.position.setFromMatrixPosition(target.matrixWorld);
    copyTarget.updateMatrixWorld(true);
  }
  copy.updateMatrixWorld(true);
}
