/**
 * Style presets for the AI Texture node. A preset never replaces the user's
 * prompt — it is appended as modifiers ("…, in the style of …") so the
 * subject stays theirs and the preset sets the look. `negative` lists what
 * the style should avoid; models without a negative prompt get it folded in
 * as "no …".
 */
export interface TextureStyle {
  id: string;
  label: string;
  group: string;
  modifiers: string;
  negative?: string;
}

export const TEXTURE_STYLES: TextureStyle[] = [
  { id: "none", label: "None (prompt only)", group: "—", modifiers: "" },

  // Realistic materials — scanned-surface look, made for PBR use.
  { id: "photo-scan", label: "Photo Scan", group: "Material", modifiers: "high-resolution photogrammetry scan, physically accurate surface detail, neutral colour balance, 8k material", negative: "text, logo, people" },
  { id: "stone", label: "Natural Stone", group: "Material", modifiers: "natural stone surface, weathered rock, mineral grain, cracks and pores, realistic", negative: "text" },
  { id: "marble", label: "Polished Marble", group: "Material", modifiers: "polished marble slab, elegant veins, subtle translucency, luxury interior material" },
  { id: "wood", label: "Wood Grain", group: "Material", modifiers: "natural wood grain, planks, visible growth rings and knots, matte varnish" },
  { id: "metal-worn", label: "Worn Metal", group: "Material", modifiers: "worn painted metal, scratches, rust patches, chipped paint, industrial" },
  { id: "brushed-metal", label: "Brushed Metal", group: "Material", modifiers: "brushed stainless steel, fine anisotropic streaks, clean industrial finish" },
  { id: "fabric", label: "Woven Fabric", group: "Material", modifiers: "close-up woven fabric, visible threads, linen weave, soft textile" },
  { id: "leather", label: "Leather", group: "Material", modifiers: "full-grain leather, natural creases and pores, rich patina" },
  { id: "concrete", label: "Raw Concrete", group: "Material", modifiers: "raw cast concrete, formwork marks, air bubbles, brutalist surface" },
  { id: "terrain", label: "Ground / Terrain", group: "Material", modifiers: "top-down ground surface, soil, pebbles, dry leaves, natural terrain texture" },
  { id: "organic", label: "Organic / Biological", group: "Material", modifiers: "organic biological surface, cells, membranes, veins, macro photography" },

  // Painting
  { id: "watercolor", label: "Watercolor", group: "Painting", modifiers: "watercolor painting, wet-on-wet washes, pigment blooms, soft bleeding edges, cold-press paper texture" },
  { id: "oil", label: "Oil Painting", group: "Painting", modifiers: "oil painting, thick impasto brushstrokes, rich layered colour, canvas texture" },
  { id: "gouache", label: "Gouache", group: "Painting", modifiers: "gouache painting, flat opaque colour areas, matte finish, visible brush marks" },
  { id: "ink-wash", label: "Ink Wash (Sumi-e)", group: "Painting", modifiers: "sumi-e ink wash painting, expressive black ink, rice paper, minimal zen composition" },
  { id: "impressionist", label: "Impressionist", group: "Painting", modifiers: "impressionist painting, broken colour, dappled light, short visible brushstrokes, Monet-like" },
  { id: "expressionist", label: "Expressionist", group: "Painting", modifiers: "expressionist painting, bold distorted forms, intense emotional colour, raw brushwork" },
  { id: "fresco", label: "Fresco", group: "Painting", modifiers: "aged fresco painting on plaster, faded pigments, cracked surface, renaissance" },
  { id: "pastel", label: "Soft Pastel", group: "Painting", modifiers: "soft pastel drawing, chalky texture, blended colours, toned paper" },

  // Drawing & print
  { id: "pencil", label: "Pencil Sketch", group: "Drawing & Print", modifiers: "graphite pencil sketch, cross-hatching, construction lines, sketchbook paper" },
  { id: "charcoal", label: "Charcoal", group: "Drawing & Print", modifiers: "charcoal drawing, smudged dark tones, expressive strokes, textured paper" },
  { id: "engraving", label: "Engraving", group: "Drawing & Print", modifiers: "copperplate engraving, fine line hatching, vintage etching, monochrome" },
  { id: "woodcut", label: "Woodcut", group: "Drawing & Print", modifiers: "woodcut print, bold carved lines, high contrast black and white, wood grain in the ink" },
  { id: "linocut", label: "Linocut", group: "Drawing & Print", modifiers: "linocut print, chunky carved shapes, limited palette, ink texture" },
  { id: "risograph", label: "Risograph", group: "Drawing & Print", modifiers: "risograph print, grainy spot colours, slight misregistration, halftone texture" },
  { id: "blueprint", label: "Blueprint", group: "Drawing & Print", modifiers: "technical blueprint, white line drawing on deep blue, grid, annotations style lines" },

  // Illustration
  { id: "anime", label: "Anime", group: "Illustration", modifiers: "anime background art, cel shading, clean lineart, vibrant colours, Studio Ghibli inspired" },
  { id: "comic", label: "Comic Book", group: "Illustration", modifiers: "comic book art, bold ink outlines, Ben-Day dots, dynamic flat colours" },
  { id: "storybook", label: "Storybook", group: "Illustration", modifiers: "children's storybook illustration, whimsical, soft textured colours, hand-painted" },
  { id: "ukiyo-e", label: "Ukiyo-e", group: "Illustration", modifiers: "ukiyo-e Japanese woodblock print, flat colour, elegant outlines, Hokusai style" },
  { id: "art-nouveau", label: "Art Nouveau", group: "Illustration", modifiers: "Art Nouveau illustration, flowing organic lines, floral ornament, Mucha style" },
  { id: "flat-vector", label: "Flat Vector", group: "Illustration", modifiers: "flat vector illustration, clean geometric shapes, limited palette, no gradients" },
  { id: "low-poly", label: "Low Poly", group: "Illustration", modifiers: "low poly art, faceted triangles, flat shaded facets, geometric" },

  // Graphic & pattern
  { id: "pop-art", label: "Pop Art", group: "Graphic & Pattern", modifiers: "pop art, bold saturated colours, halftone dots, Warhol and Lichtenstein inspired" },
  { id: "bauhaus", label: "Bauhaus", group: "Graphic & Pattern", modifiers: "Bauhaus graphic design, primary colours, circles squares and triangles, modernist composition" },
  { id: "memphis", label: "Memphis", group: "Graphic & Pattern", modifiers: "Memphis design pattern, squiggles, confetti shapes, bold pastel and black, 1980s" },
  { id: "op-art", label: "Op Art", group: "Graphic & Pattern", modifiers: "op art, optical illusion, black and white geometric moiré, Vasarely style" },
  { id: "psychedelic", label: "Psychedelic", group: "Graphic & Pattern", modifiers: "psychedelic 1960s poster art, swirling liquid shapes, neon saturated colours" },
  { id: "art-deco", label: "Art Deco", group: "Graphic & Pattern", modifiers: "Art Deco pattern, gold and black, geometric fans and sunbursts, luxurious 1920s" },
  { id: "islamic", label: "Islamic Geometric", group: "Graphic & Pattern", modifiers: "Islamic geometric pattern, interlaced star polygons, girih tiles, intricate symmetry" },
  { id: "celtic", label: "Celtic Knotwork", group: "Graphic & Pattern", modifiers: "Celtic knotwork, interwoven ribbons, illuminated manuscript ornament" },
  { id: "morris", label: "William Morris", group: "Graphic & Pattern", modifiers: "William Morris wallpaper, Arts and Crafts floral pattern, intertwined leaves and birds" },
  { id: "azulejo", label: "Azulejo Tiles", group: "Graphic & Pattern", modifiers: "Portuguese azulejo tiles, cobalt blue on white glazed ceramic, ornamental" },

  // Craft
  { id: "stained-glass", label: "Stained Glass", group: "Craft", modifiers: "stained glass window, leaded outlines, jewel-toned translucent glass, backlit" },
  { id: "mosaic", label: "Mosaic", group: "Craft", modifiers: "Roman mosaic, small tesserae tiles, grout lines, ancient" },
  { id: "embroidery", label: "Embroidery", group: "Craft", modifiers: "hand embroidery, satin stitch and french knots, thread texture on linen" },
  { id: "knit", label: "Knitted Wool", group: "Craft", modifiers: "knitted wool, cable knit stitches, cosy yarn texture" },
  { id: "papercut", label: "Paper Cut", group: "Craft", modifiers: "layered paper cut art, soft drop shadows between layers, handcrafted" },
  { id: "clay", label: "Clay / Plasticine", group: "Craft", modifiers: "plasticine claymation, fingerprints in the clay, soft rounded forms, handmade" },
  { id: "ceramic", label: "Glazed Ceramic", group: "Craft", modifiers: "glazed ceramic, crackle glaze, drips and pooling, kiln-fired" },

  // Digital & sci-fi
  { id: "pixel-art", label: "Pixel Art", group: "Digital & Sci-fi", modifiers: "pixel art, crisp 16-bit pixels, limited palette, no anti-aliasing" },
  { id: "game-boy", label: "Game Boy", group: "Digital & Sci-fi", modifiers: "Game Boy 4-colour green palette pixel art, dithering, retro handheld" },
  { id: "vaporwave", label: "Vaporwave", group: "Digital & Sci-fi", modifiers: "vaporwave aesthetic, pink and cyan gradients, grids, retro 90s digital" },
  { id: "cyberpunk", label: "Cyberpunk Neon", group: "Digital & Sci-fi", modifiers: "cyberpunk, glowing neon signs, wet reflective surfaces, magenta and cyan" },
  { id: "circuit", label: "Circuit Board", group: "Digital & Sci-fi", modifiers: "printed circuit board, copper traces, solder pads, green PCB, macro" },
  { id: "holographic", label: "Holographic", group: "Digital & Sci-fi", modifiers: "holographic iridescent foil, rainbow interference colours, glossy" },
  { id: "glitch", label: "Glitch", group: "Digital & Sci-fi", modifiers: "digital glitch art, RGB channel shift, scanlines, data moshing" },
  { id: "sci-fi-panel", label: "Sci-fi Hull Panels", group: "Digital & Sci-fi", modifiers: "sci-fi spaceship hull panels, greebles, panel lines, vents and decals" },

  // Atmosphere
  { id: "fantasy", label: "Dark Fantasy", group: "Mood", modifiers: "dark fantasy, ancient runes, mystical, dramatic moody palette" },
  { id: "dreamy", label: "Dreamy Pastel", group: "Mood", modifiers: "dreamy pastel palette, soft glow, ethereal, gentle gradients" },
  { id: "noir", label: "Noir", group: "Mood", modifiers: "film noir, high contrast black and white, deep shadows, grain" },
  { id: "vintage", label: "Vintage Faded", group: "Mood", modifiers: "vintage faded colours, aged paper, foxing stains, 1950s print" },
];

/** What makes an image usable as a repeating surface texture. */
export const TILEABLE_MODIFIERS =
  "seamless tileable texture, flat top-down orthographic view, edge-to-edge pattern, even diffuse lighting, no cast shadows, no perspective, no vignette";
export const TILEABLE_NEGATIVE = "border, frame, vignette, perspective, horizon, text, watermark";

export function findTextureStyle(id: string): TextureStyle {
  return TEXTURE_STYLES.find((s) => s.id === id) ?? TEXTURE_STYLES[0];
}

/** Final prompt: the user's subject, then the style, then the tiling constraints; negatives folded in as "no …". */
export function buildTexturePrompt(subject: string, styleId: string, tileable: boolean): string {
  const style = findTextureStyle(styleId);
  const parts = [subject.trim()];
  if (style.modifiers) parts.push(style.modifiers);
  if (tileable) parts.push(TILEABLE_MODIFIERS);
  const negatives = [style.negative, tileable ? TILEABLE_NEGATIVE : ""].filter(Boolean).join(", ");
  if (negatives) parts.push(`avoid: ${negatives}`);
  return parts.filter(Boolean).join(", ");
}
