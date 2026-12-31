"""The lullaby of The Keeper's Memory: forty bars of three beats in F, in nine parts that come in one memory at a time.

A bar is twelve steps. Bars are written "step:note@loudness~length". The music box knows its tune badly at first: what it
has lost is a part of its own, "found", which comes back with the furniture of the kitchen.
"""
BAR = 12
CHORDS = ("F Dm Bb C F Dm Gm F "      # the tune
          "F Dm Bb C F Bb C F "       # again, higher
          "Dm Am Bb F Gm Dm Bbm C7 "  # its other side
          "F Dm Bb C F Bbm C F "      # once more
          "F Am Bb C Dm Am Gm C7").split()  # the box winds on by itself, and the others sing
TONES = {"F": "F A C", "Dm": "D F A", "Bb": "Bb D F", "C": "C E G", "Gm": "G Bb D", "Am": "A C E", "Bbm": "Bb Db F", "C7": "C E G Bb"}

TUNE = [
    "0:C3 4:A3 10:G3", "0:F3 6:E3 8:D3", "0:D3 4:Bb3 10:A3", "0:G3 8:E3 10:F3", "0:A3 6:C4 8:A3", "0:D3 4:F3 8:A3", "0:G3 4:Bb3 6:A3 8:G3 10:E3", "0:F3",
    "0:C3 4:A3 10:G3", "0:F3 6:E3 8:D3", "0:D3 4:Bb3 10:A3", "0:C4 6:Bb3 8:A3 10:G3", "0:A3 4:C4 8:F4", "0:D4 4:C4 8:Bb3", "0:G3 4:A3 6:G3 8:E3", "0:F3",
    "0:A3 4:D4 8:C4", "0:C4 4:A3 8:E3", "0:D3 4:F3 8:Bb3", "0:A3 6:G3 8:F3", "0:G3 4:Bb3 8:D4", "0:D4 4:A3 8:F3", "0:Db4 4:Bb3 8:F3", "0:E3 4:G3 8:Bb3",
    "0:C3 4:A3 10:G3", "0:F3 6:E3 8:D3", "0:D3 4:Bb3 10:A3", "0:C4 6:Bb3 8:A3 10:G3", "0:A3 4:C4 8:F4", "0:Db4 4:C4 8:Bb3", "0:G3 4:A3 6:G3 8:E3", "0:F3",
    "0:C3 4:A3", "", "0:D3 4:Bb3", "", "0:D3 4:A3", "", "0:G3 4:Bb3", "8:E3",
]
# What it never forgot: where each bar begins, and the leap the whole tune is made of.
KNOWN = lambda bar, at: at == 0 or (bar % 8 in (0, 2) and at == 4) or bar >= 32
LEAPS = {"F": "F3 C4 A4 C5 A4 C4", "Dm": "D3 A3 F4 A4 F4 A3", "Bb": "Bb2 F3 D4 F4 D4 F3", "C": "C3 G3 E4 G4 E4 G3", "Gm": "G2 D3 Bb3 D4 Bb3 D3", "Am": "A2 E3 C4 E4 C4 E3", "Bbm": "Bb2 F3 Db4 F4 Db4 F3", "C7": "C3 G3 E4 Bb4 E4 G3"}
LOW = {"F": "F2 C2", "Dm": "D2 A2", "Bb": "Bb1 F2", "C": "C2 G2", "Gm": "G2 D2", "Am": "A1 E2", "Bbm": "Bb1 F2", "C7": "C2 G2"}
WIDE = {"F": "F3 C4 A4", "Dm": "F3 D4 A4", "Bb": "F3 D4 Bb4", "C": "G3 C4 E4", "Gm": "G3 D4 Bb4", "Am": "E3 C4 A4", "Bbm": "F3 Db4 Bb4", "C7": "G3 E4 Bb4"}

# Ida: a celesta that answers where the tune draws breath, then sings by itself.
CELESTA = [
    "", "6:A5 8:D6 10:F6", "", "2:E6 4:G6 6:E6", "", "2:D6 6:A5 10:D6", "", "4:C6 6:F6 8:A6",
    "8:F6", "6:A5 8:D6 10:F6", "8:D6", "2:E6 4:G6", "2:F6 6:A6", "6:F6 10:D6", "10:G6", "4:A6 6:F6 8:C6",
    "2:F6 6:A6 10:F6", "2:E6 6:C6 10:A5", "2:D6 6:F6 10:D6", "2:C6 4:F6 6:A6", "2:D6 6:G6 10:Bb6", "2:F6 6:D6 10:A5", "2:F6 6:Db6 10:Bb5", "2:C6 6:E6 10:G6",
    "8:F6", "6:A5 8:D6 10:F6", "8:D6", "2:E6 4:G6", "2:F6 6:A6", "6:F6 10:Db6", "10:G6", "4:A6 6:F6 8:C6",
    "0:C6 2:D6 4:C6 6:A5 8:F5", "0:E6 4:C6 8:A5", "0:D6 2:C6 4:Bb5 8:F5", "0:G5 4:C6 8:E6", "0:F6 2:E6 4:D6 8:A5", "0:C6 4:E6 8:C6", "0:Bb5 2:C6 4:D6 8:G6", "0:E6 4:C6 8:Bb5",
]
# The sea: a melodica that holds long notes under the tune, as a concertina would on deck, then leads.
MELODICA = [
    "0:A4~12", "0:A4~12", "0:Bb4~8 8:D5~4", "0:C5~12", "0:C5~8 8:A4~4", "0:A4~12", "0:Bb4~4 4:G4~8", "0:A4~10",
    "0:F4~3 3:G4~1 4:A4~4 8:C5~4", "0:D5~8 8:A4~4", "0:Bb4~3 3:A4~1 4:Bb4~4 8:F4~4", "0:G4~8 8:C5~4", "0:C5~3 3:D5~1 4:C5~4 8:A4~4", "0:Bb4~8 8:F4~4", "0:G4~6 6:Bb4~2 8:G4~4", "0:A4~10",
    "0:F4~8 8:G4~4", "0:E4~12", "0:F4~8 8:D4~4", "0:C4~4 4:F4~8", "0:G4~8 8:Bb4~4", "0:A4~12", "0:Bb4~8 8:Db5~4", "0:C5~8 8:Bb4~4",
    "0:F4~3 3:G4~1 4:A4~4 8:C5~4", "0:D5~8 8:A4~4", "0:Bb4~3 3:A4~1 4:Bb4~4 8:F4~4", "0:G4~8 8:C5~4", "0:C5~3 3:D5~1 4:C5~4 8:A4~4", "0:Bb4~8 8:F4~4", "0:G4~6 6:Bb4~2 8:G4~4", "0:A4~10",
    "0:A4~4 4:C5~6 10:D5~2", "0:C5~8 8:E5~4", "0:D5~6 6:C5~2 8:Bb4~4", "0:C5~4 4:G4~8", "0:F4~4 4:A4~4 8:D5~4", "0:C5~6 6:A4~6", "0:Bb4~4 4:A4~4 8:G4~4", "0:G4~8 8:E4~4",
]


def words(bar):
    """(step, note, length or None) of each word of a bar."""
    out = []
    for word in bar.split():
        at, note = word.split(":")
        note, _, long = note.partition("~")
        out.append((int(at), note, int(long) if long else None))
    return out


def line(bars, loud, long=None, soft=()):
    """Bars as the text of a Pattern. A note without a length lasts until the next, or `long` steps. `soft`: (bar, step)."""
    steps = []
    for b, bar in enumerate(bars):
        cells = ["."] * BAR
        notes = words(bar)
        for i, (at, note, held) in enumerate(notes):
            until = (notes[i + 1][0] if i + 1 < len(notes) else BAR) - at
            # The first of the three beats weighs more, and a phrase swells to its fifth bar and falls.
            weight = loud * (1 if at == 0 else 0.86 if at % 4 == 0 else 0.76) * (0.88 + 0.12 * [0, 0.3, 0.6, 0.7, 1, 0.8, 0.5, 0][b % 8])
            weight *= 0.55 if (b, at) in soft else 1
            cells[at] = f"{note}@{weight:.2f}~{held or long or until}"
        steps += cells
    return " ".join(steps)


def parts():
    """Name → text of the Pattern."""
    known, found, tines = [], [], set()
    for b, bar in enumerate(TUNE):
        notes = words(bar)
        known.append(" ".join(f"{at}:{n}" for at, n, _ in notes if KNOWN(b, at)))
        lost = {at: n for at, n, _ in notes if not KNOWN(b, at)}
        # The tune is low, so two tines of the chord twinkle over it, softly, where it leaves room.
        over = [n + "4" for n in TONES[CHORDS[b]].split()]
        if b < 32:
            for at, n in ((2, over[1]), (6, over[2])):
                if at not in lost:
                    lost[at] = n
                    tines.add((b, at))
        found.append(" ".join(f"{at}:{n}" for at, n in sorted(lost.items())))
    harp = [" ".join(f"{i * 2}:{n}" for i, n in enumerate(LEAPS[c].split())) for c in CHORDS]
    strings = [f"0:{WIDE[c].replace(' ', '+')}~12" for c in CHORDS]
    bass = [f"0:{LOW[c].split()[0]}~7 8:{LOW[c].split()[1]}~4" for c in CHORDS]
    # Bells for the end: the tune an octave up, its first beats only.
    up = lambda n: n[:-1] + str(int(n[-1]) + 1)
    glint = [" ".join(f"{at}:{up(n)}" for at, n, _ in words(bar) if at in (0, 4)) for bar in TUNE]
    out = {"known": line(known, 0.8, 8), "found": line(found, 0.62, 6, tines), "harp": line(harp, 0.55, 5), "celesta": line(CELESTA, 0.6, 5), "melodica": line(MELODICA, 0.62),
           "strings": line(strings, 0.6), "bass": line(bass, 0.75), "glint": line(glint, 0.5, 6)}
    assert len(CHORDS) == len(TUNE) == len(CELESTA) == len(MELODICA) == 40
    for name, text in out.items():
        assert len(text.split()) == 40 * BAR, (name, len(text.split()))
    return out


if __name__ == "__main__":
    # What is on a beat belongs to its chord, or passes by step.
    for name, bars in (("tune", TUNE), ("celesta", CELESTA), ("melodica", MELODICA)):
        for b, bar in enumerate(bars):
            for at, note, _ in words(bar):
                if at == 0 and note[:-1] not in TONES[CHORDS[b]].split():
                    print(name, "bar", b + 1, CHORDS[b], note, "on the first beat")
    parts()
