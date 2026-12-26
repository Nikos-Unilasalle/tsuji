import * as THREE from "three";
import { DEFAULT_REGISTRY } from "./nodes";
import { CANVAS_COUNT, emptyGraph, type Graph, type NodeInstance, type Project } from "./types";

const STORY = `place camp 6 14
place summit 26 -30

== hello
when start
wait 1
think What a place to wake up in.
objective Talk to the stranger @camp

== met
when event stranger
set met 1
objective Climb the path to the lantern @summit

== arrived
when event lantern & met == 1
tween sky.hour 19 6
wait 2
title Your first game | Now make it yours.
`;

const HELLO = "say Stranger: You are new here. Follow the path up: there is a lantern at the top.";

/**
 * A small game that already plays: an island, a sky, a player, somebody to talk to, something to light. Not one wire
 * between them — each finds what it needs — and every one is there to be changed or thrown away.
 */
export function createGameStarterGraph(): Graph {
  const nodes: NodeInstance[] = [];
  const add = (id: string, type: string, x: number, y: number, params: Record<string, unknown> = {}) => {
    const def = DEFAULT_REGISTRY.get(type);
    nodes.push({ id, type, position: { x, y }, params: { ...def?.defaultParams, ...def?.newNodeParams, ...params } });
  };
  add("land", "game/landscape", 0, 0);
  add("sky", "game/sky", 0, 260);
  add("sea", "game/water", 0, 620);
  add("grass", "game/ground-cover", 260, 620);
  add("player", "game/player", 520, 0, { location: new THREE.Vector3(0, 0, 24) });
  add("story", "game/story", 520, 320, { script: STORY, titleScreen: false, save: false });
  add("person", "game/avatar", 780, 0, { location: new THREE.Vector3(6, 0, 14), coat: new THREE.Color(0x3f5f7f), hat: new THREE.Color(0xd9a13a), backpack: false });
  add("talk", "game/thing", 780, 320, { name: "stranger", location: new THREE.Vector3(6, 0, 14), prompt: "Talk", then: HELLO, solid: false });
  add("lamp_shape", "modeling/kitbash", 1040, 0, { shapes: "box 0 0.85 0  0.09 1.7 0.09  #4b3b2e\nbox 0.2 1.66 0  0.5 0.07 0.07  #4b3b2e\nhex 0.4 1.35 0  0.28 0.4 0.28  #ffbe5c glow=3\ncone 0.4 1.62 0  0.38 0.16 0.38  #2c2c2c" });
  add("lamp", "game/thing", 1040, 320, { name: "lantern", location: new THREE.Vector3(26, 0, -30), prompt: "Light the lantern", then: "sound warm\ntoast The lantern | It can be seen from the whole island.", again: false });
  add("render", "render", 1300, 0, { timelineEnabled: false });
  return {
    nodes,
    connections: [{ id: "lamp_shape.geometry->lamp.geometry", fromNode: "lamp_shape", fromSocket: "geometry", toNode: "lamp", toSocket: "geometry" }],
    keyframes: {}, markers: [], exposedParams: [],
  };
}

export function createGameStarterProject(): Project {
  return { canvases: Array.from({ length: CANVAS_COUNT }, (_, i) => (i === 0 ? createGameStarterGraph() : emptyGraph())), activeCanvas: 0 };
}
