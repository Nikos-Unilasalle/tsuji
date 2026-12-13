/**
 * Style presets for the AI Texture node. A preset is a rendering style —
 * photoreal, stylized, digital painting, pencil… — never a material: what the
 * texture depicts comes from the user's prompt, the preset only says how it is
 * rendered. It is appended as modifiers after the subject. `negative` lists
 * what the style should avoid; models without a negative prompt get it folded
 * in as "avoid: …".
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

  // Realistic
  { id: "photoreal", label: "Photorealistic", group: "Realistic", modifiers: "photorealistic, high-resolution photograph, physically accurate detail, natural colour, sharp focus", negative: "illustration, painting, cartoon, text" },
  { id: "pbr-scan", label: "PBR Scan", group: "Realistic", modifiers: "photogrammetry scan, physically based albedo, neutral flat lighting, calibrated colour, 8k detail", negative: "shadows, highlights, text" },
  { id: "macro", label: "Macro Photo", group: "Realistic", modifiers: "macro photography, extreme close-up detail, crisp micro texture, soft diffuse light" },
  { id: "cinematic", label: "Cinematic", group: "Realistic", modifiers: "cinematic film still, dramatic lighting, rich colour grading, subtle film grain" },
  { id: "hyperreal", label: "Hyperrealistic", group: "Realistic", modifiers: "hyperrealistic, ultra-detailed, heightened texture and contrast, studio quality" },
  { id: "vintage-photo", label: "Vintage Photo", group: "Realistic", modifiers: "vintage analog photograph, faded colours, film grain, light leaks, 1970s" },

  // Stylized 3D
  { id: "stylized", label: "Stylized", group: "Stylized", modifiers: "stylized game art, simplified shapes, exaggerated forms, clean readable detail, hand-crafted look" },
  { id: "hand-painted", label: "Hand-painted Game Texture", group: "Stylized", modifiers: "hand-painted game texture, painted highlights and shadows, soft brush strokes, World of Warcraft style" },
  { id: "toon", label: "Toon / Cel Shaded", group: "Stylized", modifiers: "cel shaded toon style, flat colour bands, crisp outlines, cartoon render" },
  { id: "pixar", label: "3D Animation Film", group: "Stylized", modifiers: "3D animated film look, soft subsurface shading, appealing rounded forms, vivid friendly colours" },
  { id: "clay-render", label: "Clay Render", group: "Stylized", modifiers: "clay render, matte sculpted material, soft ambient occlusion, handmade feel" },
  { id: "low-poly", label: "Low Poly", group: "Stylized", modifiers: "low poly style, faceted flat-shaded triangles, geometric simplification" },
  { id: "voxel", label: "Voxel", group: "Stylized", modifiers: "voxel art, small cubes, blocky stepped forms, clean colours" },

  // Digital painting
  { id: "digital-painting", label: "Digital Painting", group: "Digital Painting", modifiers: "digital painting, painterly brushwork, rich colour, concept art quality" },
  { id: "concept-art", label: "Concept Art", group: "Digital Painting", modifiers: "concept art, loose expressive strokes, atmospheric, matte painting quality" },
  { id: "matte-painting", label: "Matte Painting", group: "Digital Painting", modifiers: "matte painting, realistic yet painted, soft atmospheric depth, epic" },
  { id: "speedpaint", label: "Speed Paint", group: "Digital Painting", modifiers: "speed painting, bold rough brush strokes, blocked-in shapes, energetic" },
  { id: "semi-real", label: "Semi-realistic", group: "Digital Painting", modifiers: "semi-realistic digital art, painted detail, soft rendering, illustrative realism" },

  // Traditional painting
  { id: "watercolor", label: "Watercolor", group: "Painting", modifiers: "watercolor painting, wet-on-wet washes, pigment blooms, soft bleeding edges, paper texture" },
  { id: "oil", label: "Oil Painting", group: "Painting", modifiers: "oil painting, thick impasto brushstrokes, rich layered colour, canvas texture" },
  { id: "gouache", label: "Gouache", group: "Painting", modifiers: "gouache painting, flat opaque colour, matte finish, visible brush marks" },
  { id: "acrylic", label: "Acrylic", group: "Painting", modifiers: "acrylic painting, vivid opaque colour, confident brushwork" },
  { id: "impressionist", label: "Impressionist", group: "Painting", modifiers: "impressionist painting, broken colour, dappled light, short visible brushstrokes" },
  { id: "ink-wash", label: "Ink Wash (Sumi-e)", group: "Painting", modifiers: "sumi-e ink wash painting, expressive black ink, rice paper, minimal" },
  { id: "pastel", label: "Soft Pastel", group: "Painting", modifiers: "soft pastel drawing, chalky texture, blended colours, toned paper" },

  // Drawing
  { id: "pencil", label: "Pencil Sketch", group: "Drawing", modifiers: "graphite pencil drawing, hatching and cross-hatching, sketchbook paper", negative: "colour" },
  { id: "colored-pencil", label: "Coloured Pencil", group: "Drawing", modifiers: "coloured pencil drawing, layered strokes, paper grain showing through" },
  { id: "charcoal", label: "Charcoal", group: "Drawing", modifiers: "charcoal drawing, smudged dark tones, expressive strokes, textured paper" },
  { id: "ink", label: "Ink Drawing", group: "Drawing", modifiers: "pen and ink drawing, fine linework, stippling and hatching, black ink on white" },
  { id: "line-art", label: "Line Art", group: "Drawing", modifiers: "clean line art, uniform outlines, no shading, white background" },
  { id: "blueprint", label: "Technical Drawing", group: "Drawing", modifiers: "technical blueprint drawing, white lines on deep blue, precise construction lines" },

  // Illustration
  { id: "flat-vector", label: "Flat Vector", group: "Illustration", modifiers: "flat vector illustration, clean geometric shapes, limited palette, no gradients" },
  { id: "anime", label: "Anime", group: "Illustration", modifiers: "anime art style, cel shading, clean lineart, vibrant colours, Ghibli-like backgrounds" },
  { id: "comic", label: "Comic Book", group: "Illustration", modifiers: "comic book art, bold ink outlines, halftone dots, flat colours" },
  { id: "storybook", label: "Storybook", group: "Illustration", modifiers: "children's storybook illustration, whimsical, soft textured colours" },
  { id: "ukiyo-e", label: "Ukiyo-e", group: "Illustration", modifiers: "ukiyo-e woodblock print style, flat colour, elegant outlines" },
  { id: "art-nouveau", label: "Art Nouveau", group: "Illustration", modifiers: "Art Nouveau style, flowing organic lines, decorative ornament" },

  // Print & graphic
  { id: "woodcut", label: "Woodcut / Linocut", group: "Print & Graphic", modifiers: "woodcut print, bold carved lines, high contrast, ink texture" },
  { id: "engraving", label: "Engraving", group: "Print & Graphic", modifiers: "copperplate engraving, fine line hatching, vintage etching, monochrome" },
  { id: "risograph", label: "Risograph", group: "Print & Graphic", modifiers: "risograph print, grainy spot colours, slight misregistration" },
  { id: "screenprint", label: "Screen Print", group: "Print & Graphic", modifiers: "screen print, flat layered spot colours, poster style" },
  { id: "pop-art", label: "Pop Art", group: "Print & Graphic", modifiers: "pop art, bold saturated colours, halftone dots" },
  { id: "pixel-art", label: "Pixel Art", group: "Print & Graphic", modifiers: "pixel art, crisp pixels, limited palette, no anti-aliasing" },

  // Mood
  { id: "dark-fantasy", label: "Dark Fantasy", group: "Mood", modifiers: "dark fantasy mood, dramatic moody palette, mystical" },
  { id: "dreamy", label: "Dreamy Pastel", group: "Mood", modifiers: "dreamy pastel palette, soft glow, ethereal" },
  { id: "noir", label: "Noir", group: "Mood", modifiers: "high contrast black and white, deep shadows, grain" },
  { id: "neon", label: "Neon / Cyberpunk", group: "Mood", modifiers: "neon glow, magenta and cyan, cyberpunk mood" },
  { id: "muted", label: "Muted / Desaturated", group: "Mood", modifiers: "muted desaturated palette, subtle tones, understated" },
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
