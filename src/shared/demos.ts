/**
 * Catalog for the TopBar's Demos menu — small, single-purpose graphs that
 * each teach one node or one small combination, plus the handful of larger
 * showcase graphs kept from before. Grouped by category so the menu reads
 * like a table of contents, not a flat file list.
 *
 * Each `file` lives under public/demos/ — Vite copies public/ verbatim into
 * dist, so `fetch(\`/demos/${file}\`)` resolves the same way in the dev
 * server and in the built Tauri app (its webview loads the same bundled
 * index.html and assets). See demos.test.ts for the file-integrity check.
 */
export interface DemoEntry {
  file: string;
  label: string;
  description: string;
  /** A game: the menu also offers to play it full window (PlayWindow.tsx), without the editor around it. */
  play?: boolean;
}

export interface DemoCategory {
  title: string;
  demos: DemoEntry[];
}

export const DEMO_CATALOG: DemoCategory[] = [
  {
    title: "Games",
    demos: [
      {
        file: "demo_game_garden_door.tsuji",
        label: "The Garden Door",
        play: true,
        description:
          "A key, a locked door, and every rule on a wire. Trigger Zones say where the player is, a Counter is the pocket, a Boolean is \"at the door and E pressed\". The Story hears them through sockets of its own (\"in knock\" in the script) and answers through one output (\"out open\"), which turns the door and lights the lamps. The smallest example of a game wired like anything else in Tsuji.",
      },
      {
        file: "demo_game_painted_valley.tsuji",
        label: "The Painted Valley",
        play: true,
        description:
          "One Terrain, painted. Rock and snow lay themselves by slope and height; the wood is brushed on. Two curves wired into it dig a stream and level the path that fords it. Each layer hands out its mask: the grass grows by one, the trees are sown by another, the stones by a third. Select the terrain, pick a layer under the 3D view and paint: everything follows. Then walk it.",
      },
      {
        file: "demo_game_island.tsuji",
        label: "The Island",
        play: true,
        description:
          "An adventure in Iceland, by wires alone: one painted Terrain, a sea that reads its relief, grass that parts where you walk, lupins, angelica and stones, all grown by its masks, and the ribs of a whale on its beach. Walk the track: it leads to a turf house, the wreck of a plane and a lighthouse on its cape, whose light is out. Somebody lives in the house, and lends a lantern to whoever knocks. A rock by the plane comes closer whenever nobody looks at it. Finding out why the light went out, and mending it, is wired like the rest: Trigger Zones, a Counter for a pocket, and a Story that answers through three numbers. One of them lights the lamp, its beams and the cape; another brings the dusk.",
      },
      {
        file: "demo_game_hill_race.tsuji",
        label: "Hill Race",
        play: true,
        description:
          "Three laps against a red coupe. A car is three Integrates (speed, heading, place) and a Snap to Surface that lays it on the hills; its wheels roll and steer. The road is one formula, which places the gates, the posts, the guard rails and the rival; off it, the grass brakes, and a tree stops. Terrain layers with photographed asphalt, meadow and rock, trees from the Tree node sown by a mask, grass that follows the car. Both cars come out of the same group.",
      },
      {
        file: "demo_game_night_gallery.tsuji",
        label: "The Night Gallery",
        play: true,
        description:
          "An exhibition at night, through your own eyes, whose works only live while you look at them. One group says it for all six: a Trigger Zone shaped as the camera's view, and an Integrate that is the work's own clock. Every work is a formula of that clock: a sea, a sunflower, pendulums, a city, a knot, slow rain. See the six of them, and the last room opens. Replace a work by one of yours: the gallery does the rest.",
      },
      {
        file: "demo_game_snow_at_noon.tsuji",
        label: "Snow at Noon",
        play: true,
        description:
          "A puzzle in one level: a snowman crosses a courtyard at noon. It can only stand in the shade, and every step it takes turns the sun a quarter. Push the tall stones to carry the shade along. One Tile Board holds the squares and two short rules; the figures, the sun, the sky and the words are ordinary nodes. Select the board to paint levels of your own: it says at once whether they can be won.",
      },
      {
        file: "demo_game_gone_fishing.tsuji",
        label: "Gone Fishing",
        play: true,
        description:
          "A puzzle in one level: a penguin, a fish, and a gate in between. There is a key to fetch, ice that slides whoever steps on it, two holes that lead to one another and a cube to push. The same Tile Board as Snow at Noon, with a variable and a few lines in What Happens. The penguin and all it meets have a Timeline of their own: open one to see its markers (idle, walk, slide, push), which the board plays for each copy apart. Drag to look around: an Orbit Camera, wired into the board so that up is always away from you.",
      },
      {
        file: "demo_game_keepers_memory.tsuji",
        label: "The Keeper's Memory",
        play: true,
        description:
          "A puzzle that is a story. An old lighthouse keeper no longer knows where things went; you put four rooms back as they were. The Tile Board tells the Story which thing is home, and the Story answers with a sentence, some colour, and one more instrument for the lullaby, which starts as a music box with missing notes. After the kitchen he asks you what to look for: that choice picks the next room and the ending. Push with the arrows, take a step back with Backspace. Open the Story to read the whole evening, or the board to paint a room of your own.",
      },
    ],
  },
  {
    title: "Objects",
    demos: [
      {
        file: "demo_object_raccoon.tsuji",
        label: "Raccoon",
        description: "The built-in raccoon primitive, arrayed and tinted.",
      },
      {
        file: "demo_object_primitives.tsuji",
        label: "Primitives",
        description: "Cylinder, cone and disc merged into one object.",
      },
      {
        file: "demo_object_text.tsuji",
        label: "3D Text",
        description: "A frame-driven reveal: length, trim, random and case chained onto a Text object.",
      },
      {
        file: "demo_text_animator.tsuji",
        label: "Kinetic Text Animator",
        description: "Range Selector per-character animation with wave offset, 3D typography, and custom deltas.",
      },
      {
        file: "demo_object_explosion.tsuji",
        label: "Explosion",
        description: "Three fireballs on a loop: a noise sphere burning away from the inside out.",
      },
      {
        file: "demo_object_metaballs.tsuji",
        label: "Metaballs",
        description: "Five wandering centres meshed as one gooey surface that fuses and splits.",
      },
      {
        file: "demo_object_metaballs_shapes.tsuji",
        label: "Metaballs — Ellipsoids & Capsules",
        description: "Stretched spheres fused as coloured ellipsoids (Instance Shape), bitten by a wandering sphere on Carve (Geometry), and a helix turned into a chain of capsules (Curve → To Points → Segments).",
      },
      {
        file: "demo_object_metaballs_particles.tsuji",
        label: "Metaballs — Particle Liquid",
        description: "A particle fountain meshed as one liquid surface: Particle Simulate → Particles to Points → Metaballs.",
      },
      {
        file: "demo_object_metaballs_volumes.tsuji",
        label: "Metaballs — Everything Melts",
        description: "Objects as Volumes: a word, its plinth and a cone each become a metaball of their own shape, rounded by Softness. An orbiting sphere melts through them and a box on Carve cuts its shape out as it passes.",
      },
      {
        file: "demo_object_metaballs_fields.tsuji",
        label: "Metaballs — Blob Fields",
        description: "A figure composed from Blob Fields: a body (Points), a ring around it (Polyline from a circle) and eyes subtracted from the head (Combine → Subtract).",
      },
      {
        file: "demo_object_empty_lookat.tsuji",
        label: "Empty & Look At",
        description: "A cone aiming at an orbiting Empty.",
      },
    ],
  },
  {
    title: "Parametric Modeling",
    demos: [
      {
        file: "demo_parametric_select_extrude.tsuji",
        label: "Select → Extrude → Material",
        description: "A Select node writes a 'top' face group; Extrude grows it in five turning passes and writes extrude_top / extrude_side; Material by Group colours the tips; the Spreadsheet shows the groups per face.",
      },
      {
        file: "demo_parametric_soft_displace.tsuji",
        label: "Soft Selection & Displace",
        description: "Select Distance writes a falloff weight; Displace pushes the bump by it, Smooth relaxes it, Attribute Visualize paints the weight.",
      },
      {
        file: "demo_parametric_sdf_lsystem.tsuji",
        label: "SDF Blend & L-System",
        description: "A sphere and a box blended as signed distance fields and meshed back; a bush grown by an L-system.",
      },
      {
        file: "demo_parametric_sdf_sculpt.tsuji",
        label: "SDF Sculpt (analytic CSG)",
        description: "A mushroom sculpted from exact SDF shapes: the cap's underside carved with a smooth subtract, then stem and spots melted on with a smooth union, colours blending across the seams — raymarched exactly on the GPU, no mesh.",
      },
      {
        file: "demo_parametric_sdf_domains.tsuji",
        label: "SDF Domains (twist, repeat, shell…)",
        description: "Space bent around exact SDF shapes: a twisted bar, a mirrored column of repeated pearls, a rough hollow shell cut open, a bent plank, and a mesh box (through Mesh to SDF) melted into a sphere — all raymarched on the GPU.",
      },
      {
        file: "demo_parametric_city_blocks.tsuji",
        label: "City Blocks (For Each Piece)",
        description: "A plane cut into 49 lots; a Group in For Each Piece loop extrudes each lot to its own height and taper (Loop Info drives it); facades are divided, inset into windows, and a random 'lit' group glows at night.",
      },
      {
        file: "demo_parametric_twisted_tower.tsuji",
        label: "Twisted Tower (Repeat Loop)",
        description: "A Group in Repeat mode runs 96 times: Loop Info picks slab flare, slab, step back or a turning glazed storey. Select Measure finds the tall facades, Divide + Inset cut the windows.",
      },
      {
        file: "demo_parametric_eroded_valley.tsuji",
        label: "Eroded Valley & Road",
        description: "Attribute Expression carves a meandering valley from fbm, HeightField Erode weathers it; slope and altitude attributes pick rock, snow and sand groups; boulders are copied on random grassy points; a road is swept high above and dropped onto the ground with Ray / Project.",
      },
      {
        file: "demo_parametric_pierced_lamp.tsuji",
        label: "Pierced Lamp",
        description: "A cylinder reshaped into a vase by Attribute Expression; a noise Select (in local space, so it turns with the lamp) picks organic regions, Inset gives them a rim and Delete opens them; Solidify + Subdivide smooth the shell. The bulb inside throws the pattern on the walls.",
      },
      {
        file: "demo_parametric_geodesic_contagion.tsuji",
        label: "Geodesic Contagion",
        description: "Four shapes melted into one creature as distance fields; Geodesic Distance measures every point's way along the surface from a seed on the head. One Attribute Expression sweeps a front over it: buds (individually extruded faces) shoot out behind it and a glowing band rides on it.",
      },
    ],
  },
  {
    title: "Modifiers",
    demos: [
      {
        file: "demo_modifier_mesh_edit.tsuji",
        label: "Extrude & Delete",
        description: "Faces pushed out, and a shell opened then flipped.",
      },
      {
        file: "demo_modifier_edit_mesh.tsuji",
        label: "Edit Mesh",
        description: "A pedestal modelled by inset and extrude, creased so Subdivide keeps its plinth crisp, with a second material on the capital.",
      },
      {
        file: "demo_modifier_extrude_tree.tsuji",
        label: "Extrude Tree",
        description: "A tube's top ring extruded over and over, tilting and tapering — a tree from one node.",
      },
      {
        file: "demo_modifier_boolean.tsuji",
        label: "Boolean",
        description: "A sphere subtracted from a box.",
      },
      {
        file: "demo_modifier_weld.tsuji",
        label: "Weld",
        description: "The same box and sphere twice: unioned hard on the left, welded with a soft fillet on the right.",
      },
      {
        file: "demo_modifier_subdivide_shade.tsuji",
        label: "Subdivide & Shade",
        description: "Catmull-Clark subdivision then auto-smooth shading.",
      },
      {
        file: "demo_modifier_lattice.tsuji",
        label: "Lattice",
        description: "A cage twisting a box, driven by an oscillator.",
      },
      {
        file: "demo_modifier_clipping.tsuji",
        label: "Clip Box",
        description: "A sphere cut down to a box volume.",
      },
      {
        file: "demo_modifier_contour_scan.tsuji",
        label: "Contour Scan",
        description: "Radial BVH slicing and morphing between a sphere and a box, with outward bulge wave (inspired by Makio64).",
      },
      {
        file: "demo_modifier_appear.tsuji",
        label: "Appear",
        description: "Five shapes pop in one after another — scale with overshoot, a little rise and a fade — then pop back out, from one keyframed Progress.",
      },
    ],
  },
  {
    title: "Transform & Structure",
    demos: [
      {
        file: "demo_transform_matrix.tsuji",
        label: "Parent & Matrix Mix",
        description: "A moon inheriting a planet's orbit, blended with a tilted one.",
      },
      {
        file: "demo_rotation_wheels.tsuji",
        label: "Spinning Wheels",
        description: "Two wheels made the Blender way: tipped, then Apply Rotation & Scale, then Time into Rotation X — they spin on their own axles, and the front one steers on Rotation Y (press Play).",
      },
      {
        file: "demo_math_vectors.tsuji",
        label: "Vector Math",
        description: "Compose, add and decompose a position vector.",
      },
      {
        file: "demo_transform_basics.tsuji",
        label: "Transform Geometry",
        description: "Position, rotate and scale one object.",
      },
      {
        file: "demo_structure_array.tsuji",
        label: "Array Grid",
        description: "Repeat one object into a grid.",
      },
      {
        file: "demo_structure_hexaworld.tsuji",
        label: "Hexaworld",
        description: "Hex Grid + Sample Texture -> Set Instance Transform.",
      },
    ],
  },
  {
    title: "Time & Animation",
    demos: [
      {
        file: "demo_trail.tsuji",
        label: "Orbit Trails",
        description: "Planet and moon each leaving a tube along their path.",
      },
      {
        file: "demo_math_spring.tsuji",
        label: "Spring",
        description: "A square wave damped into overshoot and settle.",
      },
      {
        file: "demo_points_influence_spring.tsuji",
        label: "Raccoon Spring (Points Influence)",
        description: "Ears and tail painted in Points Influence trail behind a wiggling raccoon through Spring Vector.",
      },
      {
        file: "demo_time_remap.tsuji",
        label: "Time Remap",
        description: "A looping remap of the clock driving rotation.",
      },
      {
        file: "demo_math_wiggle.tsuji",
        label: "Wiggle",
        description: "Layered noise on position, rotation and scale.",
      },
      {
        file: "demo_time_spin.tsuji",
        label: "Continuous Spin",
        description: "Time -> Value Math drives a steady rotation.",
      },
      {
        file: "demo_time_oscillator_bob.tsuji",
        label: "Oscillator Bob",
        description: "Oscillator drives a back-and-forth bob.",
      },
      {
        file: "demo_squash_stretch_bounce.tsuji",
        label: "Squash & Stretch",
        description: "A bobbing ball squashes and stretches with its own velocity.",
      },
      {
        file: "demo_delay.tsuji",
        label: "Matrix Delay",
        description: "A transform buffer delaying motion into echoes and trails.",
      },
    ],
  },
  {
    title: "List & Instancing",
    demos: [
      {
        file: "demo_list_basics.tsuji",
        label: "List Basics",
        description: "Generate, slice, length and get-item on one list.",
      },
      {
        file: "demo_list_vectors.tsuji",
        label: "Vector Lists",
        description: "Combine three number lists into vectors and back.",
      },
      {
        file: "demo_instancing_tools.tsuji",
        label: "Instancing Tools",
        description: "Get one instance, and read every instance position.",
      },
      {
        file: "demo_math_random.tsuji",
        label: "Random Field",
        description: "A random list driving each tower's height and colour.",
      },
      {
        file: "demo_list_instance_color.tsuji",
        label: "Color Palette per Instance",
        description: "Array + Color Palette List -> Set Instance Color.",
      },
    ],
  },
  {
    title: "Curves",
    demos: [
      {
        file: "demo_dragonfly_wing.tsuji",
        label: "Dragonfly Wing (Voronoi 2D)",
        description:
          "A parametric dragonfly wing built with Voronoi patterns, folded into its natural pleats, then tested in a 2D wind tunnel: select the wind tunnel node and press Compute to see the airflow, pressure and lift.",
      },
      {
        file: "demo_curve_spine_koi.tsuji",
        label: "Spine Chain (Koi Pond)",
        description: "Flock steers, Spine Chain swims, Profiled Tubes gives them bodies: each koi trails its head and beats its tail harder as it speeds up, skinned with the Koi shape and Koi patches, leaving wakes in a Ripple Field and swimming around rocks the ripples bounce off, under lily pads that drift and tilt on the waves. Click to call them (and drop a ripple), s to scatter.",
      },
      {
        file: "demo_curve_follow_path.tsuji",
        label: "Follow Path",
        description: "A cone riding along a helix.",
      },
      {
        file: "demo_curve_deform.tsuji",
        label: "Curve Deform",
        description: "A cylinder bent along a wave curve.",
      },
      {
        file: "demo_curve_array.tsuji",
        label: "Curve Array",
        description: "One circle repeated into a stack of lines.",
      },
      {
        file: "demo_curve_primitive.tsuji",
        label: "Curve Primitive",
        description: "One node, a ready-made helix curve.",
      },
      {
        file: "demo_grease_pencil.tsuji",
        label: "Grease Pencil & Paint",
        description: "Hand-drawn strokes and painting directly onto 3D geometry.",
      },
      {
        file: "demo_claypencil.tsuji",
        label: "Clay Pencil",
        description: "Draw and it turns to clay: a Grease Pencil wired into Strokes to SDF. The body and head are closed outlines filled into solids (Clay Shape: Fill), the arms, legs and nose are tubes as thick as the pen pressed, the eye sockets and mouth are Carve strokes digging into the head, with pupils dropped back in. The hat is three rings with Clay Shape = Loft, skinned into a solid cone. Its three keyframes (0, 12, 24) hold the same strokes in the same order, so with Interpolate Keyframes on the frames between them morph: scrub and the arm rises, the clay follows. Select the drawing and pick Grab (hand icon) to pull points under a soft brush, or lasso strokes to switch their Clay role (Add / Carve, Tube / Fill).",
      },
    ],
  },
  {
    title: "Physics",
    demos: [
      {
        file: "demo_physics_ripples.tsuji",
        label: "Ripple Field",
        description: "A pool that ripples: click to drop a stone, rain falls on its own. Rings spread, cross and bounce off the edges.",
      },
      {
        file: "demo_physics_rolling.tsuji",
        label: "Rolling Cube",
        description: "A square prism tumbling as it rolls — rotation coupled to its bob.",
      },
      {
        file: "demo_physics_spawner.tsuji",
        label: "Spawner",
        description: "A cookie launcher: press b to fire from a fixed pool of bodies, r to reset.",
      },
      {
        file: "demo_physics_explosion.tsuji",
        label: "Explosion Impulse",
        description: "Press b: a fireball and a blast wave off one trigger, throwing a grid of crates.",
      },
      {
        file: "demo_physics_fracture.tsuji",
        label: "Fracture",
        description: "A ball shattered into shards with glowing cut faces — press b and Rapier scatters every piece.",
      },
      {
        file: "demo_physics_fracture_collision.tsuji",
        label: "Fracture on Impact",
        description: "A ball drops on a held sphere: the Collision node fires the blast and the Fracture pieces fly apart — no key needed. Reset puts everything back.",
      },
      {
        file: "demo_physics_scatter.tsuji",
        label: "Surface Scatter",
        description: "Sample points on a mesh, spawn objects on them.",
      },
      {
        file: "demo_physics_vehicle.tsuji",
        label: "Vehicle (Rapier)",
        description: "A raycast car driven with ZQSD: suspension, steering, brakes, and crates to scatter.",
      },
      {
        file: "demo_physics_rigidbody.tsuji",
        label: "Rigid Bodies (Rapier)",
        description: "A stack of crates and a ball on a ramp — six bodies from one Array and one Rigid Body node.",
      },
      {
        file: "demo_physics_constraints.tsuji",
        label: "Joints (Rapier)",
        description: "A motorised door, a piston on a rail, a crate on a spring and a hinged pendulum — four Constraint nodes on two Rigid Bodies.",
      },
      {
        file: "demo_physics_chain.tsuji",
        label: "Chain & Bridge",
        description: "A plank bridge that sags under falling balls, and a rope with a lantern swinging from a beam.",
      },
      {
        file: "demo_physics_character_rapier.tsuji",
        label: "Character on Rapier",
        description: "ZQSD and Space drive a capsule through a Rapier level: auto-step onto a kerb, a ramp, and crates it can shove.",
      },
      {
        file: "demo_physics_character.tsuji",
        label: "Capsule Character",
        description: "ZQSD and Space drive a kinematic capsule that walks the level, slides along walls and climbs a ramp.",
      },
      {
        file: "demo_physics_raycast.tsuji",
        label: "Raycast Hit Marker",
        description: "Raycast a sphere, place a marker at the hit point.",
      },
    ],
  },
  {
    title: "Lighting & Post-Processing",
    demos: [
      {
        file: "demo_lighting_probe.tsuji",
        label: "Light Probe",
        description: "Coloured walls bouncing onto a matte sphere.",
      },
      {
        file: "demo_post_kaleidoscope.tsuji",
        label: "Kaleidoscope",
        description: "Mirrored, pixelated and graded in one chain.",
      },
      {
        file: "demo_lighting_lights.tsuji",
        label: "Light Types",
        description: "Ambient, directional, spot and an orbiting point light.",
      },
      {
        file: "demo_post_stylize.tsuji",
        label: "Stylize Chain",
        description: "Vignette, RGB shift, grain and colour grading chained.",
      },
      {
        file: "demo_post_outline.tsuji",
        label: "Outline",
        description: "An outline pass tracing one object's edges.",
      },
      {
        file: "demo_lighting_environment.tsuji",
        label: "Environment Lighting",
        description: "Environment & HDRI feeding the Render node.",
      },
      {
        file: "demo_postprocess_bloom.tsuji",
        label: "Bloom",
        description: "An emissive sphere through the Bloom pass.",
      },
    ],
  },
  {
    title: "I/O",
    demos: [
      {
        file: "demo_logic_keyboard.tsuji",
        label: "Keyboard & Logic",
        description: "Space toggles a gate, swapping which object shows.",
      },
      {
        file: "demo_logic_compare.tsuji",
        label: "Compare & Envelope",
        description: "A rising edge firing an envelope and a pulse.",
      },
      {
        file: "demo_hud_text.tsuji",
        label: "HUD Text",
        description: "The clock formatted into a 2D overlay label.",
      },
      {
        file: "demo_sound_reactive.tsuji",
        label: "Sound Spectrum",
        description: "Mic spectrum driving a bar graph (enable the mic).",
      },
      {
        file: "demo_sound_lipsync_muppet.tsuji",
        label: "Lip Sync — Metaball Muppet",
        description:
          "Talk into the mic (allow it when asked): Lip Sync reads your mouth shapes live, and its Open / Wide / Round stretch a flattened sphere carving the mouth into a fuzzy metaball muppet, while Open lifts the head off the jaw.",
      },
      {
        file: "demo_sound_lipsync_morph.tsuji",
        label: "Lip Sync — Morph Targets",
        description:
          "Talk into the mic (allow it when asked): Lip Sync's 15 viseme weights drive the matching shape keys of a cartoon glTF head through Morph Targets, so its lips, teeth, tongue, jaw and brows mouth along with you.",
      },
      {
        file: "demo_io_move_input.tsuji",
        label: "Move Input",
        description: "A whole control scheme in one node: ZQSD, arrows and a gamepad stick driving an object. Four nodes end to end.",
      },
      {
        file: "demo_io_action_map.tsuji",
        label: "Action Map & Gamepad",
        description: "The custom path: two keys and a stick folded into one named axis, for bindings Move Input does not cover.",
      },
      {
        file: "demo_io_mouse_pointer.tsuji",
        label: "Mouse Pointer",
        description: "Mouse node's 3D point placing a marker.",
      },
      {
        file: "demo_mouse_disc.tsuji",
        label: "Mouse Disc",
        description: "A disc gliding over the ground at y=0, with a checker cube rolling after it (Mouse -> Rolling) and a bloom pass.",
      },
      {
        file: "demo_mouse_halo.tsuji",
        label: "Mouse Proximity Halo",
        description: "Distances -> gradient color + height bump around the pointer.",
      },
    ],
  },
  {
    title: "Dataviz",
    demos: [
      {
        file: "demo_chart_bar.tsuji",
        label: "Bar Chart",
        description: "Random values as bars, with a matching axis.",
      },
      {
        file: "demo_chart_pie.tsuji",
        label: "Pie Chart",
        description: "A donut chart coloured from a palette.",
      },
      {
        file: "demo_chart_scatter.tsuji",
        label: "Scatter Plot",
        description: "Three number lists as a 3D point scatter.",
      },
      {
        file: "demo_chart_line.tsuji",
        label: "Line Graph",
        description: "A smoothed line graph with points.",
      },
      {
        file: "demo_points_roundtrip.tsuji",
        label: "Mesh to Points",
        description: "A mesh turned into points, wiggled, and rebuilt.",
      },
    ],
  },
  {
    title: "Particles",
    demos: [
      {
        file: "demo_particles_basic.tsuji",
        label: "Particles",
        description: "Emitter, simulation and point rendering.",
      },
      {
        file: "demo_particles_surface.tsuji",
        label: "Surface Emitter",
        description: "Particles off a mesh, pulled by a vortex, hitting a ground.",
      },
      {
        file: "demo_particles_flock.tsuji",
        label: "Flock (Koi Pond)",
        description: "A school of self-steering koi after Nagomi: they wander, keep together and drift in depth. Click the pond to call them, press s to scatter.",
      },
      {
        file: "demo_particles_trails.tsuji",
        label: "Trails & Web",
        description: "Particle history as trails, plus nearby-point links.",
      },
      {
        file: "demo_physics_fire_sim.tsuji",
        label: "Volumetric Fire Simulation",
        description: "3D Navier-Stokes fluid simulation with blackbody raymarching.",
      },
      {
        file: "demo_physics_kasper_wing.tsuji",
        label: "Trapped Vortex Wing (Alsomitra, Kasper Notch)",
        description:
          "A parametric wing modelled on the Alsomitra macrocarpa seed, with a Kasper notch cut in the rear of its upper surface, flown in a 2D wind tunnel next to its smooth twin at 16°. The yellow loops show a vortex trapped in the notch, holding the separation vortex in place: lift and lift-to-drag rise by about 10 % (time-averaged, shown live). Change the angle, Reynolds number or notch and watch the gain move.",
      },
      {
        file: "demo_vegetation_tree_species.tsuji",
        label: "Tree Species",
        description: "The eight growth habits side by side: oak, clumped cherry, conifer, willow, birch, palm, bush and a bare winter tree.",
      },
      {
        file: "demo_vegetation_leaves.tsuji",
        label: "Leaves on a Terrain",
        description: "Grass and leaves standing on the same terrain mesh. Hold b to blow the leaves away.",
      },
      {
        file: "demo_vegetation_wind.tsuji",
        label: "Grass & Trees in the Wind",
        description: "One Wind Field driving grass and trees, plus an Interaction Map that flattens the grass in a moving object's wake.",
      },
    ],
  },
  {
    title: "Textures",
    demos: [
      {
        file: "demo_mask_roto.tsuji",
        label: "Roto Mask",
        description: "Select the Roto Mask node and draw on the picture: pen, ellipse, rectangle, freehand, with soft edges and Add / Subtract / Intersect / Difference.",
      },
      {
        file: "demo_texture_procedural.tsuji",
        label: "Procedural Textures",
        description: "Two patterns mixed, transformed, and used as a normal map.",
      },
      {
        file: "demo_texture_ring_distortion.tsuji",
        label: "Ring Distortion Type",
        description:
          "Compositor-style 2D chain: bold text blurred by a noise mask, cut by moving wave rings, then bloom, invert, B-Spline color ramp and film grain.",
      },
      {
        file: "demo_texture_halftone.tsuji",
        label: "Halftone Glyph",
        description:
          "A heavily blurred letter turned into a regular dot screen: Voronoi distance vs. a Map Range radius with noisy max, colored through a B-Spline ramp.",
      },
      {
        file: "demo_texture_volume_clouds.tsuji",
        label: "Volume Clouds",
        description:
          "Raymarched cumulus built from tileable 3D noise (Perlin-Worley shape, Worley erosion) drifting in the wind, lit by a wired sun. Press Play; the 2D view shows a tileable noise looping every 10 s.",
      },
      {
        file: "demo_texture_to_geometry.tsuji",
        label: "Texture to Geometry",
        description: "A texture's pixels spawning objects.",
      },
      {
        file: "demo_texture_stylized_water.tsuji",
        label: "Stylized Water",
        description: "A lake reading the terrain's heightmap: shore foam, depth gradient, ripples and rain.",
      },
      {
        file: "demo_texture_decal_wall.tsuji",
        label: "Decal Wall",
        description: "One graffiti painted across 27 separate cubes — the wall opens and the picture tears apart.",
      },
      {
        file: "demo_material_worn.tsuji",
        label: "Worn: Aging & Knocks",
        description:
          "Press Play: a painted pedestal, a bronze raccoon and mossy steps weather from new to ancient and back (Age on a loop), while crates tumbling down the stairs chip wherever they are knocked.",
      },
    ],
  },
  {
    title: "Math & Color",
    demos: [
      {
        file: "demo_math_ramp_color.tsuji",
        label: "Value to Colour",
        description: "An oscillator remapped and clamped into a colour mix.",
      },
      {
        file: "demo_math_proximity.tsuji",
        label: "Proximity",
        description: "A moving probe colouring the grid cells nearest it.",
      },
    ],
  },
  {
    title: "Rig / IK",
    demos: [
      {
        file: "demo_rig_ik.tsuji",
        label: "FABRIK Skeletons",
        description: "A posed human, and a polypede walking circles around it (press Play).",
      },
      {
        file: "demo_rig_human_reach.tsuji",
        label: "Human Reach",
        description: "Hands chase two orbiting targets while the pelvis bobs; feet stay planted.",
      },
      {
        file: "demo_rig_insect_path.tsuji",
        label: "Insect on a Path",
        description: "A hexapod walking a heart-shaped path with Follow Path (press Play).",
      },
      {
        file: "demo_rig_biped_walk.tsuji",
        label: "Biped Walk",
        description: "A human walking an elliptical path: stepping feet, swinging arms, bobbing hips (press Play).",
      },
      {
        file: "demo_rig_biped_dance.tsuji",
        label: "Biped Dance",
        description:
          "A dancer step-touching at 112 BPM, throwing in a cheer and a wave (mirrored the second time) on the beat — the poses carry only the arms, so the feet keep stepping (press Play). Select Biped Dance: click the beat grid to drop a pose, drag to hold it, shift-click to mirror; Tap the tempo.",
      },
      {
        file: "demo_rig_biped_dance_live.tsuji",
        label: "Biped Dance Live",
        description:
          "Play the dancer from the keyboard while it bounces at 120 BPM (press Play): hold J to cheer, K to wave, add Shift to mirror. Enable the Microphone node and the bass kicks make it crouch. Select Biped Dance and press ● Rec to put what you play on the beat grid.",
      },
      {
        file: "demo_rig_biped_route.tsuji",
        label: "Biped Route",
        description:
          "A walker on a route drawn in the viewport: it sets off, breaks into a run, slows into a stop to wave, walks on and ends cheering — the timing worked out from the route (press Play, or scrub). Select Biped Motion: drag the white balls to reshape the route, the coloured ones to slide a mark; the Route panel adds marks where the walker is at the current frame.",
      },
      {
        file: "demo_rig_skeleton.tsuji",
        label: "Build Your Own Rig",
        description: "A Skeleton of four joints skinned to a tube: select the Skeleton and drag, extrude (E) or delete (D) joints; select the Skin and click a joint ball to tune its influence.",
      },
      {
        file: "demo_rig_skin_graph.tsuji",
        label: "Skin Graph T-rex",
        description: "A cute T-rex modelled as joints with radii (Skin Graph, Cute T-rex template), mirrored across X. Select it and drag the joints to reshape it: S, Alt + wheel or a ring drag sets a radius, Cmd-click extrudes, double-click on a bone inserts.",
      },
      {
        file: "demo_rig_character_timeline.tsuji",
        label: "Character in Sequences",
        description:
          "Waiting, walking and waving: three sequences of one Timeline, keyed on a Human Skeleton that a Skin dresses, each fading into the next. Press Play: ↑ or Z walks, ← → turn, E waves. Double-click the pink folder to see the bands, watch them with ▶, and drag the skeleton's hands and feet to change a pose.",
      },
      {
        file: "demo_rig_skin.tsuji",
        label: "Skinned Biped",
        description: "A procedural body bound to the walking skeleton by Skin: the mesh bends at elbows and knees as the rig moves (press Play).",
      },
      {
        file: "demo_rig_motionbricks.tsuji",
        label: "MotionBricks Walk",
        description: "The same skinned body, walked by NVIDIA MotionBricks: press Play and click the ground, or steer with WASD / arrows (Shift runs, Space jumps while moving, a gamepad stick works too), and the model generates every step in the browser, then breathes and shifts its weight while it waits. The SOMA human drives the Human Skeleton through its controls. First run: npm run pack:motionbricks-soma (once, ~190 MB, then cached).",
      },
    ],
  },
  {
    title: "Painting (p5.brush)",
    demos: [
      {
        file: "demo_p5_brush_watercolor.tsuji",
        label: "Watercolor Landscape",
        description:
          "p5.brush media in Grease Pencil: a static watercolor landscape with charcoal ridges and 2B reeds, pastel birds flying on keyframes with a boil shimmer, and in the 2D view a Brush Canvas star breathing on an oscillator — wet wash, charcoal outline, hatching, hand wiggle. Press Play.",
      },
      {
        file: "demo_calligraphy_tsuji.tsuji",
        label: "Calligraphy — 辻",
        description:
          "辻 (tsuji) written stroke by stroke in Japanese stroke order: a Grease Pencil drawing revealed by Write On and painted in Brush Canvas with the sumi ink brush (毛笔), a dilute ink wash rising under each finished stroke (Stroke Outline, Stroke Style). Hide the Paper plane to redraw the strokes with a tablet. Press Play. Stroke data: KanjiVG © Ulrich Apel, CC BY-SA 3.0.",
      },
    ],
  },
  {
    title: "Math",
    demos: [
      {
        file: "demo_math_derivative.tsuji",
        label: "Derivative as Slope (2D)",
        description: "Axes, a function drawn with Function Curve, its tangent sliding along it and the slope read live — all paced by one Sequence. Scrub the timeline or press Play.",
      },
      {
        file: "demo_math_integral.tsuji",
        label: "Integral as Area (2D)",
        description: "The area under a curve fills as its upper bound slides (Function Curve's Fill and Area), then Riemann rectangles double from 1 to 64 and their sum closes in on it — lists, Expression and Instance on Points, paced by one Sequence.",
      },
      {
        file: "demo_math_surface.tsuji",
        label: "Surface z = f(x, y) (3D)",
        description: "3D axes, z up; z = (x² + a·y²)/4 unrolls row by row, then a bowl bends into a saddle as a Sequence step takes a from 1 to −1, its value shown live in LaTeX, the camera circling slowly.",
      },
      {
        file: "demo_math_taylor.tsuji",
        label: "Taylor Series of sin x (2D)",
        description: "sin x on π-ticked axes, then its Taylor polynomial gains one term every two seconds (orders 1 to 13) and hugs the curve further out each time; the order and the error at x = π read live in LaTeX — one Function Curve whose terms fade in through a Sequence step, plus Expression.",
      },
      {
        file: "demo_math_trigonometry.tsuji",
        label: "Sine as the Height of a Turning Point (2D)",
        description: "A wheel turns once; its gondola's height (sin θ, blue) and its shadow on the floor (cos θ, red) stand out as segments, and the height unrolls along θ into the sine curve. θ, sin θ and cos θ read live in LaTeX — Function Curves in parametric mode, Expression and one Sequence.",
      },
      {
        file: "demo_math_ode2.tsuji",
        label: "Damped Springs: x'' + 2ζω₀x' + ω₀²x = 0 (2D)",
        description: "Three masses released from the same height on springs with ζ = 0.15, 1 and 2.5; each draws its motion on paper scrolling past, so under-damped, critical and over-damped read side by side. One Expression formula holds the exact solution for all three regimes.",
      },
    ],
  },
  {
    title: "Music",
    demos: [
      {
        file: "demo_music_stockholm85.tsuji",
        label: "Stockholm85",
        description: "Swedish Acid Techno meets 1985 electro-funk at 130 BPM with a 22% 16th-note swing in E Dorian: a squelching mono TB-303 wavetable acid line with live LFO filter/wavetable morphing and slides, syncopated slap-sub bass, crisp SLOOP Clavinet stabs, soulful DX Rhodes chords, a C64 SID PWM funk arpeggio, generative Solar Wind granular sweeps, and swinging 909-style drums structured across 32 bars by Sections — press Play.",
      },
      {
        file: "demo_music_latent_bloom.tsuji",
        label: "Latent Bloom",
        description: "An evocative cinematic electronica piece composed in F# minor at 90 BPM, marrying pure generative granular synthesis and morphing wavetables: an abyssal stochastic grain cloud with chirp pulses, a tectonic Reese sub-bass with analog drive, a formant vowel pad, crystalline FM bell arpeggios, a high Game Boy melody, and Euclidean downtempo drums pulsing a central 3D core — press Play.",
      },
      {
        file: "demo_music_brume.tsuji",
        label: "Brume",
        description: "A mostly procedural track: only the chords and the kick and snare are written. A mutating shift-register lead, a Markov music box, Euclidean hats and chord-following arps and bass do the rest. To keep it from sounding mechanical, 27 Texture → Value nodes read three noise textures (perlin glides, voronoi holds then jumps, turbulence jitters), each looping over 2 to 20 bars, and drive hat density, lead mutation and ornaments, arp range and note length, bass staccato, pad and filter brightness. Deterministic, yet it never quite repeats — press Play.",
      },
      {
        file: "demo_music_pocket_star.tsuji",
        label: "Pocket Star",
        description: "A soft, melodic chiptune on Game Boy channels: two written tunes, and around them broken chords on the wave channel, a round bass, counter-melodies by counterpoint, a soft chip echo, a bridge tune improvised by a Markov chain that learned both themes, and a gentle DMG kit on Euclidean rhythms — press Play.",
      },
      {
        file: "demo_music_yaolanyao_arrangement.tsuji",
        label: "Yáolán Yáo",
        description: "摇篮谣, a Chinese lullaby, converted from a two-hand piano MIDI and arranged by the music nodes: its harmony as one Progression (with the modal bridge, bVI bII bV) voice-led into a glass pad, a bowed bass and a harp; a kalimba counter-melody by Counterpoint; a celesta echoing the tune; bells on the bridge, a whispered shaker — brought in and out by Sections, so the piano stays in front — press Play.",
      },
      {
        file: "demo_music_kawa_quest.tsuji",
        label: "KAWA QUEST",
        description: "The demo song of the KAWA tracker for the FM-1, by Omnipotard (GPL-3.0): overworld, dungeon, boss, victory — 52 s on six tracks.",
      },
      {
        file: "demo_music_dub_dancer.tsuji",
        label: "Dub Dancer",
        description: "The music drives the scene: a dancer swaying on the Clock's tempo, waving with the sirens and cheering for the melodica, stage lights and orbs struck by the drums, the skank and the bass, a camera circling — press Play.",
      },
      {
        file: "demo_music_algorithms.tsuji",
        label: "Algorithms",
        description: "Music made by rules: a Tonnetz Walk's chords and bass in just intonation, a Shift Register melody ornamented and snapped to A minor pentatonic with a Chip Echo on a second Game Boy channel, and Euclidean drums in 3/8, 2/16 and 5/7 — press Play.",
      },
      {
        file: "demo_music_composer.tsuji",
        label: "Composer",
        description: "A song written by rules: Roman numerals voice-led into keys and bass, a melody read off the curve on screen and sequenced down the scale, a Markov counter-melody that learned it, Euclidean drums — press Play.",
      },
      {
        file: "demo_music_studies.tsuji",
        label: "Studies",
        description: "Three studies at once: a twelve-note line phasing against itself a step at a time, a second-species counterpoint written over a cantus firmus, and voice-led chords in adaptive 7-limit just intonation — press Play.",
      },
      {
        file: "demo_music_symphony.tsuji",
        label: "Symphony",
        description: "A chip symphony in D minor, in four movements, every part made by a rule and brought in and out by Sections: I a Tonnetz nocturne in just intonation, arpeggiated with an echo; II a chorale with an ornamented theme, then a fugato in second-species counterpoint; III a Euclidean scherzo with a shift register in Pythagorean tuning and a Markov chain that learned the themes; IV the theme augmented over phasing pulses and a descant drawn from a curve, ending on a Picardy third. A Music Viewer draws it all as light over the 3D view (full screen from its button, or filmed with the song from Share › Export Video › Music Viewer) — press Play.",
      },
    ],
  },
  {
    title: "Showcases",
    demos: [
      {
        file: "demo_shan_shui.tsuji",
        label: "Shan Shui (endless scroll)",
        description:
          "A Chinese landscape handscroll after LingDong-'s shan-shui-inf: Ridge Layers mountains filled, outlined and hatched with Ink Stroke, trees scattered on ridges and slopes with Scatter on Curves and Instance on Points, rippled water and pale distant ranges — on a loop that pans one seamless period (press Play).",
      },
      {
        file: "spawn.tsuji",
        label: "Spawn on Surface",
        description: "Scatter objects across a surface.",
      },
      {
        file: "demo_raycast.tsuji",
        label: "Ray Burst",
        description: "A field of rays hitting a target mesh.",
      },
      {
        file: "demo_stagger_wave.tsuji",
        label: "Stagger Wave",
        description: "A staggered rise/pop/spin animation across a grid.",
      },
      {
        file: "demo_spiderweb.tsuji",
        label: "Spiderweb",
        description: "A larger, multi-system composition.",
      },
    ],
  },
];
