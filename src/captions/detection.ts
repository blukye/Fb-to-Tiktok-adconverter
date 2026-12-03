import { captionFill } from "./colors.ts";
import { boxBounds } from "./layout.ts";
import { decode, encode } from "fast-png";
import type { Worker, Line } from "tesseract.js";
export type CaptionWord = {
  text: string;
  confidence: number;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type CaptionCue = {
  start: number;
  end: number;
  text: string;
  confidence: number;
  words?: CaptionWord[];
  x: number;
  y: number;
  w: number;
  h: number;
};
export type CaptionPlan = {
  enabled: boolean;
  method?: "pixels" | "text";
  destination?: { x: number; y: number; w: number; h: number };
  sourceAreaManual?: boolean;
  region?: { x: number; y: number; w: number; h: number };
  cues: CaptionCue[];
  detections?: CaptionCue[];
  x: number;
  y: number;
  fontSize: number;
  maxWidth?: number;
  repair: boolean;
};
export type ScanFrame = {
  time: number;
  image: string;
  width: number;
  height: number;
};
export const defaultPlan = (): CaptionPlan => ({
  enabled: true,
  method: "pixels",
  region: { x: 0.1, y: 0.9, w: 0.8, h: 0.085 },
  cues: [],
  x: 0.45,
  y: 0.65,
  fontSize: 48,
  repair: true,
});
const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toUpperCase();
function similar(a: string, b: string) {
  a = normalize(a);
  b = normalize(b);
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 6)
    return false;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        row[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    previous = row;
  }
  return previous[b.length] / Math.max(a.length, b.length) < 0.13;
}
// Highlighted words are normalized for OCR only; exported colors are untouched here.
function uniformText(image: string): string {
  const encoded = image.slice(image.indexOf(",") + 1);
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const png = decode(bytes);
  const channels = png.channels;
  if (png.depth !== 8 || channels < 3) return image;
  for (
    let y = Math.floor(png.height * ((0.72 - 0.55) / 0.45));
    y < png.height;
    y++
  )
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * channels,
        r = png.data[i],
        g = png.data[i + 1],
        b = png.data[i + 2];
      const min = Math.min(r, g, b),
        max = Math.max(r, g, b);
      // Normalize antialiased color fringes too. Leaving a dark red edge
      // around a whitened fill can make OCR drop an otherwise clear letter.
      const value = captionFill(r, g, b) && max - min > 85 ? 255 : max;
      png.data[i] = value;
      png.data[i + 1] = value;
      png.data[i + 2] = value;
    }
  const result = encode(png);
  let binary = "";
  for (let i = 0; i < result.length; i += 32768)
    binary += String.fromCharCode(...result.subarray(i, i + 32768));
  return "data:image/png;base64," + btoa(binary);
}
export async function analyzeFrames(
  frames: ScanFrame[],
  duration: number,
  worker: Pick<Worker, "recognize">,
  progress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<CaptionCue[]> {
  const cues: CaptionCue[] = [];
  const step = frames.length > 1 ? frames[1].time - frames[0].time : 0.25;
  for (let index = 0; index < frames.length; index++) {
    if (signal?.aborted) throw new DOMException("Scan cancelled", "AbortError");
    const frame = frames[index];
    const image = uniformText(frame.image);
    const recognize = async (rectangle?: {
      left: number;
      top: number;
      width: number;
      height: number;
    }) => {
      if (signal?.aborted)
        throw new DOMException("Scan cancelled", "AbortError");
      let onAbort: (() => void) | undefined;
      const recognition = worker.recognize(
        image,
        rectangle ? { rectangle } : {},
        { blocks: true },
      );
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () =>
          reject(new DOMException("Scan cancelled", "AbortError"));
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      return Promise.race([recognition, aborted]).finally(() => {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      });
    };
    const { data } = await recognize();
    const lines: Line[] =
      data.blocks?.flatMap((b) => b.paragraphs.flatMap((p) => p.lines)) ?? [];
    // A colored outline can lower a whole line's confidence. Retry only an
    // already observed subtitle-sized line, with generous surrounding space.
    // Accept it only when the independent reading agrees at higher confidence.
    for (const line of lines
      .filter(
        (l) =>
          l.confidence < 65 &&
          normalize(l.text).length >= 6 &&
          l.bbox.y0 / frame.height > (0.65 - 0.55) / 0.45 &&
          (l.bbox.y1 - l.bbox.y0) / frame.height > 0.012 / 0.45 &&
          (l.bbox.y1 - l.bbox.y0) / frame.height < 0.085 / 0.45,
      )
      .slice(0, 3)) {
      const pad = Math.max(12, Math.ceil((line.bbox.y1 - line.bbox.y0) * 0.7));
      const left = Math.max(0, line.bbox.x0 - pad);
      const top = Math.max(0, line.bbox.y0 - pad);
      const { data: retry } = await recognize({
        left,
        top,
        width: Math.min(frame.width, line.bbox.x1 + pad) - left,
        height: Math.min(frame.height, line.bbox.y1 + pad) - top,
      });
      const agreed = retry.blocks
        ?.flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
        .find((l) => l.confidence >= 65 && similar(l.text, line.text));
      if (agreed) Object.assign(line, agreed);
    }
    const candidates = lines
      .filter((line) => {
        const letters = (line.text.match(/\p{L}/gu) || []).length;
        const y = 0.55 + (0.45 * line.bbox.y0) / frame.height;
        const height = (0.45 * (line.bbox.y1 - line.bbox.y0)) / frame.height;
        const center = (line.bbox.x0 + line.bbox.x1) / 2 / frame.width;
        return (
          (line.confidence >= 65 ||
            line.words.some(
              (word) =>
                word.confidence >= 90 &&
                (word.text.match(/\p{L}/gu) || []).length >= 4,
            )) &&
          (letters >= 4 ||
            (letters >= 2 &&
              line.confidence >= 85 &&
              Math.abs(center - 0.5) <= 0.16)) &&
          y > 0.65 &&
          height > 0.012 &&
          height < 0.085 &&
          center > 0.18 &&
          center < 0.82
        );
      })
      .sort((a, b) => b.bbox.y1 - a.bbox.y1);
    // The lower line establishes that this is a subtitle block. A second
    // line can sit above the usual row while still belonging to that block.
    if (
      candidates.length &&
      candidates.some((l) => 0.55 + (0.45 * l.bbox.y0) / frame.height > 0.72)
    ) {
      const bottom = candidates[0];
      const selected = candidates
        .filter(
          (line) =>
            bottom.bbox.y1 - line.bbox.y0 <
            (bottom.bbox.y1 - bottom.bbox.y0) * 3,
        )
        .sort((a, b) =>
          Math.abs(a.bbox.y0 - b.bbox.y0) <
          Math.max(a.bbox.y1 - a.bbox.y0, b.bbox.y1 - b.bbox.y0) * 0.65
            ? a.bbox.x0 - b.bbox.x0
            : a.bbox.y0 - b.bbox.y0,
        );
      const x0 = Math.min(...selected.map((l) => l.bbox.x0)) / frame.width;
      const y0 =
        0.55 +
        (0.45 * Math.min(...selected.map((l) => l.bbox.y0))) / frame.height;
      const x1 = Math.max(...selected.map((l) => l.bbox.x1)) / frame.width;
      const y1 =
        0.55 +
        (0.45 * Math.max(...selected.map((l) => l.bbox.y1))) / frame.height;
      const text = selected
        .map((l) => l.text.trim().replace(/\s+/g, " "))
        .join(" ")
        .replace(/[|]/g, "I")
        .trim();
      const confidence =
        selected.reduce((sum, l) => sum + l.confidence, 0) / selected.length;
      const words: CaptionWord[] = selected
        .flatMap((line) => line.words)
        .filter(
          (word) =>
            word.confidence >= 55 &&
            (word.text.match(/\p{L}/gu) || []).length >= 2,
        )
        .map((word) => ({
          text: word.text.trim(),
          confidence: word.confidence,
          x: word.bbox.x0 / frame.width,
          y: 0.55 + (0.45 * word.bbox.y0) / frame.height,
          w: (word.bbox.x1 - word.bbox.x0) / frame.width,
          h: (0.45 * (word.bbox.y1 - word.bbox.y0)) / frame.height,
        }));
      const cue: CaptionCue = {
        start: Math.max(0, frame.time - step / 2),
        end: Math.min(duration, frame.time + step / 2),
        text,
        confidence,
        words,
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
      };
      const previous = cues.at(-1);
      if (
        previous &&
        cue.start - previous.end < step * 0.6 &&
        similar(previous.text, cue.text)
      ) {
        previous.end = cue.end;
        const right = Math.max(previous.x + previous.w, cue.x + cue.w),
          bottom = Math.max(previous.y + previous.h, cue.y + cue.h);
        previous.x = Math.min(previous.x, cue.x);
        previous.y = Math.min(previous.y, cue.y);
        previous.w = right - previous.x;
        previous.h = bottom - previous.y;
        if (confidence > previous.confidence) {
          previous.text = text;
          previous.confidence = confidence;
          previous.words = words;
        }
      } else cues.push(cue);
    }
    progress(index + 1, frames.length);
  }
  // A short OCR fragment can be a reflection or a label. Let it vote
  // for the caption row only with support across time or from a nearby line.
  const longerCues = cues.filter((cue) => normalize(cue.text).length >= 4);
  const supported = cues.filter(
    (cue) =>
      normalize(cue.text).length >= 4 ||
      cue.end - cue.start > step * 1.5 ||
      longerCues.some(
        (other) =>
          Math.abs(other.y + other.h / 2 - cue.y - cue.h / 2) < 0.025 &&
          other.start <= cue.end + 0.5 &&
          other.end >= cue.start - 0.5,
      ),
  );
  if (!supported.length) return [];
  let strongest = supported[0],
    support = -1;
  for (const candidate of supported) {
    const center = candidate.y + candidate.h / 2;
    const score = supported
      .filter((c) => Math.abs(c.y + c.h / 2 - center) < 0.025)
      .reduce((sum, c) => sum + Math.min(1, c.end - c.start) * c.confidence, 0);
    if (score > support) {
      support = score;
      strongest = candidate;
    }
  }
  const baseline = strongest.y + strongest.h / 2;
  const bodyHeight = (c: CaptionCue) => {
    const heights = (c.words?.length ? c.words : [c])
      .map((w) => w.h)
      .sort((a, b) => a - b);
    return heights[Math.floor(heights.length / 2)];
  };
  return supported.filter(
    (c) =>
      (Math.abs(c.y + c.h / 2 - baseline) < 0.035 ||
        // Animated captions can settle one letter-height below the main row.
        // Keep a repeated, confident reading rather than dropping the whole
        // word when the rest of the ad establishes a slightly higher baseline.
        (c.confidence >= 90 &&
          c.end - c.start >= step * 2 &&
          Math.abs(c.y + c.h / 2 - baseline) <
            Math.min(0.075, Math.max(c.h, strongest.h) * 1.1))) &&
      bodyHeight(c) >= bodyHeight(strongest) * 0.45 &&
      bodyHeight(c) <= bodyHeight(strongest) * 1.9,
  );
}

export function detectedRegion(cues: CaptionCue[]) {
  const boxes = cues.flatMap((c) => (c.words?.length ? c.words : [c]));
  if (!boxes.length) return { x: 0.1, y: 0.88, w: 0.8, h: 0.11 };
  const bounds = boxBounds(boxes);
  let left = Math.max(0.005, bounds.left - 0.012);
  let right = Math.min(0.995, bounds.right + 0.012);
  const top = Math.max(0.6, bounds.top - 0.012);
  const bottom = Math.min(0.995, bounds.bottom + 0.012);
  if (right - left < 0.12) {
    left = Math.max(0.005, Math.min(0.875, (left + right) / 2 - 0.06));
    right = left + 0.12;
  }
  return { x: left, y: top, w: right - left, h: Math.max(0.035, bottom - top) };
}
