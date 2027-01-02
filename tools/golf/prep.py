#!/usr/bin/env python3
"""Makes the Tripo models of the minigolf ready: python3 tools/golf/prep.py FOLDER

Each stands on y = 0, its middle at 0, at its true size; the tower loses the sails it came with (ours turn).
"""
import pathlib
import sys

import numpy as np
from PIL import Image, ImageEnhance

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "models"))
from prep import load, save

# How tall, side of the picture, roughness, metalness, a turn about y in degrees.
SIZE = {
    "mill": (7.4, 1024, 0.85, 0, 0), "teapot": (2.9, 1024, 0.22, 0, 0), "ship": (6.6, 1024, 0.8, 0, 0), "dragon": (4.2, 1024, 0.42, 0, 0),
    "treehouse": (10.5, 1024, 0.9, 0, 0), "clock": (7.0, 1024, 0.75, 0, 0), "mushrooms": (2.0, 768, 0.5, 0, 0),
}
for name, (tall, side, rough, metal, turn) in SIZE.items():
    p, n, uv, index, image = load(pathlib.Path(sys.argv[1]).expanduser() / f"{name}.glb")
    middle = (p.max(0) + p.min(0)) / 2
    if name == "mill":
        middle = np.array([-0.045, 0, 0.09])
        far = np.hypot(p[:, 0] - middle[0], p[:, 2] - middle[2])
        tri = index.reshape(-1, 3)
        out = ((far > 0.185) & (p[:, 1] > -0.045))[tri].any(1)
        index = tri[~out].ravel()
    size = np.ptp(p[np.unique(index)], axis=0)
    p = (p - [middle[0], p[:, 1].min(), middle[2]]) * tall / size[1]
    a = np.radians(turn)
    spin = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])
    image = ImageEnhance.Color(image.resize((side, side), Image.LANCZOS)).enhance(1.06)
    save(f"golf_{name}.glb", (p @ spin.T).astype("f4"), (n @ spin.T).astype("f4"), uv, index, image, roughness=rough, metalness=metal, quality=88)
