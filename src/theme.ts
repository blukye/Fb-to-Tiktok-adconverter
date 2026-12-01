import type { CSSProperties } from "react";

export const DEFAULT_ACCENT = "#c8dba5";
export const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

export function hexToHsv(hex: string) {
  const [r, g, b] = [1, 3, 5].map(
    (offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255,
  );
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min;
  let h =
    delta === 0
      ? 0
      : max === r
        ? ((g - b) / delta) % 6
        : max === g
          ? (b - r) / delta + 2
          : (r - g) / delta + 4;
  h = (h * 60 + 360) % 360;
  return { h, s: max === 0 ? 0 : (delta / max) * 100, v: max * 100 };
}

export function hsvToHex(h: number, s: number, v: number) {
  const c = ((v / 100) * s) / 100;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v / 100 - c;
  const rgb =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return (
    "#" +
    rgb
      .map((n) =>
        Math.round((n + m) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

export function accentTheme(color: string): CSSProperties {
  const rgb = [1, 3, 5].map((offset) =>
    parseInt(color.slice(offset, offset + 2), 16),
  );
  const mix = (target: number, amount: number) =>
    "#" +
    rgb
      .map((n) =>
        Math.round(n + (target - n) * amount)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");
  const linear = rgb.map((n) =>
    n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4,
  );
  const luminance =
    linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  return {
    "--accent": color,
    "--accent-ink": luminance > 0.179 ? "#111111" : "#ffffff",
    "--accent-soft": mix(255, 0.73),
    "--accent-wash": mix(255, 0.92),
    "--accent-border": mix(0, 0.22),
    "--accent-deep": mix(0, 0.65),
    "--accent-shadow": mix(0, 0.25) + "55",
  } as CSSProperties;
}
