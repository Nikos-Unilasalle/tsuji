#!/usr/bin/env python3
"""Makes the Tripo models of The Keeper's Memory ready: python3 tools/keeper/prep.py FOLDER

Reads k_NAME.glb for every model of models.json. Each stands on y = 0, in the middle of its square of a Tile Board (one
unit a side), and looks along +z as whoever walks on a board does.
"""
import json
import pathlib
import sys

import numpy as np
from PIL import Image

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "models"))
from prep import load, quarter, save

# How tall, how wide at most across x and z, side of the picture, roughness, metalness.
SIZE = {
    "keeper": (1.12, 0.9, 1024, 0.85, 0), "chair": (0.92, 0.7, 512, 0.75, 0), "bed": (0.9, 1.0, 768, 0.85, 0), "cradle": (0.72, 0.92, 512, 0.7, 0), "sail": (0.86, 0.72, 512, 0.9, 0),
    "lens": (1.95, 0.8, 1024, 0.35, 0.2), "mirror": (1.12, 0.8, 512, 0.3, 0.25), "nets": (0.8, 0.88, 768, 0.9, 0), "stove": (1.05, 0.92, 768, 0.55, 0.15), "dresser": (1.05, 0.96, 768, 0.75, 0),
}
for name in json.loads((HERE / "models.json").read_text())["models"]:
    position, normal, uv, index, image = load(pathlib.Path(sys.argv[1]) / f"k_{name}.glb")
    tall, wide, side, rough, metal = SIZE[name]
    position, normal = quarter(position, -1), quarter(normal, -1)
    low, high = position.min(0), position.max(0)
    size = high - low
    position = (position - [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2]) * min(tall / size[1], wide / max(size[0], size[2]))
    save(f"keeper_{name}.glb" if name != "keeper" else "keeper.glb", position, normal, uv, index, image.resize((side, side), Image.LANCZOS), roughness=rough, metalness=metal)
