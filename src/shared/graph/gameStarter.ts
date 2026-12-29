import { DEFAULT_REGISTRY } from "./nodes";
import template from "./newGame.json";
import { deserializeProject } from "./storage";
import { CANVAS_COUNT, emptyGraph, type Graph, type Project } from "./types";

/**
 * A small game that already plays: an island, a player, somebody to talk to, something to light. It is written in
 * newGame.json (tools/gen_new_game.py) and opened like any saved project, so every node gets its defaults.
 */
export function createGameStarterProject(): Project {
  const canvases = Array.from({ length: CANVAS_COUNT }, (_, i) => (i === 0 ? template : emptyGraph()));
  return deserializeProject(JSON.stringify({ canvases, activeCanvas: 0 }), DEFAULT_REGISTRY);
}

export function createGameStarterGraph(): Graph {
  return createGameStarterProject().canvases[0];
}
