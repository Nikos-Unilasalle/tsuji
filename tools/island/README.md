# Models of The Island

| Model | Made with | Cost |
|---|---|---|
| `public/demos/turf_house.glb` | Tripo `v3.1-20260211`, text to model, 12,000 faces, texture, no PBR | 20 credits |
| `public/demos/plane_wreck.glb` | the same | 20 credits |
| `public/demos/lighthouse.glb` | the same | 20 credits |
| `public/demos/troll.glb` | the same as the house | 20 credits |
| `public/demos/sigrun.glb` | the same with 14,000 faces, then `animations/rig` (model `v2.5-20260210`, spec `mixamo`) | 20 + 25 credits |

Prompt of the turf house:

> Small traditional Icelandic turf house, single gabled cottage. Thick sloping walls of stacked dark basalt stones and turf, steep roof entirely covered in green grass sod reaching down to the walls. Front gable of weathered dark-red painted vertical wooden planks with white trim, one closed wooden door in the center, two small white-framed windows, one tiny attic window, short stone chimney. Stylized low-poly game asset, hand-painted matte texture, muted natural colors, clean silhouette

Then `python3 tools/island/prep_model.py original.glb public/demos/turf_house.glb 6.8`: true size, lighter file, greens brought back to the moss of the island.

Prompt of the wreck:

> Wreck of an old twin-engine propeller airliner from the 1940s, DC-3 type, lying on its belly. Stripped bare weathered aluminium fuselage, dented and torn, grey patina with rust streaks, open dark doorway in the side, empty cockpit windows, row of small round-cornered cabin windows, both wings broken off short near the engines, tail fin still standing, no wheels. Stylized low-poly game asset, hand-painted matte texture, muted natural colors, clean silhouette

It came whole, with its wheels and a third engine in the nose. `prep_model.py original.glb public/demos/plane_wreck.glb 17 --crash --dim 0.72` breaks it.

Prompt of the lighthouse:

> Small old Icelandic lighthouse. Square tapering tower of whitewashed concrete with one wide faded orange-red band, weathered paint, a wooden door at the foot, two small windows one above the other, a railed gallery at the top around a glass lantern room with a dark red domed roof, low base of dark basalt stones. Stylized low-poly game asset, hand-painted matte texture, muted natural colors, clean silhouette

Then `prep_model.py original.glb public/demos/lighthouse.glb 15.5 --dim 0.92`.

Prompt of the troll:

> Icelandic mountain troll turned to stone, full body statue, three meters tall. Hunched massive body of rough dark grey basalt, long heavy arms hanging almost to the knees, short thick legs caught in mid-step, one foot ahead of the other. Big round nose, deep-set small eyes, wide closed mouth, craggy brow, looking straight ahead. Moss and pale lichen growing on shoulders, back and head, a few tufts of dry grass as hair. Mysterious and a little sad, not aggressive. Stylized low-poly game asset, hand-painted matte texture, muted natural colors, clean silhouette

Then `prep_model.py original.glb public/demos/troll.glb 3.1 --dim 0.85`. It has no skeleton: nobody ever sees it move. It looks along +x.

Prompt of Sigrún:

> Full body character, elderly Icelandic woman of seventy-two, sturdy and upright, standing in a symmetrical A-pose with arms away from the body and legs slightly apart, facing forward. Kind weathered face, white hair in a loose braid. Hand-knitted lopapeysa wool sweater in slate blue with a white patterned yoke, long dark brown wool skirt ending above the ankles, thick stockings, dark rubber boots, mustard yellow knitted cap. Empty hands. Stylized game character, slightly caricatured proportions, hand-painted matte texture, muted natural colors

Then `python3 tools/island/prep_character.py rigged.glb public/demos/sigrun.glb --dim 0.95`, which turns her to look along +z: Tripo's rig looks along +x.

Stones, pebbles and driftwood are not models from elsewhere: `shapes.py` cuts them, and `gen_island.py` puts them in the project as Frozen Geometry. Wire anything else into their Instance on Points to replace them.
