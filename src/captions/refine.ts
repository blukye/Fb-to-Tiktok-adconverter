import { decode, encode } from "fast-png";
import { PSM, type Worker } from "tesseract.js";
import type { CaptionCue, CaptionWord, ScanFrame } from "./detection";

type Observation = { frame: ScanFrame; cue: CaptionCue; glyphs: CaptionWord[] };
const spelling = (text: string) =>
  text
    .normalize("NFC")
    .toLocaleUpperCase("ro")
    .replaceAll("Ţ", "Ț")
    .replaceAll("Ş", "Ș")
    .replace(/[^\p{L}\p{N}]/gu, "");
const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n));

function sameLetters(a: Observation, b: Observation) {
  const close = a.glyphs.filter((g) =>
    b.glyphs.some(
      (other) =>
        Math.abs(other.x - g.x) < 0.003 &&
        Math.abs(other.y - g.y) < 0.005 &&
        Math.abs(other.w - g.w) < 0.004 &&
        Math.abs(other.h - g.h) < 0.006,
    ),
  );
  return close.length >= Math.max(a.glyphs.length, b.glyphs.length) * 0.88;
}

// Render only the detected strokes and their accents onto a clean line for OCR.
function cleanLine({ frame, cue, glyphs }: Observation) {
  const png = decode(
    Uint8Array.from(atob(frame.image.split(",")[1]), (c) => c.charCodeAt(0)),
  );
  const parts = [
    ...glyphs,
    ...(cue.words ?? []).filter((b) => b.text === "mark"),
  ];
  const left = Math.floor(Math.min(...parts.map((p) => p.x)) * frame.width);
  const margin = Math.ceil(
    ((Math.max(...glyphs.map((g) => g.h)) * frame.height) / 0.45) * 0.4,
  );
  const top =
    -margin +
    Math.floor(
      ((Math.min(...parts.map((p) => p.y)) - 0.55) * frame.height) / 0.45,
    );
  const right = Math.ceil(
    Math.max(...parts.map((p) => p.x + p.w)) * frame.width,
  );
  const bottom =
    margin +
    Math.ceil(
      ((Math.max(...parts.map((p) => p.y + p.h)) - 0.55) * frame.height) / 0.45,
    );
  const pad = 12,
    width = (right - left) * 2 + 2 * pad,
    height = bottom - top + 2 * pad;
  const data = new Uint8Array(width * height).fill(255);
  let ink = 0;
  for (const p of parts) {
    const x0 = clamp(Math.round(p.x * frame.width), frame.width);
    const row = Math.round(((p.y - 0.55) * frame.height) / 0.45);
    const y0 = clamp(row - (p.text === "glyph" ? margin : 0), frame.height);
    const x1 = clamp(x0 + Math.round(p.w * frame.width), frame.width);
    const y1 = clamp(
      row +
        Math.round((p.h * frame.height) / 0.45) +
        (p.text === "glyph" ? Math.floor(margin * 0.7) : 0),
      frame.height,
    );
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y * frame.width + x) * png.channels;
        const r = png.data[i],
          g = png.data[i + 1],
          b = png.data[i + 2];
        if (
          Math.min(r, g, b) > 160 ||
          (g > 150 && b > 150 && r < g * 0.8) ||
          (r > 170 && g > 150 && b < r * 0.8)
        ) {
          const offset = (y - top + pad) * width + (x - left) * 2 + pad;
          data[offset] = data[offset + 1] = 0;
          ink++;
        }
      }
  }
  return { data, width, height, ink, left, top, pad };
}

function reconcileWords(line: CaptionCue, original: CaptionCue[]) {
  const anchors = original
    .filter(
      (c) => Math.min(c.end, line.end) - Math.max(c.start, line.start) >= 0.1,
    )
    .flatMap((c) => c.words ?? [])
    .sort((a, b) => b.confidence - a.confidence);
  const words = (line.words ?? []).map((word) => {
    const current = spelling(word.text);
    const anchor = anchors.find((other) => {
      const known = spelling(other.text);
      if (!current || other.confidence < 95 || known.length !== current.length)
        return false;
      const overlap =
        Math.min(word.x + word.w, other.x + other.w) -
        Math.max(word.x, other.x);
      const vertical =
        Math.min(word.y + word.h, other.y + other.h) -
        Math.max(word.y, other.y);
      if (
        overlap < 0.85 * Math.max(word.w, other.w) ||
        vertical < 0.65 * Math.min(word.h, other.h)
      )
        return false;
      const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
      const accents = (s: string) =>
        [...s.normalize("NFD").matchAll(/\p{M}/gu)].length;
      if (plain(known) === plain(current))
        return accents(known) > accents(current);
      return (
        other.confidence >= word.confidence + 2 &&
        accents(known) >= accents(current) &&
        [...known].filter((letter, i) => letter !== current[i]).length === 1
      );
    });
    return anchor
      ? {
          ...word,
          text: anchor.text.replaceAll("Ţ", "Ț").replaceAll("Ş", "Ș"),
          confidence: anchor.confidence,
        }
      : word;
  });
  return { ...line, words, text: words.map((word) => word.text).join(" ") };
}

// Terminating a browser worker can leave its pending recognition promise
// unresolved. Let cancellation settle the scan independently of that worker.
async function untilAborted<T>(
  task: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return task;
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new DOMException("Scan cancelled", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function refineCaptions(
  frames: ScanFrame[],
  initial: CaptionCue[],
  detections: CaptionCue[],
  worker: Pick<Worker, "recognize" | "setParameters" | "reinitialize">,
  progress: (message: string) => void,
  signal?: AbortSignal,
) {
  const groups: Observation[][] = [];
  let index = 0;
  for (const frame of frames) {
    while (index < detections.length && detections[index].end <= frame.time)
      index++;
    const cue = detections[index];
    if (!cue || frame.time < cue.start || frame.time > cue.end) continue;
    const glyphs = cue.words?.filter((b) => b.text === "glyph") ?? [];
    if (glyphs.length < 3) continue;
    const sample = { frame, cue, glyphs };
    const group = groups.at(-1),
      previous = group?.at(-1);
    if (
      group &&
      previous &&
      cue.start <= previous.cue.end + 0.001 &&
      sameLetters(group[0], sample)
    )
      group.push(sample);
    else groups.push([sample]);
  }
  let result = initial;
  let configured = false;
  for (const [i, group] of groups.entries()) {
    signal?.throwIfAborted();
    if (group.length < 2) continue;
    const start = group[0].cue.start,
      end = group[group.length - 1].cue.end;
    const original = initial.filter((c) => c.start < end && c.end > start);
    // A one-line retry must not overwrite another line of a stacked caption.
    const row = group[0].cue;
    if (
      original.some((c) =>
        c.words?.some(
          (word) =>
            word.y + word.h < row.y - 0.006 || word.y > row.y + row.h + 0.006,
        ),
      )
    )
      continue;
    const glyphCount = group[0].glyphs.length;
    if (
      original.length === 1 &&
      original[0].confidence >= 90 &&
      original[0].start <= start + 0.07 &&
      original[0].end >= end - 0.07 &&
      Math.abs(spelling(original[0].text).length - glyphCount) <= 1
    )
      continue;
    if (!configured) {
      if (initial.some((c) => /[ĂÂÎȘȚŞŢăâîșțşţ]/u.test(c.text)))
        await untilAborted(worker.reinitialize("ron+eng", 1), signal);
      await untilAborted(
        worker.setParameters({
          tessedit_pageseg_mode: PSM.SINGLE_LINE,
          user_defined_dpi: "150",
        }),
        signal,
      );
      configured = true;
    }
    progress(`Checking uncertain subtitle lines ${i + 1} / ${groups.length}`);
    const positions = new Set([
      0,
      Math.floor((group.length - 1) / 2),
      Math.floor(group.length / 3),
      Math.floor((group.length * 2) / 3),
      group.length - 1,
    ]);
    const samples = [...positions]
      .map((n) => ({ obs: group[n], line: cleanLine(group[n]) }))
      .sort((a, b) => b.line.ink - a.line.ink);
    const readings = new Map<string, CaptionCue>();
    let accepted: CaptionCue | undefined;
    for (const { obs, line } of samples.slice(0, 3)) {
      signal?.throwIfAborted();
      const png = encode({
        width: line.width,
        height: line.height,
        channels: 1,
        data: line.data,
      });
      let binary = "";
      for (let offset = 0; offset < png.length; offset += 32768)
        binary += String.fromCharCode(...png.subarray(offset, offset + 32768));
      const { data } = await untilAborted(
        worker.recognize(
          "data:image/png;base64," + btoa(binary),
          {},
          { blocks: true },
        ),
        signal,
      );
      signal?.throwIfAborted();
      const words =
        data.blocks?.flatMap((b) =>
          b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)),
        ) ?? [];
      const text = words
        .map((w) => w.text)
        .join(" ")
        .trim()
        .replaceAll("Ţ", "Ț")
        .replaceAll("Ş", "Ș");
      const key = spelling(text);
      if (
        !key ||
        data.confidence < 65 ||
        /[^\p{L}\p{N}\s.,!?'’:%–—-]/u.test(text) ||
        Math.abs(key.length - glyphCount) > Math.max(2, glyphCount * 0.18)
      )
        continue;
      const { frame, cue } = obs;
      const candidate = {
        ...cue,
        start,
        end,
        text,
        confidence: data.confidence,
        words: words.map((w) => ({
          text: w.text.replace(/[ŢŞţş]/gu, (c) =>
            c === "Ţ" ? "Ț" : c === "Ş" ? "Ș" : c === "ţ" ? "ț" : "ș",
          ),
          confidence: w.confidence,
          x: (line.left + (w.bbox.x0 - line.pad) / 2) / frame.width,
          y: 0.55 + (0.45 * (line.top + w.bbox.y0 - line.pad)) / frame.height,
          w: (w.bbox.x1 - w.bbox.x0) / (2 * frame.width),
          h: ((w.bbox.y1 - w.bbox.y0) * 0.45) / frame.height,
        })),
      };
      const previous = readings.get(key);
      if (
        previous &&
        previous.text.toLocaleUpperCase("ro") === text.toLocaleUpperCase("ro")
      ) {
        accepted =
          previous.confidence >= candidate.confidence ? previous : candidate;
        break;
      }
      readings.set(key, candidate);
    }
    if (!accepted) continue;
    // Cue edges in the first OCR pass are estimates at half a sampling
    // interval. Absorb tiny overlapping remnants into the confirmed reading.
    const replacement = reconcileWords(accepted, original);
    const halfSample = Math.min(
      0.08,
      (group[1].frame.time - group[0].frame.time) / 2 + 0.001,
    );
    result = result.flatMap((c) => {
      if (c.end <= start || c.start >= end) return [c];
      if (c.start < start && start - c.start <= halfSample)
        replacement.start = Math.min(replacement.start, c.start);
      if (c.end > end && c.end - end <= halfSample)
        replacement.end = Math.max(replacement.end, c.end);
      return [
        ...(c.start < start - halfSample ? [{ ...c, end: start }] : []),
        ...(c.end > end + halfSample ? [{ ...c, start: end }] : []),
      ];
    });
    result.push(replacement);
  }
  return result.slice().sort((a, b) => a.start - b.start);
}
