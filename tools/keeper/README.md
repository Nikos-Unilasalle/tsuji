# Models of The Keeper's Memory

| File (`public/demos/`) | Made with | Cost |
|---|---|---|
| `keeper.glb`, `keeper_chair.glb`, `keeper_bed.glb`, `keeper_cradle.glb`, `keeper_sail.glb`, `keeper_lens.glb`, `keeper_mirror.glb`, `keeper_nets.glb`, `keeper_stove.glb`, `keeper_dresser.glb` | Tripo `v3.1-20260211`, text to model, 6,000 to 14,000 faces, texture, no PBR. Prompts: `models.json` | 20 credits each, 200 in all |
| every other `keeper_*.glb`: floors, rug, table, barrel, chest, drum, chalk marks, the four rooms | `pieces.py`, in Blender, wrapped in the wallpapers, woods, metals and paintings that `matter.py` paints over the photographed oak and plaster of the other games | free |

The keeper has no skeleton: he goes from square to square, and a Timeline rolls him from one foot to the other.

```
python3 tools/keeper/prep.py FOLDER                 # FOLDER holds Tripo's originals, k_NAME.glb
python3 tools/keeper/matter.py MATTER               # any folder
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P tools/keeper/pieces.py -- MATTER [keeper_floor …]
node tools/keeper/slim.mjs                          # last: packs the models, 10 MB down to 4.5
python3 tools/gen_keeper.py                         # writes public/demos/demo_game_keepers_memory.tsuji
```

The music is no file either: `tune.py` holds the lullaby, forty bars of three beats in F, and `gen_keeper.py` gives each part to an instrument and each instrument to a memory. `python3 tools/keeper/tune.py` names any first beat that is not of its chord.
