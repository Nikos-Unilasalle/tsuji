#!/usr/bin/env python3
"""Asks Tripo for the scenery of the minigolf: python3 tools/golf/generate.py FOLDER [name …]

The key is read from TRIPO_API_KEY. 20 credits a model; one that is already in the folder is not asked for again.
"""
import concurrent.futures
import json
import os
import pathlib
import sys
import time
import urllib.request

OUT = pathlib.Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
ASKED = json.loads((pathlib.Path(__file__).parent / "models.json").read_text())
BASE = "https://openapi.tripo3d.ai/v3"


def call(path, body=None):
    request = urllib.request.Request(BASE + path, json.dumps(body).encode() if body else None, {"Authorization": f"Bearer {os.environ['TRIPO_API_KEY']}", "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=60) as r:
        return json.loads(r.read())["data"]


def make(name):
    file, noted = OUT / f"{name}.glb", OUT / f"{name}.task"
    if file.exists():
        return f"{name}: already here"
    faces, prompt = ASKED["models"][name]
    if not noted.exists():
        task = call("/generation/text-to-model", {"prompt": f"{prompt}. {ASKED['ending']}", "negative_prompt": ASKED["negative"], "model": "v3.1-20260211", "face_limit": faces, "texture": True, "pbr": False})
        noted.write_text(task["task_id"])
    for _ in range(200):
        time.sleep(4)
        task = call(f"/tasks/{noted.read_text()}")
        if task["status"] == "success":
            out = task["output"]
            urllib.request.urlretrieve(out.get("model_url") or out.get("model"), file)
            if out.get("rendered_image_url") or out.get("rendered_image"):
                urllib.request.urlretrieve(out.get("rendered_image_url") or out["rendered_image"], OUT / f"{name}.webp")
            return f"{name}: {file.stat().st_size // 1024} KB"
        if task["status"] in ("failed", "banned", "cancelled", "expired"):
            return f"{name}: {task['status']} {task.get('error_msg', '')}"
    return f"{name}: still going"


names = sys.argv[2:] or list(ASKED["models"])
with concurrent.futures.ThreadPoolExecutor(4) as pool:
    for line in pool.map(make, names):
        print(line, flush=True)
