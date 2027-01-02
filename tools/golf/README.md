# The minigolf, "Three Holes Before Tea"

| File (`public/demos/`) | Made with | Cost |
|---|---|---|
| `golf_mill`, `golf_teapot`, `golf_ship`, `golf_dragon`, `golf_treehouse`, `golf_clock`, `golf_mushrooms` `.glb` | Tripo `v3.1-20260211`, text to model, 9,000 to 20,000 faces, texture, no PBR. Prompts: `models.json` | 20 credits each, 140 in all |
| every other `golf_*.glb`: lanes, rails, looping, bridge, the mill's foot and sails, cliffs, boulders, walks, lamps, benches, flags, putter | `pieces.py`, plain Python | free |
| `textures/golf_*.jpg` | `matter.py`: felt, sailcloth, ball and flags painted there; wood, stone, rock, paving, sand and turf from Poly Haven (CC0), brought to the light of the garden | free |

Photographs, 1K, diffuse and OpenGL normal, as `NAME_d.jpg` and `NAME_n.jpg`: `wood_table_worn`, `weathered_brown_planks`, `brown_planks_03`, `stone_wall`, `stone_pathway`, `rock_face_03`, `coast_sand_01`, `roof_slates_02`, `leafy_grass`.

```
TRIPO_API_KEY=… python3 tools/golf/generate.py ORIGINALS   # asks Tripo only for what is not there yet
python3 tools/golf/prep.py ORIGINALS
python3 tools/golf/matter.py PHOTOS MATTER                 # then copy turf, cliff, sand, ball, ball_n to textures/golf_*
cd tools/golf && python3 pieces.py MATTER [golf_rails …]
node tools/keeper/slim.mjs public/demos/golf_*.glb         # last: 23 MB down to 10
python3 tools/gen_minigolf.py
```

`course.py` is the plan: lanes, tees, cups, the lie of the land. Move a cup there and everything follows. `tune.py` is the music, thirty-two bars in G played by four different hands.

## Making a course of one's own

- What the ball rolls on and what it bounces off are two models, two Rigid Bodies: **felt** (`friction 0.5`, `restitution 0.05`, *Balls Roll Smoothly over Its Edges*) and **rails** (`friction 0.05`, `restitution 0.75`).
- A cup is a real hole: radius 0.2 for a ball of 0.1, 0.3 deep. A Trigger Zone in it says the ball is home.
- World: gravity −20, 240 steps a second. Slower, and the looping throws the ball out.
- A looping of radius 0.72 wants 11 units a second; its two ends are 1.2 apart.
