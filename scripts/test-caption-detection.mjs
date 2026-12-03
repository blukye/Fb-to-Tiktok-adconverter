import assert from "node:assert/strict";
import { encode } from "fast-png";
import { analyzeFrames, detectedRegion } from "../src/captions/detection.ts";
import { sentenceBounds } from "../src/captions/layout.ts";

const bytes = encode({
  width: 100,
  height: 100,
  channels: 3,
  data: new Uint8Array(30000),
});
const image = "data:image/png;base64," + Buffer.from(bytes).toString("base64");
async function recognize(texts) {
  const frames = texts.map((_, i) => ({
    width: 100,
    height: 100,
    time: i / 4,
    image,
  }));
  let index = 0;
  const worker = {
    recognize: async () => {
      const text = texts[index++];
      const word = {
        text,
        confidence: 95,
        bbox: { x0: 42, x1: 58, y0: 60, y1: 66 },
      };
      const lines = text ? [{ ...word, words: [word] }] : [];
      return { data: { blocks: [{ paragraphs: [{ lines }] }] } };
    },
  };
  return analyzeFrames(frames, texts.length / 4, worker, () => {});
}

assert.deepEqual(
  (await recognize(["ACUM", "ȘI", "ACASĂ"])).map((c) => c.text),
  ["ACUM", "ȘI", "ACASĂ"],
);
assert.equal((await recognize(["", "TU", ""])).length, 0);
assert.deepEqual(
  (await recognize(["TU", "TU", "TU"])).map((c) => c.text),
  ["TU"],
);
const cue = { x: 0.3, y: 0.9, w: 0.4, h: 0.04 };
const longPlan = { cues: [{ ...cue, words: Array(200000).fill(cue) }] };
assert.ok(detectedRegion(longPlan.cues).x < cue.x);
assert.equal(sentenceBounds(longPlan).left, cue.x);
console.log(
  "Short subtitle support, isolated noise rejection, and large detection plans passed.",
);

const retryFrames = [0, 0.25, 0.5].map((time) => ({
  time,
  width: 100,
  height: 100,
  image,
}));
const uncertainWorker = (retryText, onRetry) => ({
  recognize: async (_, options) => {
    if (options.rectangle && onRetry) return onRetry();
    const text = options.rectangle ? retryText : "ALB TEXT]";
    const word = {
      text,
      confidence: options.rectangle ? 95 : 35,
      bbox: { x0: 32, x1: 68, y0: 60, y1: 66 },
    };
    return {
      data: {
        blocks: [{ paragraphs: [{ lines: [{ ...word, words: [word] }] }] }],
      },
    };
  },
});
assert.deepEqual(
  (
    await analyzeFrames(
      retryFrames,
      0.75,
      uncertainWorker("ALB TEXT"),
      () => {},
    )
  ).map((c) => c.text),
  ["ALB TEXT"],
);
assert.deepEqual(
  await analyzeFrames(
    retryFrames,
    0.75,
    uncertainWorker("SUN FLOWER"),
    () => {},
  ),
  [],
);
const retryAbort = new AbortController();
await assert.rejects(
  analyzeFrames(
    retryFrames,
    0.75,
    uncertainWorker("", () => {
      queueMicrotask(() => retryAbort.abort());
      return new Promise(() => {});
    }),
    () => {},
    retryAbort.signal,
  ),
  { name: "AbortError" },
);
console.log(
  "Focused OCR retries recover agreeing readings, reject conflicting text, and remain cancellable.",
);

let movingIndex = 0;
const movingFrames = Array.from({ length: 12 }, (_, i) => ({
  time: i / 4,
  width: 100,
  height: 100,
  image,
}));
const moving = await analyzeFrames(
  movingFrames,
  3,
  {
    recognize: async () => {
      const group = Math.floor(movingIndex++ / 4);
      const y = [45, 55, 85][group];
      const word = {
        text: ["NORMAL", "PERFECT", "LABEL"][group],
        confidence: 95,
        bbox: { x0: 32, x1: 68, y0: y, y1: y + 12 },
      };
      return {
        data: {
          blocks: [{ paragraphs: [{ lines: [{ ...word, words: [word] }] }] }],
        },
      };
    },
  },
  () => {},
);
assert.deepEqual(
  moving.map((c) => c.text),
  ["NORMAL", "PERFECT"],
);
console.log(
  "Repeated captions moving below the main row stay detected; distant labels stay excluded.",
);

let stackedIndex = 0;
const stacked = await analyzeFrames(
  movingFrames.slice(0, 8),
  2,
  {
    recognize: async () => {
      const row = (text, y, h) => ({
        text,
        confidence: 95,
        bbox: { x0: 32, x1: 68, y0: y, y1: y + h },
      });
      const words =
        stackedIndex++ < 4
          ? [row("NORMAL", 45, 12)]
          : [row("MORE", 30, 10), row("PERFECT", 48, 10)];
      return {
        data: {
          blocks: [
            {
              paragraphs: [
                {
                  lines: words.map((word) => ({
                    ...word,
                    confidence: word.text === "MORE" ? 37 : 95,
                    words: [word],
                  })),
                },
              ],
            },
          ],
        },
      };
    },
  },
  () => {},
);
assert.deepEqual(
  stacked.map((c) => c.text),
  ["NORMAL", "MORE PERFECT"],
);
console.log(
  "Two-line captions retain the upper row above the usual detection band.",
);

const { refineCaptions } = await import("../src/captions/refine.ts");
const observations = [0, 0.125, 0.25].map((time) => ({
  time,
  width: 100,
  height: 100,
  image,
}));
const fragments = [
  { ...cue, start: 0, end: 0.3125, confidence: 70, text: "DAT" },
];
const glyphs = Array.from({ length: 4 }, (_, i) => ({
  ...cue,
  x: 0.3 + i * 0.05,
  w: 0.04,
  text: "glyph",
  confidence: 90,
}));
const detections = observations.map(({ time }) => ({
  ...cue,
  start: Math.max(0, time - 0.0625),
  end: time + 0.0625,
  words: glyphs,
}));
function retryWorker(texts) {
  let index = 0;
  return {
    setParameters: async () => {},
    reinitialize: async () => {},
    recognize: async () => {
      const word = {
        text: texts[index++],
        confidence: 92,
        bbox: { x0: 12, x1: 50, y0: 14, y1: 23 },
      };
      return {
        data: {
          confidence: 92,
          blocks: [{ paragraphs: [{ lines: [{ words: [word] }] }] }],
        },
      };
    },
  };
}
const same = await refineCaptions(
  observations,
  fragments,
  detections,
  retryWorker(["DATĂ", "DATĂ"]),
  () => {},
);
assert.deepEqual(
  same.map((c) => [c.start, c.end, c.text]),
  [[0, 0.3125, "DATĂ"]],
);
const different = await refineCaptions(
  observations,
  fragments,
  detections,
  retryWorker(["DATĂ", "ALTA", "ACUM"]),
  () => {},
);
assert.deepEqual(different, fragments);
const ctrl = new AbortController();
const stalled = {
  ...retryWorker([]),
  recognize: async () => {
    queueMicrotask(() => ctrl.abort());
    return new Promise(() => {});
  },
};
await assert.rejects(
  refineCaptions(
    observations,
    fragments,
    detections,
    stalled,
    () => {},
    ctrl.signal,
  ),
  { name: "AbortError" },
);
console.log(
  "Repeated readings recover a missing letter, conflicting frames preserve the first scan, and cancellation settles.",
);
const timing = await refineCaptions(
  observations,
  [{ ...fragments[0], end: 0.375 }],
  detections,
  retryWorker(["DATĂ", "DATĂ"]),
  () => {},
);
assert.deepEqual(
  timing.map((c) => [c.start, c.end, c.text]),
  [[0, 0.375, "DATĂ"]],
);
