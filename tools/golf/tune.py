"""The tune of the minigolf: thirty-two bars in G for a tea garden, played four times, never by the same hands.

Written in eighths: a note and how long it is held. `parts` gives, for each instrument, the steps of a Pattern node.
"""
import random

NAMES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
A1 = "B4 . D5 . G5 . F#5 E5 | D5 . B4 . G4 . A4 B4 | C5 . E5 . G5 . E5 . | D5 . . . A4 . B4 C5 | B4 . D5 . G5 . A5 G5 | F#5 . E5 . B4 . . . | C5 . E5 D5 . C5 A4 . | B4 . G4 . . . . -"
A2 = "B4 . D5 . G5 . F#5 E5 | D5 . B4 . G4 . A4 B4 | C5 . E5 . G5 . E5 . | D5 . . . A4 . B4 C5 | D5 . G5 . B5 . A5 G5 | F#5 . E5 . G5 . . . | E5 . C5 D5 . E5 F#5 . | G5 . . . . . - -"
B1 = "E5 . . G5 . E5 C5 . | Eb5 . . G5 . Eb5 C5 . | D5 . . G5 . D5 B4 . | E5 . B4 . G#4 . B4 . | C5 . E5 . A5 . G5 E5 | F#5 . D5 . A4 . C5 . | B4 . D5 . E5 . G5 . | F#5 . E5 . D5 . - -"
MELODY = " | ".join((A1, A2, B1, A2))
HARMONY = [c.split() for c in ("G", "Em", "C", "D7", "G", "Em", "Am D7", "G", "G", "Em", "C", "D7", "G", "Em", "Am D7", "G", "C", "Cm", "G", "E7", "Am", "D7", "G Em", "Am D7", "G", "Em", "C", "D7", "G", "Em", "Am D7", "G")]
CHORDS = {"G": ("G2", "B3 D4 G4"), "Em": ("E2", "B3 E4 G4"), "C": ("C3", "C4 E4 G4"), "Cm": ("C3", "C4 Eb4 G4"), "D7": ("D2", "C4 D4 F#4"), "Am": ("A2", "C4 E4 A4"), "E7": ("E2", "B3 D4 G#4")}
BARS, BAR, ROUNDS = 32, 16, 4


def number(note):
    k = NAMES[note[0]] + note.count("#") - note[1:-1].count("b")
    return k + 12 * int(note[-1]) + 12


def name(n):
    return "C C# D D# E F F# G G# A A# B".split()[n % 12] + str(n // 12 - 1)


def written():
    """The melody as (step, note, steps held)."""
    out = []
    for i, word in enumerate(w for bar in MELODY.split("|") for w in bar.split()):
        if word == ".":
            out[-1][2] += 2
        elif word != "-":
            out.append([i * 2, number(word), 2])
    return out


def parts():
    random.seed(4)
    play = {k: {} for k in ("box", "flute", "harp", "celesta", "bass", "strings")}

    def put(part, step, note, loud, long):
        play[part].setdefault(step, []).append((note, loud, max(1, round(long))))

    tune = written()
    for turn in range(ROUNDS):
        start = turn * BARS * BAR
        for k, (at, note, long) in enumerate(tune):
            bar, beat = at // BAR, at % BAR
            accent = 0.62 + 0.1 * (beat == 0) + random.uniform(-0.04, 0.04)
            half = bar // 8
            if turn == 0 or (turn == 3 and half != 2) or (turn == 1 and half == 2):
                put("box", start + at, note, accent, long + 2)
                if turn == 3 and beat == 0:
                    put("box", start + at, note + 12, accent * 0.4, long)
            if (turn == 1 and half != 2) or (turn == 3 and half == 2):
                # Breathed rather than struck: a lower octave, a turn now and then.
                put("flute", start + at, note - 12, accent * 0.85, long)
                if long >= 6 and random.random() < 0.5:
                    put("flute", start + at + long - 2, note - 12 + 2, accent * 0.5, 1)
            if turn == 2:
                # The third time it is only remembered: some of its notes, late, and far up.
                if random.random() < 0.62:
                    put("celesta", start + at + random.choice((0, 0, 2)), note + (12 if random.random() < 0.3 else 0), accent * 0.72, long + 4)
        for bar, chords in enumerate(HARMONY):
            for c, chord in enumerate(chords):
                low, tones = CHORDS[chord][0], [number(t) for t in CHORDS[chord][1].split()]
                at, span = start + bar * BAR + c * 8, BAR // len(chords)
                root = number(low)
                put("bass", at, root, 0.72, 5)
                if span == 16:
                    put("bass", at + (6 if turn == 1 else 8), root + 7 if root < number("B2") else root - 5, 0.56, 4)
                    if bar % 4 == 3:
                        put("bass", at + 14, root + 2, 0.5, 2)
                steps = {0: (2, 6, 10, 14), 1: (0, 3, 6, 10, 12), 2: (0, 2, 4, 6, 8, 10, 12, 14), 3: (2, 4, 6, 10, 12, 14)}[turn]
                for i, s in enumerate(s for s in steps if s < span):
                    if turn in (0, 3):
                        for t in tones if i % 2 == 0 else tones[1:]:
                            put("harp", at + s, t, 0.34 + random.uniform(-0.04, 0.04), 3)
                    else:
                        put("harp", at + s, [*tones, tones[1] + 12, tones[2]][i % 5], 0.42 + random.uniform(-0.05, 0.05), 5)
                if turn in (1, 3) and bar % 2 == 1 and c == 0:
                    for i, t in enumerate((tones[0] + 12, tones[1] + 12, tones[2] + 12)):
                        put("celesta", at + 10 + i * 2, t + 12 if i == 2 else t, 0.34, 5)
                if turn != 0:
                    for t in (root + 12, *tones[1:]):
                        put("strings", at, t, 0.34 if turn < 3 else 0.42, span)
    out = {}
    for part, notes in play.items():
        line = ["."] * (ROUNDS * BARS * BAR)
        for step, struck in notes.items():
            if step < len(line):
                line[step] = f"{'+'.join(name(n) for n in sorted({n for n, *_ in struck}))}@{max(l for _, l, _ in struck):.2f}~{max(d for *_, d in struck)}"
        out[part] = " ".join(line)
    return out


if __name__ == "__main__":
    for bar in range(BARS):
        struck = {n % 12 for at, n, _ in written() if at // BAR == bar and at % 8 == 0}
        known = {number(t) % 12 for ch in HARMONY[bar] for t in CHORDS[ch][1].split()}
        if struck - known:
            print("bar", bar + 1, HARMONY[bar], "leans on", [name(n + 60) for n in struck - known])
