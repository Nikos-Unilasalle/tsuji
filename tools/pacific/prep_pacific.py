#!/usr/bin/env python3
"""Makes the Tripo models of New Game ready: python3 tools/pacific/prep_pacific.py bungalow|jetty|palm ORIGINAL.glb

True size, a picture of 1024 px. The floors of the bungalow and of the jetty are at y = 0, so that both are put down by
the height one walks at, and their posts are drawn out as far as the bottom of the lagoon. The bungalow looks along +x;
the planks of the jetty lie across z, the way one walks it. The palm stands on y = 0.
"""
import pathlib
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "models"))
from prep import load, quarter, save


def deeper(position, below, reach):
    """What is under `below` drawn out, until the lowest point is `reach` under the floor."""
    y = position[:, 1]
    low = y < below
    position[low, 1] = below + (y[low] - below) * (reach + below) / (below - y.min())
    return position


def bungalow(source):
    position, normal, uv, index, image = load(source)
    position = (position - [0, -0.148, 0]) * 9
    save("bungalow.glb", deeper(position, -0.5, 3), normal, uv, index, image.resize((1024, 1024), Image.LANCZOS), roughness=0.95)


def jetty(source):
    position, normal, uv, index, image = load(source)
    position, normal = quarter(position - [0, 0.087, 0], 1), quarter(normal, 1)
    save("jetty.glb", deeper(position * 2.5, -0.35, 3), normal, uv, index, image.resize((1024, 1024), Image.LANCZOS), roughness=0.95)


def palm(source):
    position, normal, uv, index, image = load(source)
    foot = position[position[:, 1] < position[:, 1].min() + 0.03]
    middle = (foot.min(0) + foot.max(0)) / 2
    save("coco_palm.glb", (position - [middle[0], position[:, 1].min() + 0.012, middle[2]]) * 8.5, normal, uv, index, image.resize((1024, 1024), Image.LANCZOS), roughness=0.8)


{"bungalow": bungalow, "jetty": jetty, "palm": palm}[sys.argv[1]](sys.argv[2])
