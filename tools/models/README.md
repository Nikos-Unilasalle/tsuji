# Models and matter of the small games

| File | Made with | Cost |
|---|---|---|
| `public/demos/rally_car.glb`, `rally_car_red.glb`, `rally_wheel.glb` | one Tripo model, `v3.1-20260211`, text to model, 15,000 faces, texture, no PBR | 20 credits |
| `public/demos/penguin.glb` (Gone Fishing) | the same, 14,000 faces | 20 credits |
| `public/demos/snowman.glb` (Snow at Noon) | the same | 20 credits |
| `public/demos/textures/*.jpg` | [Poly Haven](https://polyhaven.com/textures), CC0: `asphalt_02`, `leafy_grass`, `rock_face_03`, `bark_brown_02`, `herringbone_parquet`, `white_plaster_02`, `oak_veneer_01`, `brown_leather`, 1K | free |

The rest is carved by `tools/models/pieces.py`, in Blender, from nothing but noise and those textures. Free to run again:

```
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P tools/models/pieces.py -- [name …]
```

| File (`public/demos/`) | Where |
|---|---|
| `stone1-3.glb`, `block1-3.glb`, `well.glb`, `marble.glb`, `snow_heap.glb`, `snowball.glb` | Snow at Noon: tall stones, blocks to push, the well, the floor one slides on, a handful of snow on the ground and in hand |
| `ice_key.glb`, `ice_spikes.glb`, `ice_plate.glb`, `ice_hole.glb`, `ice_cube.glb`, `fish.glb`, `buoy.glb`, `snow_rock.glb`, `iceberg1-2.glb` | Gone Fishing |

`python3 tools/models/prep.py car|penguin|snowman ORIGINAL.glb` makes the files above out of Tripo's. Its four wheels came as pieces of their own: one is kept for all four, so that they roll and steer. The red car is the blue one painted again. So is the penguin's plumage, which came with yellow and purple stains.

The textures were made smaller, their broad stains evened out so that a tile does not show when it repeats, the meadow greener and the plaster whiter, to be tinted by whoever uses it.

Prompt of the car:

> Realistic classic European rally coupe of the early 1970s, compact two-door fastback sports car, fictional design without any brand. Solid glossy blue paint with one white racing stripe over the bonnet and roof, chrome bumpers, four round front headlights with two extra fog lamps, black tinted glass windows, flared wheel arches, silver alloy wheels with black rubber tyres clearly separated from the body, small rear spoiler, red tail lights, exhaust pipe. Highly detailed realistic game vehicle, clean panel lines, door handles, mirrors, wipers, photorealistic texture

Prompt of the penguin:

> Charming little penguin character standing upright facing forward, full body, chubby rounded body, short flippers held slightly away from the body, orange beak and orange webbed feet, dark navy blue back, white belly, soft yellow patch on the neck, big gentle dark eyes, a small knitted red scarf around the neck. Soft fine feather texture, high quality animated film character, clean silhouette

Prompt of the snowman:

> Charming snowman character standing upright facing forward, two big balls of real packed snow with a grainy sparkling surface, slightly irregular and hand made, carrot nose, two shiny coal eyes and a small smile of coal pebbles, coal buttons, thin bare twig arms, knitted teal wool scarf, old worn brown felt hat tilted to the side. High quality animated film character, realistic snow and wool texture, clean silhouette
