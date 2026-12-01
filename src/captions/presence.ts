import { decode } from "fast-png";
import type { CaptionCue, CaptionWord, ScanFrame } from "./detection";
type Part = { x: number; y: number; w: number; h: number; area: number };
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// OCR anchors the subtitle row. Geometry keeps whole words, including mixed-size
// letters and detached marks, even when OCR omits Romanian diacritics.
export function subtitlePresence(
  frames: ScanFrame[],
  cues: CaptionCue[],
  duration: number,
): CaptionCue[] {
  if (!cues.length) return [];
  const seedWords = cues.flatMap((c) => (c.words?.length ? c.words : [c]));
  const glyphH = median(seedWords.map((w) => w.h));
  const center = median(seedWords.map((w) => w.y + w.h / 2));
  const minX = Math.max(0.015, Math.min(...cues.map((c) => c.x)) - 0.045);
  const maxX = Math.min(0.985, Math.max(...cues.map((c) => c.x + c.w)) + 0.045);
  const centeredCues = cues.filter((c) => c.w >= 0.2);
  const lineCenter = median(
    (centeredCues.length ? centeredCues : cues).map((c) => c.x + c.w / 2),
  );
  const step = frames.length > 1 ? frames[1].time - frames[0].time : 0.25;
  const result: CaptionCue[] = [];
  for (const frame of frames) {
    const png = decode(
      Uint8Array.from(
        atob(frame.image.slice(frame.image.indexOf(",") + 1)),
        (c) => c.charCodeAt(0),
      ),
    );
    if (png.depth !== 8 || png.channels < 3) continue;
    const { width, height, channels, data } = png;
    const expectedH = (glyphH / 0.45) * height;
    const expectedY = ((center - 0.55) / 0.45) * height;
    const top = Math.max(0, Math.floor(expectedY - expectedH * 1.65));
    const bottom = Math.min(height, Math.ceil(expectedY + expectedH * 1.65));
    const rows = bottom - top;
    const bright = new Uint8Array(width * rows),
      purple = new Uint8Array(width * rows);
    const dark = (x: number, y: number) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return false;
      const at = (Math.floor(y) * width + Math.floor(x)) * channels;
      return (
        0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2] < 115
      );
    };
    for (let y = top; y < bottom; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * channels,
          r = data[i],
          g = data[i + 1],
          b = data[i + 2];
        if (
          Math.min(r, g, b) > 160 ||
          (g > 150 && b > 150 && r < g * 0.8) ||
          (r > 170 && g > 150 && b < r * 0.8)
        )
          bright[(y - top) * width + x] = 1;
        if (r >= 70 && b >= 85 && g < 90 && b > g * 1.3 && r > g * 1.3)
          purple[(y - top) * width + x] = 1;
      }
    const queue = new Int32Array(bright.length);
    const components = (mask: Uint8Array) => {
      const parts: Part[] = [];
      for (let seed = 0; seed < mask.length; seed++) {
        if (mask[seed] !== 1) continue;
        let head = 0,
          tail = 1,
          x0 = seed % width,
          x1 = x0,
          y0 = Math.floor(seed / width),
          y1 = y0;
        queue[0] = seed;
        mask[seed] = 2;
        while (head < tail) {
          const at = queue[head++],
            x = at % width,
            y = Math.floor(at / width);
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
          for (const next of [
            x > 0 ? at - 1 : -1,
            x + 1 < width ? at + 1 : -1,
            y > 0 ? at - width : -1,
            y + 1 < rows ? at + width : -1,
          ])
            if (next >= 0 && mask[next] === 1) {
              mask[next] = 2;
              queue[tail++] = next;
            }
        }
        parts.push({
          x: x0,
          y: top + y0,
          w: x1 - x0 + 1,
          h: y1 - y0 + 1,
          area: tail,
        });
      }
      return parts;
    };
    const parts = components(bright);
    const outlined = (part: Part) => {
      let hits = 0,
        total = 0;
      const pad = Math.max(2, Math.round(expectedH * 0.07));
      for (let x = part.x; x < part.x + part.w; x += 2) {
        hits += +dark(x, part.y - pad) + +dark(x, part.y + part.h + pad);
        total += 2;
      }
      for (let y = part.y; y < part.y + part.h; y += 2) {
        hits += +dark(part.x - pad, y) + +dark(part.x + part.w + pad, y);
        total += 2;
      }
      return hits / Math.max(1, total);
    };
    const activeWords = cues
      .filter(
        (c) =>
          c.end >= frame.time - step / 2 && c.start <= frame.time + step / 2,
      )
      .flatMap((c) => (c.words?.length ? c.words : [c]));
    const inWord = (p: Part) =>
      activeWords.some((w) => {
        const cx = (p.x + p.w / 2) / width,
          cy = 0.55 + (0.45 * (p.y + p.h / 2)) / height;
        return (
          cx >= w.x - 0.006 &&
          cx <= w.x + w.w + 0.006 &&
          cy >= w.y - 0.008 &&
          cy <= w.y + w.h + 0.008
        );
      });
    const candidates = parts.filter(
      (p) =>
        p.x + p.w / 2 >= minX * width &&
        p.x + p.w / 2 <= maxX * width &&
        p.h >= expectedH * 0.18 &&
        p.h <= expectedH * 1.6 &&
        p.y >= expectedY - expectedH * 0.85 &&
        p.y + p.h <= expectedY + expectedH * 0.95 &&
        p.w >= Math.max(1, expectedH * 0.04) &&
        p.w <= expectedH * 2.2 &&
        p.area >= Math.max(5, expectedH * 0.2) &&
        p.area / (p.w * p.h) > 0.09 &&
        Math.abs(p.y + p.h / 2 - expectedY) < expectedH * 0.75 &&
        (inWord(p) || outlined(p) >= 0.28),
    );
    const anchors = candidates.filter(
      (p) =>
        p.h >= expectedH * 0.4 &&
        Math.abs(p.y + p.h / 2 - expectedY) < expectedH * 0.6,
    );
    if (anchors.length < 2) continue;
    const baseline = median(anchors.map((p) => p.y + p.h)),
      bodyHeight = median(anchors.map((p) => p.h));
    const bodies = candidates
      .filter(
        (p) =>
          p.h >= bodyHeight * 0.28 &&
          p.y + p.h >= baseline - bodyHeight * 0.6 &&
          p.y + p.h <= baseline + bodyHeight * 0.28,
      )
      .sort((a, b) => a.x - b.x);
    const groups: Part[][] = [];
    for (const part of bodies) {
      const group = groups.at(-1),
        previous = group?.at(-1);
      if (!previous || part.x - previous.x - previous.w > bodyHeight * 0.8)
        groups.push([part]);
      else group!.push(part);
    }
    // Keep every word in the row, not just the largest cluster.
    const possibleWords = groups.filter((g) => g.length >= 2 || g.some(inWord));
    let words: Part[][] = [],
      best = -Infinity;
    // Captions share a stable screen center. A decoration far beside a complete
    // sentence must not become an extra word (or expand the maximum width).
    for (let first = 0; first < possibleWords.length; first++)
      for (let last = first; last < possibleWords.length; last++) {
        const subset = possibleWords.slice(first, last + 1),
          parts = subset.flat();
        const left = Math.min(...parts.map((p) => p.x)),
          right = Math.max(...parts.map((p) => p.x + p.w));
        const offset = Math.abs((left + right) / 2 - lineCenter * width);
        if (offset > Math.max(bodyHeight, (right - left) * 0.035)) continue;
        const score = parts.length - (offset / bodyHeight) * 0.3;
        if (score > best) {
          best = score;
          words = subset;
        }
      }
    const letters = words.flat();
    if (letters.length < (activeWords.length ? 2 : 4)) continue;
    const mapped: CaptionWord[] = [];
    const map = (p: Part, text: string) => ({
      text,
      confidence: 90,
      x: p.x / width,
      y: 0.55 + (0.45 * p.y) / height,
      w: p.w / width,
      h: (0.45 * p.h) / height,
    });
    for (const group of words) {
      const attached = parts.filter(
        (p) =>
          !letters.includes(p) &&
          p.h <= bodyHeight * 0.55 &&
          p.w <= bodyHeight * 0.85 &&
          p.area >= 3 &&
          group.some((letter) => {
            const cx = p.x + p.w / 2;
            const above = letter.y - p.y - p.h,
              below = p.y - letter.y - letter.h;
            return (
              cx >= letter.x - 1 &&
              cx <= letter.x + letter.w + 1 &&
              p.w <= Math.max(letter.w * 1.3, bodyHeight * 0.45) &&
              ((above >= -1 &&
                above <= bodyHeight * 0.5 &&
                p.h >= Math.max(1, letter.h * 0.08)) ||
                (below >= -1 &&
                  below <= bodyHeight * 0.35 &&
                  p.w <= Math.max(2, letter.h * 0.28) &&
                  p.h >= Math.max(p.w * 0.65, letter.h * 0.12) &&
                  p.h <= letter.h * 0.48)) &&
              outlined(p) >= 0.2
            );
          }),
      );
      // A word envelope retains the whole letter row. Detached marks use their
      // own boxes so they do not open the whole row to nearby reflections.
      // Dynamic source pixels inside it preserve the source styling and animation.
      const all = group;
      const x = Math.min(...all.map((p) => p.x)),
        y = Math.min(...all.map((p) => p.y));
      mapped.push(
        map(
          {
            x,
            y,
            w: Math.max(...all.map((p) => p.x + p.w)) - x,
            h: Math.max(...all.map((p) => p.y + p.h)) - y,
            area: 0,
          },
          "word",
        ),
      );
      for (const mark of attached) mapped.push(map(mark, "mark"));
      for (const letter of group) mapped.push(map(letter, "glyph"));
    }
    const left = Math.min(...mapped.map((w) => w.x)),
      right = Math.max(...mapped.map((w) => w.x + w.w));
    for (const p of components(purple))
      if (
        p.w >= bodyHeight * 0.5 &&
        p.h >= bodyHeight * 0.5 &&
        p.h < bodyHeight * 3 &&
        p.area / (p.w * p.h) > 0.25 &&
        p.x / width < right &&
        (p.x + p.w) / width > left &&
        Math.abs(p.y + p.h / 2 - expectedY) < bodyHeight * 0.7
      )
        mapped.push(map(p, "highlight"));
    const y = Math.min(...mapped.map((p) => p.y)),
      lower = Math.max(...mapped.map((p) => p.y + p.h));
    result.push({
      start: Math.max(0, frame.time - step / 2),
      end: Math.min(duration, frame.time + step / 2),
      text: "Confirmed subtitle pixels",
      confidence: 90,
      x: left,
      y,
      w: right - left,
      h: lower - y,
      words: mapped,
    });
  }
  // Letter marks stay at the same screen coordinates while product reflections
  // move. Require a second observation; OCR spelling is not used to erase marks.
  for (const cue of result)
    cue.words = cue.words?.filter(
      (mark) =>
        mark.text !== "mark" ||
        result.some(
          (other) =>
            other !== cue &&
            Math.abs(other.start - cue.start) <= 0.3 &&
            other.words?.some(
              (b) =>
                b.text === "mark" &&
                Math.abs(b.x - mark.x) < 0.0025 &&
                Math.abs(b.y - mark.y) < 0.0025 &&
                Math.abs(b.w - mark.w) < 0.005 &&
                Math.abs(b.h - mark.h) < 0.004,
            ),
        ),
    );
  return result;
}
