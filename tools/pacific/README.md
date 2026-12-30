# Models of New Game

| File (`public/demos/`) | Made with | Cost |
|---|---|---|
| `holidaymaker.glb` | Tripo `v3.1-20260211`, image to model from a picture of the character in T-pose, 16,000 faces, texture, no PBR, then `animations/rig` (model `v2.5-20260210`, spec `mixamo`) | 30 + 25 credits |
| `bungalow.glb` | the same model, text to model, 16,000 faces | 20 credits |
| `jetty.glb` | the same, 8,000 faces: one segment, repeated along a line | 20 credits |
| `coco_palm.glb` | the same, 15,000 faces: one palm, turned and scaled | 20 credits |

The holidaymaker, Daniel, is who one plays. The penguin is the one of Gone Fishing (`tools/models/README.md`). The music is no file: `gen_new_game.py` writes its patterns.

Then:

```
python3 tools/pacific/prep_pacific.py bungalow|jetty|palm ORIGINAL.glb
python3 tools/island/prep_character.py RIGGED.glb public/demos/holidaymaker.glb
python3 tools/gen_new_game.py
```

Negative prompt of all three: `ground plane, base, pedestal, water, sand, text, blurry`. All end with: *Stylized realistic game asset, high quality animated film look, detailed natural materials, clean silhouette*.

Prompt of the bungalow:

> Polynesian overwater bungalow standing on tall wooden stilts. Rectangular cabin with walls of woven bamboo and honey-coloured timber, steep thick thatched palm-leaf roof with wide eaves, open doorway in the middle of the front with louvred shutters, windows with wooden shutters on the sides, a flat plank deck in front of the door under the eaves, open at the front with no railing there, round dark wooden posts as stilts under the whole floor.

Prompt of the jetty:

> One short straight segment of a tropical wooden jetty, perfectly flat rectangular deck twice as long as wide, made of weathered sun-bleached planks laid crosswise with small gaps, two long beams underneath, four round wooden posts at the corners going down deep below the deck, rope wound around the post heads, no railing.

Prompt of the palm:

> Single coconut palm tree, tall slender ringed grey-brown trunk gently curved and leaning, slightly swollen at the foot, crown of long arching feathery green fronds drooping at the ends, some older yellowing fronds, a bunch of green coconuts under the crown.
