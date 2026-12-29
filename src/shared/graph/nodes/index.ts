import { TELEPORT_NODE } from "./teleport";
import { LINE_NODE } from "./linePrimitive";
import { withDescription } from "./nodeDescriptions";
import { withKeywords } from "./nodeKeywords";
import { legacyObjectEffect, screenOrObjectEffect } from "./effectTarget";
import { createRegistry } from "../types";
import { addPoseSockets } from "../poseSockets";
import { CAMERA_FLY_TO_NODE, CAMERA_NODE } from "./camera";
import { GRID_NODE } from "./grid";
import { ROOM_CORNER_NODE } from "./roomCorner";
import { DECOMPOSE_MATRIX_NODE, LOOK_AT_NODE, MATRIX_DELAY_NODE, MATRIX_TRANSFORM_NODE, PARENT_NODE, PIVOT_TRANSFORM_NODE, TRANSFORM_NODE, TRANSFORM_VECTOR_NODE } from "./transform";
import { CLAMP_NODE, MAP_RANGE_NODE, VALUE_CONSTANT_NODE, VALUE_MATH_NODE } from "./valueMath";
import { MERGE_NODE } from "./merge";
import { LOCK_NODE } from "./lock";
import { OBJECT_BAR_GRAPH_NODE, OBJECT_BOX_NODE, OBJECT_CONE_NODE, OBJECT_CYLINDER_NODE, OBJECT_DISC_NODE, OBJECT_EMPTY_NODE, OBJECT_PLANE_NODE, OBJECT_POLYGON_NODE, OBJECT_SPHERE_NODE, OBJECT_TEXT_NODE } from "./object";
import { TERRAIN_NODE } from "./terrain";
import { SCULPT_NODE } from "./sculpt";
import { EDIT_MESH_POINTS_NODE } from "./editMeshPoints";
import { CHART_AXIS_NODE, LINE_GRAPH_NODE, PIE_CHART_NODE, POINT_CLOUD_NODE, SCATTER_PLOT_NODE } from "./chart";
import { CANVAS_GOTO_NODE } from "./canvas";
import { RENDER_NODE } from "./render";
import { ORBIT_CAMERA_NODE } from "./orbitCamera";
import { TEXTURE_CAMERA_NODE } from "./textureCamera";
import { VIEW2D_NODE } from "./view2d";
import { FRAME_NODE, TIME_NODE } from "./time";
import { MARKER_NODE } from "./marker";
import { VECTOR_COMPOSE_NODE, VECTOR_DECOMPOSE_NODE, VECTOR_MATH_NODE } from "./vector";
import { DISTANCE_NODE, DISTANCES_NODE, PROXIMITY_OBJECT_NODE } from "./distance";
import { BOOLEAN_LOGIC_NODE, COMPARE_NODE, GATE_NODE, LOGIC_BRIDGE_NODE, TOGGLE_NODE, TRIGGER_NODE } from "./logic";
import { ENVELOPE_NODE, OSCILLATOR_NODE, PULSE_NODE } from "./oscillator";
import { COLOR_COMPOSE_NODE, COLOR_CONSTANT_NODE, COLOR_DECOMPOSE_NODE, COLOR_MATH_NODE } from "./color";
import { COLOR_TO_VECTOR_NODE, VALUE_TO_COLOR_NODE, VALUE_TO_TEXT_NODE, VALUE_TO_VECTOR_NODE, VECTOR_TO_COLOR_NODE } from "./converter";
import { CSV_READER_NODE } from "./csv";
import { COLOR_PALETTE_LIST_NODE, COMBINE_VECTOR_LISTS_NODE, DISTANCE_GRADIENT_LIST_NODE, GENERATE_LIST_NODE, GET_LIST_ITEM_NODE, GRADIENT_LIST_NODE, LIST_COMBINE_MATH_NODE, LIST_HISTOGRAM_NODE, LIST_LENGTH_NODE, LIST_MAP_RANGE_NODE, LIST_MATH_NODE, LIST_STATISTICS_NODE, RANDOM_SAMPLE_LIST_NODE, SLICE_LIST_NODE, SPLIT_VECTOR_LIST_NODE } from "./list";
import { INSPECTOR_NODE } from "./inspector";
import { AUDIO_PEAK_DETECTOR_NODE, AUDIO_PLAYER_NODE, AUDIO_SPECTRUM_NODE, AUDIO_SYNTH_NODE, MICROPHONE_INPUT_NODE } from "./sound";
import { LIPSYNC_NODE, MORPH_TARGETS_NODE } from "./lipsync";
import { MAKE_MORPH_TARGETS_NODE } from "./makeMorphTargets";
import {
  MUSIC_ARP_NODE,
  MUSIC_CLOCK_NODE,
  MUSIC_ORDER_NODE,
  MUSIC_DRUM_KIT_NODE,
  MUSIC_FM_VOICE_NODE,
  MUSIC_GAMEBOY_NODE,
  MUSIC_SID_NODE,
  MUSIC_WAVETABLE_NODE,
  MUSIC_GRANULAR_NODE,
  MUSIC_NOTE_PROBE_NODE,
  MUSIC_OUT_NODE,
  MUSIC_PATTERN_NODE,
} from "./music";
import { MUSIC_ALGO_NODES } from "./musicAlgo";
import { withParamInputs } from "./paramInputs";
import { MUSIC_VIEWER_NODE } from "./musicViewer";
import { MIXING_CONSOLE_NODE } from "./mixingConsole";
import { RANDOM_LIST_NODE, RANDOM_MATRIX_NODE, RANDOM_VALUE_NODE, RANDOM_VECTOR_NODE } from "./random";
import { KEYBOARD_NODE } from "./keyboard";
import { VIRTUAL_INTERFACE_NODE } from "./virtualInterface";
import { GAME_WORLD_NODES } from "./gameWorld";
import { GAME_FX_NODES } from "./gameFx";
import { GAME_ACTOR_NODES } from "./gameActors";
import { BEHAVIOR_NODE } from "./gameBehavior";
import { GAME_PLAY_NODES } from "./gamePlay";
import { PLAYER_NODE } from "./gamePlayer";
import { THING_NODE } from "./gameThing";
import { GAME_STORY_NODES } from "./gameStory";
import { COUNTER_NODE, TRIGGER_ZONE_NODE } from "./trigger";
import { ATTACH_NODE } from "./attach";
import { SNAP_TO_SURFACE_NODE } from "./snapToSurface";
import { GAME_SOUND_NODES } from "./gameSound";
import { GAME_TILE_NODES } from "./gameTiles";
import { MOUSE_NODE } from "./mouse";
import { CLICK_NODE } from "./click";
import { ARRAY_NODE } from "./array";
import { INSTANCE_POSITIONS_NODE } from "./instancePositions";
import { LIST_GROUP_NODE } from "./listGroup";
import { SPAWN_NODE } from "./spawn";
import { REROUTE_NODE } from "./reroute";
import { CANVAS_FRAME_NODE } from "./frame";
import { GROUP_INPUT_NODE, GROUP_NODE, GROUP_OUTPUT_NODE, PLAYER_GROUP_NODE, TIMELINE_NODE } from "./group";
import { GET_VARIABLE_NODE, SET_VARIABLE_NODE } from "./variable";
import { GEOMETRY_TRANSFORM_NODE, GET_INSTANCE_NODE, INSTANCES_TO_LIST_NODE, SET_INSTANCE_COLOR_NODE, SET_INSTANCE_TRANSFORM_NODE } from "./instance";
import { LIGHT_AMBIENT_NODE, LIGHT_DIRECTIONAL_NODE, LIGHT_POINT_NODE, LIGHT_SPOT_NODE } from "./light";
import { ENVIRONMENT_NODE } from "./environment";
import { OBJECT_OBJ_NODE } from "./objLoader";
import { OBJECT_GLTF_NODE } from "./gltfLoader";
import { OBJECT_FBX_NODE } from "./fbxLoader";
import { OBJECT_PLY_NODE } from "./plyLoader";
import { OBJECT_FROZEN_NODE } from "./frozenGeometry";
import { OBJECT_RACCOON_NODE } from "./raccoon";
import { TEXTURE_BLOOM_NODE, TEXTURE_BLUR_NODE, TEXTURE_COLOR_RAMP_NODE, TEXTURE_FILM_GRAIN_NODE, TEXTURE_NOISE_NODE, TEXTURE_VORONOI_NODE, TEXTURE_WAVE_NODE, TEXTURE_COMBINE_RGB_NODE, TEXTURE_HUE_SAT_VAL_NODE, TEXTURE_IMAGE_NODE, TEXTURE_INVERT_NODE, TEXTURE_LEVELS_NODE, TEXTURE_MAP_RANGE_NODE, TEXTURE_MASK_NODE, TEXTURE_APPLY_MASK_NODE, TEXTURE_MATH_NODE, TEXTURE_MIX_NODE, TEXTURE_PIXEL_SPAWNER_NODE, TEXTURE_PLANE_NODE, TEXTURE_PROCEDURAL_NODE, TEXTURE_RGB_CURVES_NODE, TEXTURE_SEPARATE_RGB_NODE, TEXTURE_THRESHOLD_NODE, TEXTURE_TO_NORMAL_NODE, TEXTURE_TO_ROUGHNESS_NODE, TEXTURE_TRANSFORM_NODE } from "./texture";
import { TEXTURE_PAINT_NODE } from "./texturePaint";
import { AI_TEXTURE_NODE } from "./aiTexture";
import { BRUSH_CANVAS_NODE } from "./brushCanvas";
import { TEXTURE_MIX_PAINT_NODE } from "./textureMixPaint";
import { TEXTURE_HEIGHT_SLOPE_MIX_NODE } from "./textureHeightSlopeMix";
import { PARTICLE_EMITTER_FROM_POINTS_NODE, PARTICLE_EMITTER_FROM_SURFACE_NODE, PARTICLE_EMITTER_NODE, PARTICLE_RENDER_NODE, PARTICLE_SIMULATE_NODE, POINTS_TO_PARTICLES_NODE } from "./particles";
import { GEOMETRY_TO_POINTS_NODE } from "./geometryToPoints";
import { PARTICLES_TO_POINTS_NODE } from "./particlesToPoints";
import { PARTICLE_RENDER_INSTANCES_NODE } from "./particleInstances";
import { FORCE_FIELD_NODE } from "./forceField";
import { FLOCK_NODE } from "./flock";
import { SPINE_CHAIN_NODE } from "./spineChain";
import { PROFILED_TUBES_NODE } from "./profiledTubes";
import { RIPPLE_FIELD_NODE } from "./rippleField";
import { DRIFT_NODE } from "./drift";
import { EXPRESSION_NODE } from "./expression";
import { AXES_NODE } from "./axes";
import { FUNCTION_CURVE_NODE } from "./functionCurve";
import { FUNCTION_SURFACE_NODE } from "./functionSurface";
import { SEQUENCE_NODE } from "./sequence";
import { LATEX_NODE } from "./latex";
import { GROUND_NODE } from "./ground";
import { CAPTURE_TRAILS_NODE } from "./particleTrails";
import {
  TEXT_CASE_NODE,
  TEXT_COMPARE_NODE,
  TEXT_CONCAT_NODE,
  TEXT_CONSTANT_NODE,
  TEXT_LENGTH_NODE,
  TEXT_RANDOM_NODE,
  TEXT_REPLACE_NODE,
  TEXT_SPLIT_NODE,
  TEXT_SUBSTRING_NODE,
  TEXT_TRIM_NODE,
} from "./text";
import {
  TEXT_ANIMATOR_NODE,
  TEXT_DECOMPOSE_NODE,
  TEXT_RANGE_SELECTOR_NODE,
  CURVE_TEXT_ON_PATH_NODE,
} from "./kineticText";
import {
  POSTPROCESS_AMBIENT_OCCLUSION_NODE,
  POSTPROCESS_ANTIALIAS_NODE,
  POSTPROCESS_BLOOM_NODE,
  POSTPROCESS_COLOR_CORRECTION_NODE,
  POSTPROCESS_DOF_NODE,
  POSTPROCESS_FILM_GRAIN_NODE,
  POSTPROCESS_GLITCH_NODE,
  POSTPROCESS_KALEIDOSCOPE_NODE,
  POSTPROCESS_OUTLINE_NODE,
  POSTPROCESS_PIXELATE_NODE,
  POSTPROCESS_RGB_SHIFT_NODE,
  POSTPROCESS_VIGNETTE_NODE,
  POSTPROCESS_FOG_NODE,
} from "./postprocessing";
import {
  POSTPROCESS_DRY_BRUSH_NODE,
  POSTPROCESS_DUOTONE_NODE,
  POSTPROCESS_FILM_TEXTURE_NODE,
  POSTPROCESS_HALFTONE_NODE,
  POSTPROCESS_SUPER8_NODE,
} from "./postprocessingFilm";
import {
  MODIFIER_DRY_BRUSH_NODE,
  MODIFIER_DUOTONE_NODE,
  MODIFIER_FILM_TEXTURE_NODE,
  MODIFIER_HALFTONE_NODE,
  MODIFIER_OUTLINE_NODE,
  MODIFIER_SUPER8_NODE,
} from "./modifiersFilm";

import { CURVE_ARRAY_NODE, CURVE_DEFORM_NODE, CURVE_FROM_POINTS_NODE, CURVE_PRIMITIVE_NODE, CURVE_TO_MESH_NODE, CURVES_TO_MESH_NODE, SAMPLE_CURVE_NODE } from "./curve";
import { CURVE_TO_LINE_NODE } from "./line";
import { CURVES_TO_LINES_NODE } from "./curvesToLines";
import { GREASE_PENCIL_NODE } from "./greasePencil";
import { PAINT_ON_GEOMETRY_NODE } from "./paintOnGeometry";
import { CURVES_FROM_POINT_LISTS_NODE } from "./curveFromPointLists";
import { CURVE_SUBDIVIDE_NODE } from "./curveSubdivide";
import { CURVE_TO_POINTS_NODE } from "./curveToPoints";
import { SCATTER_ON_CURVES_NODE, STRATA_HATCH_NODE } from "./strata";
import { RIDGE_LAYERS_NODE } from "./silhouetteLayers";
import { CURVE_FILL_NODE, INK_STROKE_NODE } from "./ink";
import { VORONOI_2D_NODE } from "./voronoi2d";
import { POISSON_DISK_2D_NODE } from "./poissonDisk2d";
import { HEIGHT_FROM_LINES_NODE } from "./heightFromLines";
import { WIND_TUNNEL_2D_NODE } from "./windTunnel2d";
import { INSTANCE_ON_POINTS_NODE } from "./instanceOnPoints";
import { WRITE_ON_NODE } from "./writeOn";
import { STROKE_OUTLINE_NODE, STROKE_STYLE_NODE } from "./strokePaint";
import { NOISE_PEAKS_NODE, SCATTER_AROUND_NODE } from "./noisePeaks";
import { CURVE_SHAPE_KEY_NODE, MESH_SHAPE_KEY_NODE } from "./shapeKey";
import { LATTICE_DEFORM_NODE } from "./lattice";
import { METABALLS_NODE } from "./metaballs";
import { METABALL_ATTRIBUTES_NODE } from "./metaballAttributes";
import { BLOB_FIELD_COMBINE_NODE, BLOB_FIELD_POINTS_NODE, BLOB_FIELD_POLYLINE_NODE } from "./blobField";
import { BOOLEAN_NODE } from "./boolean";
import { FRACTURE_NODE } from "./fracture";
import { COLLISION_NODE } from "./collision";
import { APPEAR_NODE } from "./appear";
import { CONTOUR_SCAN_NODE } from "./contourScan";
import { WELD_NODE } from "./weld";
import { SUBDIVIDE_NODE } from "./subdivide";
import { SOLIDIFY_NODE } from "./solidify";
import { SELECT_NODES } from "./selectNodes";
import { MODELING_NODES } from "./modelingNodes";
import { LOOP_INFO_NODE } from "./groupLoop";
import { MODELING_OPS_NODES } from "./modelingOps";
import { MODELING_ALGO_NODES } from "./modelingAlgos";
import { CURVE_OPS_NODES } from "./curveOps";
import { ATTRIBUTE_NODES } from "./attributeNodes";
import { SPREADSHEET_NODE } from "./spreadsheet";
import { VOLUME_NODES } from "./volumeNodes";
import { SDF_TREE_NODES } from "./sdfTreeNodes";
import { SDF_STACK_NODE } from "./sdfStack";
import { SKIN_GRAPH_NODE } from "./skinGraph";
import { STROKES_TO_SDF_NODE } from "./strokesToSdf";
import { SDF_DOMAIN_NODES } from "./sdfDomainNodes";
import { PROCEDURAL_NODES } from "./proceduralNodes";
import { EXTRUDE_MESH_NODE, DELETE_GEOMETRY_NODE, FACE_SELECTION_NODE } from "./meshEdit";
import { EDIT_MESH_NODE } from "./editMesh";
import { SHADE_NODE } from "./shade";
import { UV_UNWRAP_NODE } from "./uvUnwrap";
import { VISUAL_SLICE_NODE, CLIP_BOX_NODE } from "./visualSlice";
import { RIG_NODES } from "./rig";
import { RIG_BIPED_MOTION_NODE } from "./bipedMotion";
import { RIG_QUADRUPED_MOTION_NODE, RIG_QUADRUPED_NODE } from "./quadruped";
import { RIG_MOTIONBRICKS_NODE } from "./motionBricks";
import { RIG_BIPED_POSE_NODE } from "./bipedPose";
import { RIG_BIPED_DANCE_NODE } from "./bipedDance";
import { RIG_ANIMATION_CLIP_NODE } from "./animationClip";
import { SKIN_NODE } from "./skin";
import { RIG_SKELETON_NODE } from "./skeleton";
import { WIGGLE_NODE, WIGGLE_NUMBER_NODE, WIGGLE_VECTOR_NODE } from "./wiggle";
import { MATERIAL_NODE, MATERIAL_SHADOW_CATCHER_NODE } from "./material";
import { MATERIAL_WORN_NODE, MATERIAL_WORN_POINTS_NODE } from "./materialWorn";
import {
  MATERIAL_HOLOGRAM_NODE,
  MATERIAL_LIQUID_METAL_NODE,
  MATERIAL_CEL_SHADE_NODE,
  MATERIAL_IRIDESCENT_NODE,
  MATERIAL_WIREFRAME_PULSE_NODE,
} from "./materialShaders";
import {
  MATERIAL_THERMAL_NODE,
  MATERIAL_XRAY_NODE,
  MATERIAL_ENERGY_SHIELD_NODE,
  MATERIAL_STYLIZED_FIRE_NODE,
  MATERIAL_MIYAZAKI_CLOUD_NODE,
} from "./materialShadersVol2";
import { MATERIAL_STYLIZED_WATER_NODE } from "./materialWater";
import { OBJECT_EXPLOSION_NODE } from "./explosion";
import { OBJECT_LEAVES_NODE } from "./leaves";
import { TIME_RESET_SIMULATIONS_NODE } from "./resetSimulations";
import { PHYSICS_SPAWNER_NODE } from "./spawner";
import { PHYSICS_EXPLOSION_NODE } from "./explosionImpulse";
import {
  GEOMETRY_TWIST_BEND_TAPER_NODE,
  GEOMETRY_WAVE_RIPPLE_NODE,
  GEOMETRY_FACET_EXPLODE_NODE,
} from "./geometryDeform";
import {
  PARTICLE_CURL_NOISE_NODE,
  PARTICLE_STRANGE_ATTRACTOR_NODE,
} from "./particleChaos";
import { OBJECT_LASER_BEAM_NODE } from "./laserBeam";
import { LIGHT_PROBE_NODE } from "./lightProbe";
import { DECAL_NODE } from "./decal";
import { INVERT_NORMALS_NODE } from "./invertNormals";
import { PALETTE_SHADE_NODE } from "./paletteShade";
import { HUB_TEXT_NODE, HUB_IMAGE_NODE } from "./hub";
import { SVG_TO_CURVES_NODE, SVG_TO_MESH_NODE, SVG_TO_SOLID_NODE } from "./svg";
import { RAYCAST_NODE, RAY_BURST_NODE, SAMPLE_SURFACE_NODE, VOLUME_SCATTER_NODE } from "./raycast";
import { CONNECT_NEARBY_NODE } from "./connectivity";
import { MATRIX_MATH_NODE } from "./matrixMath";
import { ORBIT_NODE, STAGGER_NODE, TIME_REMAP_NODE } from "./motion";
import { TRAIL_NODE } from "./trail";
import { SQUASH_STRETCH_NODE } from "./squash";
import { VELOCITY_NODE } from "./velocity";
import { ROLLING_NODE } from "./rolling";
import { SPRING_NODE, SPRING_VECTOR_NODE } from "./spring";
import { MESH_TO_POINTS_NODE, POINTS_TO_MESH_NODE } from "./pointsGeometry";
import { POINTS_SELECTION_NODE } from "./pointsSelection";
import { POINTS_INFLUENCE_NODE } from "./pointsInfluence";
import { HEX_GRID_NODE } from "./hexGrid";
import { SAMPLE_TEXTURE_NODE } from "./sampleTexture";
import { TEXTURE_VALUE_NODE } from "./textureValue";
import {
  CURL_NOISE_FIELD_3D_NODE,
  MESH_FLUID_EMITTER_NODE,
  FLUID_SOLVER_3D_NODE,
  VOLUME_MATERIAL_3D_NODE,
  FIRE_FLUID_VOLUME_NODE,
} from "./fluidSim";
import { TEXTURE_TILEABLE_NOISE_NODE, TEXTURE_TILEABLE_VOLUME_NODE } from "./tileableNoise";
import { VOLUME_CLOUDS_NODE } from "./volumeClouds";
import { WIND_FIELD_NODE, GRASS_FIELD_NODE, TREE_NODE, WIND_SWAY_NODE, INTERACTION_MAP_NODE } from "./vegetation";
import { GAMEPAD_NODE, MIDI_IN_NODE, MIDI_KEY_NODE, ACTION_MAP_NODE, MOVE_INPUT_NODE } from "./input";
import { INTEGRATE_NODE, INTEGRATE_VECTOR_NODE } from "./integrate";
import { CAPSULE_CONTROLLER_NODE } from "./character";
import { CLOTH_NODE } from "./cloth";
import { PHYSICS_WORLD_NODE, RIGID_BODY_NODE, PHYSICS_CHARACTER_NODE, VEHICLE_NODE } from "./rapier";
import { CONSTRAINT_NODE } from "./constraint";
import { CHAIN_NODE } from "./chain";
import { ROTO_MASK_NODE } from "./maskRoto";

/** The starter catalogue — grows node by node; BIBLE.md has the full target list. */
export const STARTER_NODES = [
  REROUTE_NODE,
  CANVAS_FRAME_NODE,
  // Never picked from the palette: Cmd+G builds the group and its boundary
  // nodes together. Registered because every graph pass resolves a definition
  // by type, files included.
  GROUP_NODE,
  TIMELINE_NODE,
  GROUP_INPUT_NODE,
  GROUP_OUTPUT_NODE,
  SET_VARIABLE_NODE,
  GET_VARIABLE_NODE,
  TIME_NODE,
  FRAME_NODE,
  MARKER_NODE,
  VALUE_CONSTANT_NODE,
  VALUE_MATH_NODE,
  CLAMP_NODE,
  MAP_RANGE_NODE,
  VECTOR_COMPOSE_NODE,
  VECTOR_DECOMPOSE_NODE,
  VECTOR_MATH_NODE,
  DISTANCE_NODE,
  PROXIMITY_OBJECT_NODE,
  COLOR_CONSTANT_NODE,
  COLOR_COMPOSE_NODE,
  COLOR_DECOMPOSE_NODE,
  COLOR_MATH_NODE,
  VALUE_TO_VECTOR_NODE,
  COLOR_TO_VECTOR_NODE,
  VECTOR_TO_COLOR_NODE,
  VALUE_TO_COLOR_NODE,
  VALUE_TO_TEXT_NODE,
  TEXT_CONSTANT_NODE,
  TEXT_CONCAT_NODE,
  TEXT_SUBSTRING_NODE,
  TEXT_LENGTH_NODE,
  TEXT_CASE_NODE,
  TEXT_REPLACE_NODE,
  TEXT_SPLIT_NODE,
  TEXT_TRIM_NODE,
  TEXT_RANDOM_NODE,
  TEXT_COMPARE_NODE,
  TEXT_ANIMATOR_NODE,
  TEXT_DECOMPOSE_NODE,
  TEXT_RANGE_SELECTOR_NODE,
  CURVE_TEXT_ON_PATH_NODE,
  TRANSFORM_NODE,
  PIVOT_TRANSFORM_NODE,
  DECOMPOSE_MATRIX_NODE,
  PARENT_NODE,
  LOOK_AT_NODE,
  ATTACH_NODE,
  SNAP_TO_SURFACE_NODE,
  MATRIX_TRANSFORM_NODE,
  MATRIX_DELAY_NODE,
  TRANSFORM_VECTOR_NODE,
  CURVE_FROM_POINTS_NODE,
  CURVE_PRIMITIVE_NODE,
  CURVE_ARRAY_NODE,
  CURVE_TO_MESH_NODE,
  CURVES_TO_MESH_NODE,
  SAMPLE_CURVE_NODE,
  CURVE_DEFORM_NODE,
  CURVE_SHAPE_KEY_NODE,
  MESH_SHAPE_KEY_NODE,
  OBJECT_BOX_NODE,
  EDIT_MESH_POINTS_NODE,
  OBJECT_EMPTY_NODE,
  OBJECT_PLANE_NODE,
  TERRAIN_NODE,
  SCULPT_NODE,
  OBJECT_SPHERE_NODE,
  OBJECT_DISC_NODE,
  OBJECT_POLYGON_NODE,
  OBJECT_CYLINDER_NODE,
  OBJECT_CONE_NODE,
  OBJECT_TEXT_NODE,
  OBJECT_BAR_GRAPH_NODE,
  LINE_GRAPH_NODE,
  CHART_AXIS_NODE,
  PIE_CHART_NODE,
  SCATTER_PLOT_NODE,
  POINT_CLOUD_NODE,
  OBJECT_OBJ_NODE,
  OBJECT_GLTF_NODE,
  OBJECT_FBX_NODE,
  OBJECT_PLY_NODE,
  OBJECT_FROZEN_NODE,
  OBJECT_RACCOON_NODE,
  TEXTURE_IMAGE_NODE,
  TEXTURE_CAMERA_NODE,
  TEXTURE_PLANE_NODE,
  TEXTURE_PROCEDURAL_NODE,
  TEXTURE_NOISE_NODE,
  TEXTURE_VORONOI_NODE,
  TEXTURE_WAVE_NODE,
  TEXTURE_TILEABLE_NOISE_NODE,
  TEXTURE_TILEABLE_VOLUME_NODE,
  TEXTURE_TO_NORMAL_NODE,
  TEXTURE_TO_ROUGHNESS_NODE,
  TEXTURE_TRANSFORM_NODE,
  TEXTURE_MIX_NODE,
  TEXTURE_MATH_NODE,
  TEXTURE_MASK_NODE,
  TEXTURE_APPLY_MASK_NODE,
  TEXTURE_MAP_RANGE_NODE,
  TEXTURE_BLUR_NODE,
  TEXTURE_COLOR_RAMP_NODE,
  TEXTURE_COMBINE_RGB_NODE,
  TEXTURE_SEPARATE_RGB_NODE,
  TEXTURE_THRESHOLD_NODE,
  TEXTURE_INVERT_NODE,
  TEXTURE_LEVELS_NODE,
  TEXTURE_HUE_SAT_VAL_NODE,
  TEXTURE_RGB_CURVES_NODE,
  TEXTURE_BLOOM_NODE,
  TEXTURE_FILM_GRAIN_NODE,
  TEXTURE_PAINT_NODE,
  AI_TEXTURE_NODE,
  BRUSH_CANVAS_NODE,
  TEXTURE_MIX_PAINT_NODE,
  TEXTURE_HEIGHT_SLOPE_MIX_NODE,
  TEXTURE_PIXEL_SPAWNER_NODE,
  MERGE_NODE,
  LOCK_NODE,
  ARRAY_NODE,
  INSTANCE_POSITIONS_NODE,
  SET_INSTANCE_COLOR_NODE,
  SET_INSTANCE_TRANSFORM_NODE,
  GEOMETRY_TRANSFORM_NODE,
  GET_INSTANCE_NODE,
  INSTANCES_TO_LIST_NODE,
  LIGHT_DIRECTIONAL_NODE,
  LIGHT_POINT_NODE,
  LIGHT_SPOT_NODE,
  LIGHT_AMBIENT_NODE,
  ENVIRONMENT_NODE,
  RENDER_NODE,
  VIEW2D_NODE,
  CANVAS_GOTO_NODE,
  COMPARE_NODE,
  BOOLEAN_LOGIC_NODE,
  TRIGGER_NODE,
  TRIGGER_ZONE_NODE,
  COUNTER_NODE,
  TOGGLE_NODE,
  GATE_NODE,
  LOGIC_BRIDGE_NODE,
  KEYBOARD_NODE,
  VIRTUAL_INTERFACE_NODE,
  MOUSE_NODE,
  CLICK_NODE,
  OSCILLATOR_NODE,
  ENVELOPE_NODE,
  PULSE_NODE,
  CSV_READER_NODE,
  GET_LIST_ITEM_NODE,
  LIST_LENGTH_NODE,
  GENERATE_LIST_NODE,
  LIST_MATH_NODE,
  LIST_STATISTICS_NODE,
  LIST_HISTOGRAM_NODE,
  LIST_COMBINE_MATH_NODE,
  COLOR_PALETTE_LIST_NODE,
  GRADIENT_LIST_NODE,
  LIST_MAP_RANGE_NODE,
  SLICE_LIST_NODE,
  RANDOM_SAMPLE_LIST_NODE,
  COMBINE_VECTOR_LISTS_NODE,
  SPLIT_VECTOR_LIST_NODE,
  INSPECTOR_NODE,
  AUDIO_PLAYER_NODE,
  AUDIO_SPECTRUM_NODE,
  MICROPHONE_INPUT_NODE,
  LIPSYNC_NODE,
  MORPH_TARGETS_NODE,
  MAKE_MORPH_TARGETS_NODE,
  AUDIO_PEAK_DETECTOR_NODE,
  AUDIO_SYNTH_NODE,
  MUSIC_CLOCK_NODE,
  MUSIC_ORDER_NODE,
  MUSIC_PATTERN_NODE,
  MUSIC_ARP_NODE,
  MUSIC_FM_VOICE_NODE,
  MUSIC_GAMEBOY_NODE,
  MUSIC_SID_NODE,
  MUSIC_WAVETABLE_NODE,
  MUSIC_GRANULAR_NODE,
  MUSIC_DRUM_KIT_NODE,
  MUSIC_NOTE_PROBE_NODE,
  ...MUSIC_ALGO_NODES,
  MUSIC_VIEWER_NODE,
  MIXING_CONSOLE_NODE,
  MUSIC_OUT_NODE,
  RANDOM_VALUE_NODE,
  RANDOM_VECTOR_NODE,
  RANDOM_MATRIX_NODE,
  RANDOM_LIST_NODE,
  CAMERA_NODE,
  ORBIT_CAMERA_NODE,
  CAMERA_FLY_TO_NODE,
  GRID_NODE,
  ROOM_CORNER_NODE,
  PARTICLE_EMITTER_NODE,
  PARTICLE_EMITTER_FROM_POINTS_NODE,
  POINTS_TO_PARTICLES_NODE,
  PARTICLE_EMITTER_FROM_SURFACE_NODE,
  GEOMETRY_TO_POINTS_NODE,
  PARTICLES_TO_POINTS_NODE,
  PARTICLE_RENDER_INSTANCES_NODE,
  FORCE_FIELD_NODE,
  FLOCK_NODE,
  SPINE_CHAIN_NODE,
  PROFILED_TUBES_NODE,
  RIPPLE_FIELD_NODE,
  DRIFT_NODE,
  EXPRESSION_NODE,
  AXES_NODE,
  FUNCTION_CURVE_NODE,
  FUNCTION_SURFACE_NODE,
  SEQUENCE_NODE,
  LATEX_NODE,
  GROUND_NODE,
  PARTICLE_SIMULATE_NODE,
  PARTICLE_RENDER_NODE,
  POSTPROCESS_BLOOM_NODE,
  POSTPROCESS_VIGNETTE_NODE,
  POSTPROCESS_RGB_SHIFT_NODE,
  POSTPROCESS_DOF_NODE,
  LINE_NODE,
  TELEPORT_NODE,
  screenOrObjectEffect(POSTPROCESS_OUTLINE_NODE, MODIFIER_OUTLINE_NODE),
  POSTPROCESS_FILM_GRAIN_NODE,
  POSTPROCESS_GLITCH_NODE,
  POSTPROCESS_PIXELATE_NODE,
  POSTPROCESS_KALEIDOSCOPE_NODE,
  POSTPROCESS_COLOR_CORRECTION_NODE,
  POSTPROCESS_ANTIALIAS_NODE,
  POSTPROCESS_FOG_NODE,
  POSTPROCESS_AMBIENT_OCCLUSION_NODE,
  screenOrObjectEffect(POSTPROCESS_DUOTONE_NODE, MODIFIER_DUOTONE_NODE),
  screenOrObjectEffect(POSTPROCESS_HALFTONE_NODE, MODIFIER_HALFTONE_NODE),
  screenOrObjectEffect(POSTPROCESS_FILM_TEXTURE_NODE, MODIFIER_FILM_TEXTURE_NODE),
  screenOrObjectEffect(POSTPROCESS_SUPER8_NODE, MODIFIER_SUPER8_NODE),
  screenOrObjectEffect(POSTPROCESS_DRY_BRUSH_NODE, MODIFIER_DRY_BRUSH_NODE),
  LIST_GROUP_NODE,
  SPAWN_NODE,
  CURVE_TO_LINE_NODE,
  CURVES_TO_LINES_NODE,
  GREASE_PENCIL_NODE,
  PAINT_ON_GEOMETRY_NODE,
  CURVES_FROM_POINT_LISTS_NODE,
  CURVE_SUBDIVIDE_NODE,
  CURVE_TO_POINTS_NODE,
  RIDGE_LAYERS_NODE,
  STRATA_HATCH_NODE,
  SCATTER_ON_CURVES_NODE,
  INK_STROKE_NODE,
  CURVE_FILL_NODE,
  VORONOI_2D_NODE,
  POISSON_DISK_2D_NODE,
  HEIGHT_FROM_LINES_NODE,
  WIND_TUNNEL_2D_NODE,
  INSTANCE_ON_POINTS_NODE,
  WRITE_ON_NODE,
  STROKE_OUTLINE_NODE,
  STROKE_STYLE_NODE,
  NOISE_PEAKS_NODE,
  SCATTER_AROUND_NODE,
  LATTICE_DEFORM_NODE,
  METABALLS_NODE,
  METABALL_ATTRIBUTES_NODE,
  BLOB_FIELD_POINTS_NODE,
  BLOB_FIELD_POLYLINE_NODE,
  BLOB_FIELD_COMBINE_NODE,
  BOOLEAN_NODE,
  FRACTURE_NODE,
  COLLISION_NODE,
  APPEAR_NODE,
  CONTOUR_SCAN_NODE,
  WELD_NODE,
  SUBDIVIDE_NODE,
  SOLIDIFY_NODE,
  ...SELECT_NODES,
  ...MODELING_NODES,
  LOOP_INFO_NODE,
  ...MODELING_OPS_NODES,
  ...MODELING_ALGO_NODES,
  ...CURVE_OPS_NODES,
  ...ATTRIBUTE_NODES,
  SPREADSHEET_NODE,
  ...VOLUME_NODES,
  ...SDF_TREE_NODES,
  SDF_STACK_NODE,
  SKIN_GRAPH_NODE,
  STROKES_TO_SDF_NODE,
  ...SDF_DOMAIN_NODES,
  ...PROCEDURAL_NODES,
  EXTRUDE_MESH_NODE,
  EDIT_MESH_NODE,
  DELETE_GEOMETRY_NODE,
  FACE_SELECTION_NODE,
  SHADE_NODE,
  UV_UNWRAP_NODE,
  VISUAL_SLICE_NODE,
  CLIP_BOX_NODE,
  WIGGLE_NODE,
  WIGGLE_NUMBER_NODE,
  WIGGLE_VECTOR_NODE,
  ...RIG_NODES,
  RIG_BIPED_MOTION_NODE,
  RIG_QUADRUPED_NODE,
  RIG_QUADRUPED_MOTION_NODE,
  RIG_MOTIONBRICKS_NODE,
  RIG_BIPED_POSE_NODE,
  RIG_BIPED_DANCE_NODE,
  RIG_ANIMATION_CLIP_NODE,
  RIG_SKELETON_NODE,
  SKIN_NODE,
  MATERIAL_NODE,
  MATERIAL_SHADOW_CATCHER_NODE,
  MATERIAL_WORN_NODE,
  MATERIAL_WORN_POINTS_NODE,
  MATERIAL_HOLOGRAM_NODE,
  MATERIAL_LIQUID_METAL_NODE,
  MATERIAL_CEL_SHADE_NODE,
  MATERIAL_IRIDESCENT_NODE,
  MATERIAL_WIREFRAME_PULSE_NODE,
  MATERIAL_THERMAL_NODE,
  MATERIAL_XRAY_NODE,
  MATERIAL_ENERGY_SHIELD_NODE,
  MATERIAL_STYLIZED_FIRE_NODE,
  MATERIAL_MIYAZAKI_CLOUD_NODE,
  MATERIAL_STYLIZED_WATER_NODE,
  OBJECT_EXPLOSION_NODE,
  OBJECT_LEAVES_NODE,
  TIME_RESET_SIMULATIONS_NODE,
  PHYSICS_SPAWNER_NODE,
  PHYSICS_EXPLOSION_NODE,
  GEOMETRY_TWIST_BEND_TAPER_NODE,
  GEOMETRY_WAVE_RIPPLE_NODE,
  GEOMETRY_FACET_EXPLODE_NODE,
  PARTICLE_CURL_NOISE_NODE,
  PARTICLE_STRANGE_ATTRACTOR_NODE,
  OBJECT_LASER_BEAM_NODE,
  LIGHT_PROBE_NODE,
  DECAL_NODE,
  INVERT_NORMALS_NODE,
  PALETTE_SHADE_NODE,
  HUB_TEXT_NODE,
  HUB_IMAGE_NODE,
  SVG_TO_CURVES_NODE,
  SVG_TO_MESH_NODE,
  SVG_TO_SOLID_NODE,
  RAYCAST_NODE,
  RAY_BURST_NODE,
  SAMPLE_SURFACE_NODE,
  VOLUME_SCATTER_NODE,
  STAGGER_NODE,
  TIME_REMAP_NODE,
  ORBIT_NODE,
  MATRIX_MATH_NODE,
  TRAIL_NODE,
  SQUASH_STRETCH_NODE,
  VELOCITY_NODE,
  ROLLING_NODE,
  SPRING_NODE,
  SPRING_VECTOR_NODE,
  MESH_TO_POINTS_NODE,
  POINTS_TO_MESH_NODE,
  POINTS_SELECTION_NODE,
  POINTS_INFLUENCE_NODE,
  CONNECT_NEARBY_NODE,
  CAPTURE_TRAILS_NODE,
  DISTANCES_NODE,
  HEX_GRID_NODE,
  SAMPLE_TEXTURE_NODE,
  TEXTURE_VALUE_NODE,
  CURL_NOISE_FIELD_3D_NODE,
  MESH_FLUID_EMITTER_NODE,
  FLUID_SOLVER_3D_NODE,
  VOLUME_MATERIAL_3D_NODE,
  FIRE_FLUID_VOLUME_NODE,
  VOLUME_CLOUDS_NODE,
  WIND_FIELD_NODE,
  GRASS_FIELD_NODE,
  TREE_NODE,
  WIND_SWAY_NODE,
  INTERACTION_MAP_NODE,
  GAMEPAD_NODE,
  MIDI_IN_NODE,
  MIDI_KEY_NODE,
  ACTION_MAP_NODE,
  MOVE_INPUT_NODE,
  INTEGRATE_NODE,
  INTEGRATE_VECTOR_NODE,
  CAPSULE_CONTROLLER_NODE,
  CLOTH_NODE,
  PHYSICS_WORLD_NODE,
  RIGID_BODY_NODE,
  PHYSICS_CHARACTER_NODE,
  PLAYER_GROUP_NODE,
  PLAYER_NODE,
  THING_NODE,
  ...GAME_WORLD_NODES,
  ...GAME_FX_NODES,
  ...GAME_ACTOR_NODES,
  BEHAVIOR_NODE,
  ...GAME_PLAY_NODES,
  ...GAME_STORY_NODES,
  ...GAME_SOUND_NODES,
  ...GAME_TILE_NODES,
  VEHICLE_NODE,
  CONSTRAINT_NODE,
  CHAIN_NODE,
  ROTO_MASK_NODE,
  legacyObjectEffect(MODIFIER_DUOTONE_NODE),
  legacyObjectEffect(MODIFIER_HALFTONE_NODE),
  legacyObjectEffect(MODIFIER_FILM_TEXTURE_NODE),
  legacyObjectEffect(MODIFIER_DRY_BRUSH_NODE),
  legacyObjectEffect(MODIFIER_SUPER8_NODE),
  legacyObjectEffect(MODIFIER_OUTLINE_NODE),
];

// Location / Rotation / Scale sockets on every node that owns a pose — see poseSockets.ts.
for (const def of STARTER_NODES) addPoseSockets(def);
// Music: any number, on/off or choice param can be opened as an input from the param panel — see paramInputs.ts.
STARTER_NODES.forEach((def, i) => {
  if (def.type.startsWith("music/") && def.type !== "music/viewer" && def.type !== "music/mixing-console") STARTER_NODES[i] = withParamInputs(def);
});

// Search synonyms (Blender / Houdini names, former labels) — see nodeKeywords.ts.
STARTER_NODES.forEach((def, i) => {
  STARTER_NODES[i] = withDescription(withKeywords(def));
});

export const DEFAULT_REGISTRY = createRegistry(STARTER_NODES);
DEFAULT_REGISTRY.set("list/distance-gradient", DISTANCE_GRADIENT_LIST_NODE);

export * from "./time";
export * from "./aiTexture";
export * from "./voronoi2d";
export * from "./poissonDisk2d";
export * from "./heightFromLines";
export * from "./marker";
export * from "./valueMath";
export * from "./vector";
export * from "./transform";
export * from "./object";
export * from "./editMeshPoints";
export * from "./chart";
export * from "./render";
export * from "./logic";
export * from "./canvas";
export * from "./oscillator";
export * from "./color";
export * from "./converter";
export * from "./merge";
export * from "./lock";
export * from "./csv";
export * from "./list";
export * from "./inspector";
export * from "./sound";
export * from "./lipsync";
export * from "./makeMorphTargets";
export * from "./random";
export * from "./text";
export * from "./keyboard";
export * from "./array";
export * from "./instance";
export * from "./camera";
export * from "./grid";
export * from "./roomCorner";
export * from "./light";
export * from "./objLoader";
export * from "./gltfLoader";
export * from "./fbxLoader";
export * from "./plyLoader";
export * from "./frozenGeometry";
export * from "./texture";
export * from "./particles";
export * from "./geometryToPoints";
export * from "./particlesToPoints";
export * from "./particleInstances";
export * from "./postprocessing";
export * from "./postprocessingFilm";
export * from "./environment";
export * from "./listGroup";
export * from "./spawn";
export * from "./reroute";
export * from "./group";
export * from "./curve";
export * from "./shapeKey";
export * from "./curveFromPointLists";
export * from "./lattice";
export * from "./metaballs";
export * from "./metaballAttributes";
export * from "./blobField";
export * from "./weld";
export * from "./contourScan";
export * from "./subdivide";
export * from "./meshEdit";
export * from "./shade";
export * from "./wiggle";
export * from "./material";
export * from "./materialShaders";
export * from "./materialShadersVol2";
export * from "./hub";
export * from "./svg";
export * from "./raycast";
export * from "./motion";
export * from "./trail";
export * from "./squash";
export * from "./velocity";
export * from "./spring";
export * from "./pointsGeometry";
export * from "./pointsSelection";
export * from "./pointsInfluence";
export * from "./connectivity";
export * from "./forceField";
export * from "./flock";
export * from "./spineChain";
export * from "./profiledTubes";
export * from "./rippleField";
export * from "./drift";
export * from "./expression";
export * from "./axes";
export * from "./functionCurve";
export * from "./functionSurface";
export * from "./sequence";
export * from "./latex";
export * from "./ground";
export * from "./particleTrails";
export * from "./distance";
export * from "./paintOnGeometry";
export * from "./hexGrid";
export * from "./sampleTexture";
export * from "./fluidSim";
export * from "./tileableNoise";
export * from "./volumeClouds";
export * from "./vegetation";
export * from "./input";
export * from "./integrate";
export * from "./character";
export * from "./cloth";
export * from "./rapier";
export * from "./constraint";
export * from "./chain";
export * from "./maskRoto";
export * from "./terrain";
export * from "./kineticText";
export * from "./modifiersFilm";
export * from "./strata";
export * from "./silhouetteLayers";
export * from "./ink";
export * from "./instanceOnPoints";
export * from "./writeOn";
export * from "./strokePaint";
export * from "./noisePeaks";
export * from "./motionBricks";
export * from "./gameWorld";
export * from "./gameFx";
export * from "./gameActors";
export * from "./gamePlay";
export * from "./gameStory";
export * from "./trigger";
export * from "./gamePlayer";
export * from "./gameThing";
export * from "./gameSound";
export * from "./gameTiles";
