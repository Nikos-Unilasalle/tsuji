/** Whole islands to start from: picked in the Landscape's "Start From", then changed card by card. */
export const LANDSCAPE_PRESETS: Record<string, { features: string; size: number; resolution: number }> = {
  meadow: {
    size: 260, resolution: 256,
    features: `base -8
island 0 0 105 100 4 0.2 0.14
noise 1.6 0.03 4
mountain -30 -55 48 34 0.6
mountain 45 -40 30 16 0.5
flat 0 22 14 NaN 12
carve 3 1.6 5 | -12 -30, -26 0, -22 34, -36 70, -40 110
trail 2.2 4 1 | 0 22, 14 2, 10 -18, 26 -30
paint meadow 4 20 46 18 1
paint moss -30 -55 34 14 1
paintline path 0.9 1.1 0.7 | 0 22, 14 2, 10 -18, 26 -30
paintheight sand -20 1.6 1`,
  },
  volcano: {
    size: 320, resolution: 256,
    features: `base -10
island 0 0 130 125 4 0.18 0.16
noise 2 0.03 4
mountain 0 -20 85 70 0.3
crater 0 -20 18 44 9
rough 55 55 40 3 0.1
trail 3 6 1 | 0 90, 40 70, 60 20, 45 -25, 20 -22
paint ash 0 -20 78 18 1
paint lava 0 -20 26 10 1
paint moss 55 55 40 14 1
paintheight sand -20 1.8 1`,
  },
  cliffs: {
    size: 300, resolution: 256,
    features: `base -12
island 0 0 120 115 4 0.16 0.12
noise 1.8 0.03 4
terrace 22 4 5 | -90 -80, 0 -95, 90 -70, 80 -10, 20 5, -60 -5
mountain -30 -55 40 22 0.6
carve 4 2 5 | 10 -80, 14 -30, 12 2
trail 3 5 1 | -50 40 5, -72 20 10, -78 -6 18, -66 -20 24
paint moss 0 -45 80 20 1
paint meadow 0 45 60 20 1
paintheight sand -20 1.8 1`,
  },
  winter: {
    size: 260, resolution: 256,
    features: `base -8
island 0 0 105 100 4 0.2 0.14
noise 2.4 0.03 4
mountain -35 -40 50 42 0.65
mountain 40 -50 40 34 0.65
trail 2.4 5 1 | 0 60, 4 20, -4 -20, 2 -60
paint snow 0 0 120 10 1
paint ice 0 -75 30 14 1
paintheight sand -20 1 0.8`,
  },
  flat: { size: 160, resolution: 128, features: `base 1\nnoise 0.6 0.05 3\npaint meadow 0 0 60 20 1` },
};
