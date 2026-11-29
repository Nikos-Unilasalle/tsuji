#!/usr/bin/env python3
import json
import os


def make_project():
    nodes = []
    conns = []
    conn_id = 0

    def connect(from_node, from_socket, to_node, to_socket):
        nonlocal conn_id
        conn_id += 1
        conns.append({
            "id": f"c{conn_id}",
            "fromNode": from_node,
            "fromSocket": from_socket,
            "toNode": to_node,
            "toSocket": to_socket,
        })

    # ── 1. Master Clock: 130 BPM with 22% 16th-note Funk Swing ───────────────
    nodes.append({
        "id": "clock",
        "type": "music/clock",
        "position": {"x": -650, "y": 400},
        "params": {"bpm": 130, "swing": 0.22, "stepsPerBeat": "4"},
    })

    # ── LFOs for Acid Filter Squelch, Wavetable Morph, SID & Granular Sweeps ─
    # Slow 8-bar Acid cutoff sweep (period ~ 14.77s at 130 BPM => 0.0677 Hz)
    nodes.append({
        "id": "lfo_acid_cut",
        "type": "animation/oscillator",
        "position": {"x": -100, "y": -160},
        "params": {
            "type": "sine",
            "frequency": 0.0677,
            "phase": 0.0,
            "amplitude": 560,
            "offset": 780,
            "curve": "linear",
            "curveStrength": 1,
        },
    })
    # Acid wavetable position morph (saw <-> square/pulse)
    nodes.append({
        "id": "lfo_acid_wt",
        "type": "animation/oscillator",
        "position": {"x": -100, "y": -20},
        "params": {
            "type": "sine",
            "frequency": 0.105,
            "phase": 0.15,
            "amplitude": 0.22,
            "offset": 0.58,
            "curve": "linear",
            "curveStrength": 1,
        },
    })
    # Acid resonance breath
    nodes.append({
        "id": "lfo_acid_res",
        "type": "animation/oscillator",
        "position": {"x": -100, "y": 110},
        "params": {
            "type": "sine",
            "frequency": 0.045,
            "phase": 0.25,
            "amplitude": 0.06,
            "offset": 0.86,
            "curve": "linear",
            "curveStrength": 1,
        },
    })
    # SID PWM arp cutoff sweep
    nodes.append({
        "id": "lfo_sid_cut",
        "type": "animation/oscillator",
        "position": {"x": -100, "y": 900},
        "params": {
            "type": "sine",
            "frequency": 0.135,
            "phase": 0.1,
            "amplitude": 480,
            "offset": 1320,
            "curve": "linear",
            "curveStrength": 1,
        },
    })
    # Granular wind bandpass cutoff sweep
    nodes.append({
        "id": "lfo_gran_cut",
        "type": "animation/oscillator",
        "position": {"x": -100, "y": 1150},
        "params": {
            "type": "sine",
            "frequency": 0.08,
            "phase": 0.0,
            "amplitude": 1150,
            "offset": 1750,
            "curve": "linear",
            "curveStrength": 1,
        },
    })

    # ── 2. Track 0: TB-303 Acid Lead (Mono Wavetable + High Res + Drive) ─────
    # E Dorian / Minor phrasing with octaves, slides (!GLD), and sharp accents
    acid_steps = (
        "E2@0.92~1 . E3@1.0!GLD6~1 D3@0.55~1 E2@0.48~1 B2@0.85~1 . E2@0.45~1 "
        "G2@0.9!GLD5~1 A2@0.58~1 . E2@0.95~1 C#3@1.0!GLD7~1 B2@0.5~1 G2@0.62~1 . "
        "E2@0.92~1 E2@0.45~1 E3@1.0!GLD6~1 B2@0.5~1 D3@0.95~1 . E3@0.68!GLD6~1 G3@1.0!GLD7~1 "
        "E3@0.55~1 . B2@0.85~1 D3@0.55~1 C#3@0.95~1 B2@0.5~1 G2@0.85!GLD5~1 F#2@0.5~1"
    )
    nodes.append({
        "id": "pat_acid",
        "type": "music/pattern",
        "position": {"x": -300, "y": 240},
        "params": {"steps": acid_steps, "length": "32", "velocity": 1, "seed": 85},
    })
    connect("clock", "clock", "pat_acid", "clock")

    nodes.append({
        "id": "sec_acid",
        "type": "music/sections",
        "position": {"x": -20, "y": 240},
        "params": {"bars": ".*8 x*20 .*4", "barLength": 16, "restart": True},
    })
    connect("pat_acid", "sequence", "sec_acid", "sequence")

    nodes.append({
        "id": "wt_acid",
        "type": "music/wavetable-voice",
        "position": {"x": 320, "y": 140},
        "params": {
            "preset": "Shrub Saw",
            "table": "analog",
            "wtPos": 0.58,
            "sub": 0.25,
            "subOctave": "1",
            "unison": 1,
            "detune": 0,
            "filterType": "lowpass",
            "cutoff": 780,
            "resonance": 0.86,
            "drive": 1.85,
            "filterEnv": 0.88,
            "attack": 0.002,
            "decay": 0.21,
            "sustain": 0.08,
            "release": 0.06,
            "voices": 1,
            "transpose": 0,
            "level": 0.68,
            "pan": 0.04,
            "delaySend": 0.42,
            "reverbSend": 0.20,
        },
    })
    connect("sec_acid", "sequence", "wt_acid", "sequence")
    connect("lfo_acid_cut", "out", "wt_acid", "cutoff")
    connect("lfo_acid_wt", "out", "wt_acid", "wtPos")
    connect("lfo_acid_res", "out", "wt_acid", "resonance")

    # ── 3. Track 1: Funk Slap-Sub Bass (Wavetable Sub Crush) ─────────────────
    bass_steps = (
        "E1@0.95~2 . E2@0.82~1 . . E1@0.62~1 G1@0.85~2 . "
        ". B1@0.8~1 D2@0.75~1 . A1@0.9~2 . C#2@0.85~1 off "
        "E1@0.95~2 . E2@0.85~1 . . G1@0.7~1 A1@0.82~1 . "
        "B1@0.9~2 . D2@0.8~1 . E2@0.9!GLD5~1 D2@0.7~1 B1@0.8~1 G1@0.75~1"
    )
    nodes.append({
        "id": "pat_bass",
        "type": "music/pattern",
        "position": {"x": -300, "y": 420},
        "params": {"steps": bass_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_bass", "clock")

    nodes.append({
        "id": "sec_bass",
        "type": "music/sections",
        "position": {"x": -20, "y": 420},
        "params": {"bars": "x*12 .*4 x*16", "barLength": 16, "restart": True},
    })
    connect("pat_bass", "sequence", "sec_bass", "sequence")

    nodes.append({
        "id": "wt_bass",
        "type": "music/wavetable-voice",
        "position": {"x": 320, "y": 400},
        "params": {
            "preset": "Reese Bass",
            "table": "sub_crush",
            "wtPos": 0.26,
            "sub": 0.90,
            "subOctave": "1",
            "unison": 2,
            "detune": 8,
            "filterType": "lowpass",
            "cutoff": 520,
            "resonance": 0.35,
            "drive": 0.95,
            "filterEnv": 0.56,
            "attack": 0.003,
            "decay": 0.16,
            "sustain": 0.42,
            "release": 0.07,
            "voices": 1,
            "transpose": 0,
            "level": 0.80,
            "pan": 0.0,
            "delaySend": 0.0,
            "reverbSend": 0.04,
        },
    })
    connect("sec_bass", "sequence", "wt_bass", "sequence")

    # ── 4. Track 2: 1985 Funk Clavinet (SLOOP · CLAV) ────────────────────────
    clav_steps = (
        ". . E4+G4+B4+D5@0.82~1 . . B4+D5@0.55~1 E4+G4+B4+D5@0.9~1 . "
        ". . A3+C#4+E4+G4@0.85~1 . A3+C#4+E4+G4@0.5~1 . E4@0.42~1 . "
        ". . E4+G4+B4@0.85~1 . . . G4+B4+D5@0.78~1 . "
        ". C#4+E4+G4@0.68~1 . B3+D4+F#4@0.88~1 . . off ."
    )
    nodes.append({
        "id": "pat_clav",
        "type": "music/pattern",
        "position": {"x": -300, "y": 580},
        "params": {"steps": clav_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_clav", "clock")

    nodes.append({
        "id": "sec_clav",
        "type": "music/sections",
        "position": {"x": -20, "y": 580},
        "params": {"bars": ".*4 x*8 .*4 x*12 .*4", "barLength": 16, "restart": True},
    })
    connect("pat_clav", "sequence", "sec_clav", "sequence")

    nodes.append({
        "id": "fm_clav",
        "type": "music/fm-voice",
        "position": {"x": 320, "y": 580},
        "params": {
            "preset": "SLOOP · CLAV",
            "voices": 6,
            "transpose": 0,
            "brightness": 1.12,
            "level": 0.48,
            "pan": -0.30,
            "delaySend": 0.28,
            "reverbSend": 0.22,
        },
    })
    connect("sec_clav", "sequence", "fm_clav", "sequence")

    # ── 5. Track 3: Soulful Dorian DX Rhodes Stabs (SLOOP · DX RHODES) ───────
    rhodes_steps = (
        "E3:min9@0.78~3 . . . . . A3:9@0.72~2 . "
        ". . . . . . . . "
        "G3:maj7@0.75~3 . . . . . . . "
        ". . B3:min7@0.8~2 . . . E3:min7@0.65~2 ."
    )
    nodes.append({
        "id": "pat_rhodes",
        "type": "music/pattern",
        "position": {"x": -300, "y": 740},
        "params": {"steps": rhodes_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_rhodes", "clock")

    nodes.append({
        "id": "sec_rhodes",
        "type": "music/sections",
        "position": {"x": -20, "y": 740},
        "params": {"bars": ".*4 x*24 .*4", "barLength": 16, "restart": True},
    })
    connect("pat_rhodes", "sequence", "sec_rhodes", "sequence")

    nodes.append({
        "id": "fm_rhodes",
        "type": "music/fm-voice",
        "position": {"x": 320, "y": 740},
        "params": {
            "preset": "SLOOP · DX RHODES",
            "voices": 6,
            "transpose": 0,
            "brightness": 1.05,
            "level": 0.42,
            "pan": -0.18,
            "delaySend": 0.45,
            "reverbSend": 0.52,
        },
    })
    connect("sec_rhodes", "sequence", "fm_rhodes", "sequence")

    # ── 6. Track 4: Stockholm '85 C64 SID Electro-Funk PWM Arp ───────────────
    sid_chord_steps = (
        "E4:min7@0.75 . . . . . . . . . . . . . . . "
        "A4:7@0.75 . . . . . . . . . . . . . . . "
        "G4:maj7@0.75 . . . . . . . . . . . . . . . "
        "B4:min7@0.75 . . . . . . . D4:maj@0.75 . . . . . . ."
    )
    nodes.append({
        "id": "pat_sid",
        "type": "music/pattern",
        "position": {"x": -460, "y": 920},
        "params": {"steps": sid_chord_steps, "length": "64"},
    })
    connect("clock", "clock", "pat_sid", "clock")

    nodes.append({
        "id": "arp_sid",
        "type": "music/arp",
        "position": {"x": -220, "y": 920},
        "params": {
            "on": True,
            "mode": "updown",
            "rate": "1/16",
            "triplet": False,
            "octaves": 2,
            "gate": 0.52,
            "sync": "grid",
        },
    })
    connect("pat_sid", "sequence", "arp_sid", "sequence")

    nodes.append({
        "id": "sec_sid",
        "type": "music/sections",
        "position": {"x": 20, "y": 920},
        "params": {"bars": ".*4 x*8 .*4 x*12 .*4", "barLength": 16, "restart": True},
    })
    connect("arp_sid", "sequence", "sec_sid", "sequence")

    nodes.append({
        "id": "sid_arp",
        "type": "music/sid",
        "position": {"x": 320, "y": 920},
        "params": {
            "preset": "Pulse PWM",
            "voices": 3,
            "transpose": 0,
            "filter": True,
            "lowPass": True,
            "cutoff": 1320,
            "resonance": 8,
            "model": "6581",
            "level": 0.38,
            "pan": 0.32,
            "delaySend": 0.42,
            "reverbSend": 0.30,
        },
    })
    connect("sec_sid", "sequence", "sid_arp", "sequence")
    connect("lfo_sid_cut", "out", "sid_arp", "cutoff")

    # ── 7. Track 5: Granular Arctic Wind Sweep ───────────────────────────────
    gran_steps = "E4+B4@0.78~16 .*15 C#5+E5@0.72~16 .*15"
    nodes.append({
        "id": "pat_gran",
        "type": "music/pattern",
        "position": {"x": -300, "y": 1100},
        "params": {"steps": gran_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_gran", "clock")

    nodes.append({
        "id": "sec_gran",
        "type": "music/sections",
        "position": {"x": -20, "y": 1100},
        "params": {"bars": "x*4 .*8 x*8 .*4 x*8", "barLength": 16, "restart": True},
    })
    connect("pat_gran", "sequence", "sec_gran", "sequence")

    nodes.append({
        "id": "gran_wind",
        "type": "music/granular-voice",
        "position": {"x": 320, "y": 1100},
        "params": {
            "preset": "Solar Wind",
            "grainSource": "micro_fm",
            "density": 95,
            "grainSize": 0.08,
            "spray": 0.85,
            "pitchSpray": 35,
            "formantFreq": 1400,
            "subLevel": 0.12,
            "filterType": "bandpass",
            "cutoff": 1750,
            "resonance": 0.62,
            "filterEnv": 0.35,
            "attack": 0.55,
            "decay": 1.4,
            "sustain": 0.72,
            "release": 1.2,
            "voices": 4,
            "level": 0.40,
            "pan": 0.14,
            "delaySend": 0.55,
            "reverbSend": 0.68,
        },
    })
    connect("sec_gran", "sequence", "gran_wind", "sequence")
    connect("lfo_gran_cut", "out", "gran_wind", "cutoff")

    # ── 8. Track 6: Punchy 4x4 Techno Kick with Funk Double-Hit Turnaround ───
    kick_steps = (
        "kick@0.95 . . . kick@0.92 . . . kick@0.95 . . . kick@0.92 . . . "
        "kick@0.95 . . . kick@0.92 . . . kick@0.95 . . . kick@0.92 . kick@0.72 ."
    )
    nodes.append({
        "id": "pat_kick",
        "type": "music/pattern",
        "position": {"x": -300, "y": 1300},
        "params": {"steps": kick_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_kick", "clock")

    nodes.append({
        "id": "sec_kick",
        "type": "music/sections",
        "position": {"x": -20, "y": 1300},
        "params": {"bars": "x*12 .*4 x*16", "barLength": 16, "restart": True},
    })
    connect("pat_kick", "sequence", "sec_kick", "sequence")

    nodes.append({
        "id": "kit_kick",
        "type": "music/drum-kit",
        "position": {"x": 320, "y": 1300},
        "params": {"tune": -3, "decay": 1.15, "level": 0.85, "pan": 0.0, "delaySend": 0.0, "reverbSend": 0.04},
    })
    connect("sec_kick", "sequence", "kit_kick", "sequence")

    # ── 9. Track 7: Funk Clap & Ghost Snare Groove ───────────────────────────
    snare_steps = (
        ". . . . clap@0.90 . . snare@0.32 . snare@0.35 . . clap@0.92 . . snare@0.30 "
        ". . . . clap@0.90 . . snare@0.34 . snare@0.28 . . clap@0.92 . snare@0.42 snare@0.55"
    )
    nodes.append({
        "id": "pat_snare",
        "type": "music/pattern",
        "position": {"x": -300, "y": 1460},
        "params": {"steps": snare_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_snare", "clock")

    nodes.append({
        "id": "sec_snare",
        "type": "music/sections",
        "position": {"x": -20, "y": 1460},
        "params": {"bars": ".*4 x*8 .*4 x*16", "barLength": 16, "restart": True},
    })
    connect("pat_snare", "sequence", "sec_snare", "sequence")

    nodes.append({
        "id": "kit_snare",
        "type": "music/drum-kit",
        "position": {"x": 320, "y": 1460},
        "params": {"tune": 2, "decay": 0.90, "level": 0.65, "pan": 0.08, "delaySend": 0.22, "reverbSend": 0.36},
    })
    connect("sec_snare", "sequence", "kit_snare", "sequence")

    # ── 10. Track 8: Breakdown Snare Roll & Tom Fill ─────────────────────────
    fill_steps = (
        "tomlow@0.65 . . tomhigh@0.7 . . clap@0.75 . snare@0.45 . snare@0.52 . snare@0.6 . snare@0.7 . "
        "snare@0.55 snare@0.6 snare@0.65 snare@0.7 snare@0.75 snare@0.8 snare@0.85 snare@0.9 "
        "snare@0.85 snare@0.9 snare@0.95 snare@0.98 clap+tomhigh@1.0,0.85 . tomlow@0.85 ."
    )
    nodes.append({
        "id": "pat_fill",
        "type": "music/pattern",
        "position": {"x": -300, "y": 1620},
        "params": {"steps": fill_steps, "length": "32"},
    })
    connect("clock", "clock", "pat_fill", "clock")

    nodes.append({
        "id": "sec_fill",
        "type": "music/sections",
        "position": {"x": -20, "y": 1620},
        "params": {"bars": ".*14 x*2 .*16", "barLength": 16, "restart": True},
    })
    connect("pat_fill", "sequence", "sec_fill", "sequence")

    nodes.append({
        "id": "kit_fill",
        "type": "music/drum-kit",
        "position": {"x": 320, "y": 1620},
        "params": {"tune": 1, "decay": 0.85, "level": 0.62, "pan": -0.08, "delaySend": 0.35, "reverbSend": 0.45},
    })
    connect("sec_fill", "sequence", "kit_fill", "sequence")

    # ── 11. Track 9: Swinging 16th Funk Hats & Offbeat 909 Open Hats ─────────
    hat_steps = (
        "hat@0.72 hat@0.30 openhat@0.85 hat@0.35 hat@0.75 hat@0.32 openhat@0.85 hat@0.35 "
        "hat@0.72 hat@0.30 openhat@0.85 hat@0.35 hat@0.75 hat@0.38 openhat@0.85 hat@0.45"
    )
    nodes.append({
        "id": "pat_hat",
        "type": "music/pattern",
        "position": {"x": -300, "y": 1780},
        "params": {"steps": hat_steps, "length": "16"},
    })
    connect("clock", "clock", "pat_hat", "clock")

    nodes.append({
        "id": "sec_hat",
        "type": "music/sections",
        "position": {"x": -20, "y": 1780},
        "params": {"bars": "x*12 .*2 x*18", "barLength": 16, "restart": True},
    })
    connect("pat_hat", "sequence", "sec_hat", "sequence")

    nodes.append({
        "id": "kit_hat",
        "type": "music/drum-kit",
        "position": {"x": 320, "y": 1780},
        "params": {"tune": 4, "decay": 0.65, "level": 0.54, "pan": -0.15, "delaySend": 0.16, "reverbSend": 0.15},
    })
    connect("sec_hat", "sequence", "kit_hat", "sequence")

    # ── 12. Master Output & Dotted-Eighth Dub Delay ──────────────────────────
    nodes.append({
        "id": "out",
        "type": "music/out",
        "position": {"x": 850, "y": 780},
        "params": {
            "master": 0.72,
            "startFrame": 0,
            "delayBeats": "0.75",
            "delayFeedback": 0.44,
            "delayTone": 0.55,
            "delayLevel": 0.48,
            "reverbSize": 0.58,
            "reverbDamp": 0.60,
            "reverbLevel": 0.36,
        },
    })
    connect("wt_acid", "track", "out", "track0")
    connect("wt_bass", "track", "out", "track1")
    connect("fm_clav", "track", "out", "track2")
    connect("fm_rhodes", "track", "out", "track3")
    connect("sid_arp", "track", "out", "track4")
    connect("gran_wind", "track", "out", "track5")
    connect("kit_kick", "track", "out", "track6")
    connect("kit_snare", "track", "out", "track7")
    connect("kit_fill", "track", "out", "track8")
    connect("kit_hat", "track", "out", "track9")

    # ── 13. Music Viewer & Mixing Console ────────────────────────────────────
    nodes.append({
        "id": "viewer",
        "type": "music/viewer",
        "position": {"x": 850, "y": 1150},
        "params": {
            "title": "Stockholm85",
            "show": True,
            "style": "galaxy",
            "palette": "neon",
            "intensity": 1.2,
            "ahead": 6,
            "legend": True,
        },
    })
    nodes.append({
        "id": "console",
        "type": "music/mixing-console",
        "position": {"x": 850, "y": 1300},
        "params": {"show": False, "scale": 1, "height": 1},
    })

    # ── 14. Synesthetic 3D Visual Scene (Acid Neon Core + Funk Orbit) ────────
    nodes.append({
        "id": "env",
        "type": "lighting/environment",
        "position": {"x": 1200, "y": 1000},
        "params": {
            "color": 0x070812,
            "intensity": 1.3,
            "ambientIntensity": 0.4,
            "sunIntensity": 1.6,
        },
    })
    nodes.append({
        "id": "render",
        "type": "render",
        "position": {"x": 1200, "y": 1150},
        "params": {
            "frameCount": 1800,  # 60 seconds at 30 fps (32 bars ~ 59.1s at 130 BPM)
            "fps": 30,
            "resolutionPreset": "16:9 (1920x1080)",
            "width": 1920,
            "height": 1080,
        },
    })

    # Kick probe -> central neon green acid sphere
    nodes.append({
        "id": "probe_kick",
        "type": "music/note-probe",
        "position": {"x": 1200, "y": 600},
        "params": {"decay": 0.16},
    })
    connect("sec_kick", "sequence", "probe_kick", "music")

    nodes.append({
        "id": "kick_scale_expr",
        "type": "math/expression",
        "position": {"x": 1450, "y": 600},
        "params": {"formula": "1.0 + 0.55 * x"},
    })
    connect("probe_kick", "envelope", "kick_scale_expr", "x")

    nodes.append({
        "id": "kick_scale_vec",
        "type": "converter/value-to-vector",
        "position": {"x": 1700, "y": 600},
        "params": {},
    })
    connect("kick_scale_expr", "value", "kick_scale_vec", "value")

    nodes.append({
        "id": "kick_xform",
        "type": "transform/matrix-transform",
        "position": {"x": 1950, "y": 600},
        "params": {"rotationMode": "ZYX"},
    })
    connect("kick_scale_vec", "vector", "kick_xform", "scale")

    nodes.append({
        "id": "acid_core",
        "type": "object/sphere",
        "position": {"x": 2200, "y": 600},
        "params": {
            "radius": 1.35,
            "color": 0x1a2e05,
            "emissive": 0xa3e635,
            "emissiveIntensity": 1.4,
            "roughness": 0.15,
            "metalness": 0.85,
        },
    })
    connect("kick_xform", "matrix", "acid_core", "matrix")

    # Acid lead probe -> rotating magenta/orange funk monolith box
    nodes.append({
        "id": "probe_acid",
        "type": "music/note-probe",
        "position": {"x": 1200, "y": 820},
        "params": {"decay": 0.2},
    })
    connect("sec_acid", "sequence", "probe_acid", "music")

    nodes.append({
        "id": "acid_scale_expr",
        "type": "math/expression",
        "position": {"x": 1450, "y": 820},
        "params": {"formula": "0.9 + 0.7 * x"},
    })
    connect("probe_acid", "envelope", "acid_scale_expr", "x")

    nodes.append({
        "id": "acid_scale_vec",
        "type": "converter/value-to-vector",
        "position": {"x": 1700, "y": 820},
        "params": {},
    })
    connect("acid_scale_expr", "value", "acid_scale_vec", "value")

    nodes.append({
        "id": "acid_rot_osc",
        "type": "animation/oscillator",
        "position": {"x": 1450, "y": 950},
        "params": {"type": "saw", "frequency": 0.125, "amplitude": 3.14159, "offset": 3.14159},
    })

    nodes.append({
        "id": "acid_rot_vec",
        "type": "vector/compose",
        "position": {"x": 1700, "y": 950},
        "params": {"x": 0.4, "y": 0, "z": 0.25},
    })
    connect("acid_rot_osc", "out", "acid_rot_vec", "y")

    nodes.append({
        "id": "acid_xform",
        "type": "transform/matrix-transform",
        "position": {"x": 1950, "y": 820},
        "params": {"rotationMode": "ZYX"},
    })
    connect("acid_scale_vec", "vector", "acid_xform", "scale")
    connect("acid_rot_vec", "out", "acid_xform", "rotation")

    nodes.append({
        "id": "funk_frame",
        "type": "object/box",
        "position": {"x": 2200, "y": 820},
        "params": {
            "width": 2.9,
            "height": 2.9,
            "depth": 2.9,
            "wireframe": True,
            "color": 0xf43f5e,
            "emissive": 0xf43f5e,
            "emissiveIntensity": 1.1,
        },
    })
    connect("acid_xform", "matrix", "funk_frame", "matrix")

    return {
        "canvases": [
            {
                "nodes": nodes,
                "connections": conns,
                "keyframes": {},
                "markers": [],
                "exposedParams": [],
            },
            {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []},
            {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []},
            {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []},
            {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []},
            {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []},
        ],
        "activeCanvas": 0,
        "keyframeEasing": "arrival",
        "rotationModel": "modes",
    }


if __name__ == "__main__":
    p = make_project()
    os.makedirs("public/demos", exist_ok=True)
    os.makedirs("music-local", exist_ok=True)
    with open("public/demos/demo_music_stockholm85.tsuji", "w") as f:
        json.dump(p, f, indent=2)
    with open("music-local/stockholm85.tsuji", "w") as f:
        json.dump(p, f, indent=2)
    print(
        "Created Stockholm85 with",
        len(p["canvases"][0]["nodes"]),
        "nodes and",
        len(p["canvases"][0]["connections"]),
        "connections.",
    )
