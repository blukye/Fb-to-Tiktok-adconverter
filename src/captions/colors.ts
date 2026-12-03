// Caption fills, excluding the purple backing used behind highlighted words.
// Keep in sync with caption_matte.rs, verified by the exported-color tests.
export function captionFill(r: number, g: number, b: number) {
  return (
    Math.min(r, g, b) > 145 ||
    (g > 135 && b > 135 && r < Math.min(g, b) * 0.82) ||
    (r > 160 && g > 145 && b < Math.min(r, g) * 0.72) ||
    (r > 160 && g < r * 0.55 && b < r * 0.55) ||
    (g > 135 && r < g * 0.6 && b < g * 0.65) ||
    (r > 210 && b > 150 && g < r * 0.62 && r >= b * 0.92) ||
    (b > 175 && r < 110 && g < 140)
  );
}
