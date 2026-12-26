"""The score: a theme in five phrases, one for each stone.

Sixteen bars of D minor. Until a stone is found its phrase is a hole in the tune: the harp and the pads go on under it.
Each phrase has the voice of its stone — wood, crystal, steam, ice, and at last a piano. At dawn the same notes are
heard over other chords, in F major: nothing in the tune has changed, only what it rests on.
"""

MINOR = "i7 VImaj7 IIImaj7 VII i7 VImaj7 iv7 VII IIImaj7 VII i7 VImaj7 iv7 IIImaj7 VImaj7 VII"
MAJOR = "VImaj7 IIImaj7 v7 VII VImaj7 IIImaj7 iv7 VII IIImaj7 VII VImaj7 IIImaj7 iv7 IIImaj7 VImaj7 VII"
BAR = 16

# (bar, [(note, sixteenths, velocity)…])
PHRASES = [
    (0, "A4:4@.6 D5:4@.7 F5:6@.85 E5:2@.6 | D5:8@.75 C5:4@.6 D5:4@.65 | C5:12@.6"),
    (4, "A4:4@.6 D5:4@.7 F5:6@.8 G5:2@.65 | A5:8@.9 G5:4@.7 F5:4@.65 | G5:8@.8 D5:4@.6 F5:4@.6 | E5:12@.65"),
    (8, "A5:6@.8 G5:2@.6 F5:8@.75 | G5:8@.75 E5:8@.6"),
    (10, "F5:4@.75 E5:4@.65 D5:8@.75 | D5:4@.65 C5:4@.6 A4:8@.7"),
    (12, "Bb4:4@.6 D5:4@.7 G5:8@.85 | A5:6@.85 Bb5:2@.7 C6:8@1 | Bb5:4@.85 A5:4@.75 F5:8@.75 | G5:8@.7 E5:6@.6"),
]
STRINGS = "F4 F4 A4 G4 F4 F4 Bb4 G4 A4 G4 F4 F4 G4 A4 D5 C5"
BASS_LINE = "D2@.9 . D2@.4 . F2@.7 . D2@.4 . C2@.7 . D2@.4 . A1@.8 . C2@.5 ."
TROLLS = "D4@.8 . . A4@.5 . . D4@.6 . F4@.7 . E4@.5 . D4@.7 . . . C4@.7 . . G4@.5 . . C4@.6 . E4@.6 . D4@.5 . C4@.6 . A3@.5 ."
HEART = "kick@.9 . . . . . kick@.45 . . . . . . . . . kick@.8 . . . . . . . . . kick@.5 . . . . ."
WAR = "tomlow@1 . . tomlow@.5 . . tomhigh@.7 . tomlow@.9 . . tomlow@.45 tomhigh@.5 . tomhigh@.7 . kick+tomlow@1 . . tomlow@.5 . . tomhigh@.7 . tomlow@.9 . tomlow@.5 . snare@.5 . snare@.65 tomhigh@.6"

VOICES = ["SLOOP · KALIMBA", "SLOOP · CELESTA", "SLOOP · HARP", "SLOOP · GLOCKEN", "SLOOP · FM GRAND"]


def phrase_steps(first, text):
    """A phrase laid in the sixteen bars, silent everywhere else."""
    steps = ["."] * (16 * BAR)
    for b, bar in enumerate(text.split("|")):
        t = (first + b) * BAR
        for word in bar.split():
            note, rest = word.split(":")
            length, velocity = rest.split("@")
            steps[t] = f"{note}@{velocity}~{length}"
            t += int(length)
        assert t <= (first + b + 1) * BAR, f"bar {first + b + 1} is too long"
    return steps


def pack(steps):
    out, rest = [], 0
    for s in steps + [None]:
        if s == ".":
            rest += 1
            continue
        if rest:
            out.append(f".*{rest}" if rest > 1 else ".")
        rest = 0
        if s:
            out.append(s)
    return " ".join(out)


def score(N, W):
    N("tempo", "music/clock", bpm=66, swing=0, stepsPerBeat="4")
    N("accords", "music/progression", name="accords", root="D", mode="minor", source="written", numerals=MINOR, chordLength=BAR, center=60, velocity=0.55)
    N("voix", "music/voice-leading", voices=4, low=50, high=69)
    N("nappe", "music/fm-voice", name="nappe", preset="SLOOP · GLASS PAD", reverbSend=0.65, delaySend=0.05)
    N("harpe_arp", "music/arp", mode="updown", rate="1/8", octaves=2, gate=0.8)
    # The harp breathes at the ends of phrases, where the tune does.
    N("harpe_souffle", "music/sections", bars="x*3 . x*3 . x*3 . x*5 .", barLength=BAR, restart=False)
    N("harpe", "music/fm-voice", name="harpe", preset="SLOOP · HARP", reverbSend=0.5, delaySend=0.3, pan=-0.25)
    N("basse", "music/fm-voice", name="basse", preset="Dub Bass", voices=2, reverbSend=0.12)
    W("tempo.clock", "accords.clock")
    W("accords.chords", "voix.sequence")
    W("voix.sequence", "nappe.sequence")
    W("voix.sequence", "harpe_arp.sequence")
    W("harpe_arp.sequence", "harpe_souffle.sequence")
    W("harpe_souffle.sequence", "harpe.sequence")
    W("accords.bass", "basse.sequence")
    tracks = ["nappe", "harpe", "basse"]

    def part(id_, steps, length, voice, **params):
        N(f"{id_}_notes", "music/pattern", steps=steps, length=str(length))
        N(id_, voice, name=id_, level=0, **params)
        W("tempo.clock", f"{id_}_notes.clock")
        W(f"{id_}_notes.sequence", f"{id_}.sequence")
        tracks.append(id_)

    whole = ["."] * (16 * BAR)
    for i, (first, text) in enumerate(PHRASES):
        steps = phrase_steps(first, text)
        whole = [a if a != "." else b for a, b in zip(steps, whole)]
        part(f"theme{i + 1}", pack(steps), 16 * BAR, "music/fm-voice", preset=VOICES[i], reverbSend=0.55, delaySend=0.3, pan=[0.2, 0.3, -0.1, 0.35, 0.1][i])
    part("piano", pack(whole), 16 * BAR, "music/fm-voice", preset="SLOOP · FM GRAND", transpose=-12, reverbSend=0.45, delaySend=0.12, pan=-0.05)
    part("cordes", " ".join(f"{n}@.6~{BAR} .*{BAR - 1}" for n in STRINGS.split()), 16 * BAR, "music/fm-voice", preset="Pad", reverbSend=0.6, pan=0.15)
    part("ombre", f"D2+A2@.7~{4 * BAR} .*{4 * BAR - 1} D2+Eb3@.45~{2 * BAR} .*{2 * BAR - 1} D2+A2@.6~{2 * BAR} .*{2 * BAR - 1}", 8 * BAR, "music/wavetable-voice", preset="Vocal Drone", reverbSend=0.6)
    part("grondement", BASS_LINE, 16, "music/fm-voice", preset="SLOOP · FM BASS", reverbSend=0.15)
    part("tambours", WAR, 32, "music/drum-kit", tune=-4, decay=1.4, reverbSend=0.3)
    part("coeur", HEART, 32, "music/drum-kit", tune=-5, decay=1.6, reverbSend=0.35)
    part("marimba", TROLLS, 32, "music/fm-voice", preset="Felucca · MARIMBA", reverbSend=0.3, delaySend=0.15, pan=-0.15)

    N("sortie_musique", "music/out", master=0.85, delayBeats="0.75", delayFeedback=0.4, delayLevel=0.45, reverbSize=0.9, reverbDamp=0.55, reverbLevel=0.6)
    for i, track in enumerate(tracks):
        W(f"{track}.track", f"sortie_musique.track{i}")


def check():
    """Every long or accented note of the tune belongs to its chord, or colours it, in both harmonies."""
    scale = dict(C=0, D=2, E=4, F=5, G=7, A=9, B=11)
    pc = lambda n: (scale[n[0]] + (-1 if n[1] == "b" else 0)) % 12
    roots = {"i": 2, "VI": 10, "III": 5, "VII": 0, "iv": 7, "v": 9}
    shape = {"i7": (0, 3, 7, 10), "VImaj7": (0, 4, 7, 11), "IIImaj7": (0, 4, 7, 11), "VII": (0, 4, 7), "iv7": (0, 3, 7, 10), "v7": (0, 3, 7, 10)}
    bad = []
    for name, numerals in (("minor", MINOR), ("major", MAJOR)):
        for first, text in PHRASES:
            for b, bar in enumerate(text.split("|")):
                numeral = numerals.split()[first + b]
                root = roots[numeral.replace("maj7", "").replace("7", "")]
                chord = {(root + k) % 12 for k in shape[numeral]} | {(root + 2) % 12, (root + 9) % 12}
                for word in bar.split():
                    note, rest = word.split(":")
                    if int(rest.split("@")[0]) >= 6 and pc(note) not in chord:
                        bad.append((name, first + b + 1, numeral, note))
    return bad


if __name__ == "__main__":
    print(check() or "every held note fits both harmonies")
