import widths from "../../resources/font-metrics.json" with { type: "json" };
import type { CaptionPlan } from "./detection";
const advance = widths as Record<string, number>;
export const textWidth = (text: string, font: number) =>
  [...text.normalize("NFC")].reduce(
    (sum, c) => sum + (advance[c] ?? 0.7) * font * 1.03,
    0,
  );
export function wrapLines(text: string, font: number, width: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.normalize("NFC").trim().split(/\s+/)) {
    const next = line ? line + " " + word : word;
    if (textWidth(next, font) <= width) {
      line = next;
      continue;
    }
    if (line) {
      lines.push(line);
      line = "";
    }
    for (const c of word) {
      if (line && textWidth(line + c, font) > width) {
        lines.push(line);
        line = "";
      }
      line += c;
    }
  }
  if (line) lines.push(line);
  return lines;
}
export function textPlacement(plan: CaptionPlan) {
  const available = Math.max(
    64,
    2 * Math.min(plan.x * 1080 - 24, 1080 - 24 - plan.x * 1080),
  );
  const width = Math.min((plan.maxWidth ?? 0.8) * 1080, available) - 8;
  let boxWidth = 1,
    boxHeight = plan.fontSize * 1.4,
    sample = "Ă Î Ț Â Ș · Your subtitles";
  for (const cue of plan.cues) {
    const lines = wrapLines(cue.text, plan.fontSize, width);
    const w = Math.max(0, ...lines.map((l) => textWidth(l, plan.fontSize)));
    if (w > boxWidth) {
      boxWidth = w;
      sample = lines.join("\n");
    }
    boxHeight = Math.max(boxHeight, lines.length * plan.fontSize * 1.4 + 16);
  }
  return { boxWidth: boxWidth + 8, boxHeight, sample };
}

export function fittedText(plan: CaptionPlan) {
  if (plan.destination) {
    const b = plan.destination,
      width = Math.max(16, b.w * 1080 - 16),
      height = Math.max(16, b.h * 1920 - 16);
    const longest = Math.max(
      1,
      ...plan.cues.map((c) => textWidth(c.text.replace(/\s+/g, " "), 1)),
    );
    const font = Math.max(
      1,
      Math.floor(Math.min(width / longest, height / 1.4)),
    );
    return {
      font,
      width,
      x: Math.round((b.x + b.w / 2) * 1080),
      y: Math.round((b.y + b.h / 2) * 1920),
      alignment: 5,
    };
  }
  return {
    font: plan.fontSize,
    width:
      Math.min(
        (plan.maxWidth ?? 0.8) * 1080,
        2 * Math.min(plan.x * 1080 - 24, 1080 - 24 - plan.x * 1080),
      ) - 8,
    x: Math.round(plan.x * 1080),
    y: Math.round(plan.y * 1920),
    alignment: 2,
  };
}
