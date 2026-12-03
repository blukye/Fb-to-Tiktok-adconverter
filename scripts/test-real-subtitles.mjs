import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  mkdtempSync,
} from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createWorker, PSM } from "tesseract.js";
import ffmpeg from "ffmpeg-static";
const directory = resolve(
  process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "output/ad-tests",
);
const prepare = process.argv.includes("--prepare");
const dense = process.argv.includes("--dense");
const afterStage = process.env.ADSHIFT_AFTER_STAGE ?? "after";
mkdirSync(directory, { recursive: true });
const generatedDirectory = prepare
  ? mkdtempSync(join(directory, "verified-"))
  : resolve(process.env.ADSHIFT_AFTER_DIRECTORY ?? directory);
const plansDirectory = prepare ? generatedDirectory : directory;
const reportPath = join(
  generatedDirectory,
  dense ? "residual-report-30fps.json" : "residual-report.json",
);
const ids = [
  "1350985520578511",
  "1099865496207287",
  "1164251429453843",
  "2834920596910204",
];
// Optional fresh-check workflow. Media stays local and is not required in CI.
if (prepare)
  for (const id of ids) {
    const source = join(directory, id + ".mp4");
    const plan = join(plansDirectory, id + "-baseline.captions.json");
    const after = join(generatedDirectory, id + "-" + afterStage + ".mp4");
    if (!existsSync(source))
      execFileSync(
        "yt-dlp",
        [
          "--no-playlist",
          "-f",
          "best",
          "-o",
          source,
          "https://www.facebook.com/ads/library/?id=" + id,
        ],
        { stdio: "inherit" },
      );
    if (!existsSync(plan))
      execFileSync(
        process.execPath,
        [
          "scripts/relocate-subtitles.mjs",
          source,
          "--scan-only",
          "--out",
          join(plansDirectory, id + "-baseline.mp4"),
        ],
        { stdio: "inherit" },
      );
    execFileSync(
      process.execPath,
      [
        "scripts/relocate-subtitles.mjs",
        source,
        "--out",
        after,
        "--plan",
        plan,
      ],
      { stdio: "inherit" },
    );
    if (id === "1099865496207287") {
      const scanned = JSON.parse(readFileSync(plan));
      assert.ok(
        [14.5, 15.25].every((time) =>
          scanned.cues.some(
            (c) =>
              /PERFECT/i.test(c.text) &&
              /SPECTACULOAS/i.test(c.text) &&
              c.start <= time &&
              c.end > time,
          ),
        ),
        "The two-line SPECTACULOASA E / PERFECT caption was dropped from the scan.",
      );
    }
  }
const worker = await createWorker("eng+ron", 1, {
  langPath: resolve("public/ocr"),
  cacheMethod: "none",
});
const normalize = (s) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}]/gu, "")
    .toUpperCase();
const report = [];
try {
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.SPARSE_TEXT,
    user_defined_dpi: "150",
  });
  for (const id of ids) {
    // Keep an existing reference scan as the oracle: a new detector must not
    // hide a regression by omitting the same word from both scan and audit.
    const referencePlan = join(directory, `${id}-baseline.captions.json`);
    const plan = JSON.parse(
      readFileSync(
        existsSync(referencePlan)
          ? referencePlan
          : join(plansDirectory, `${id}-baseline.captions.json`),
      ),
    );
    const rows = [];
    // The original reference scan missed the upper line of this caption.
    if (
      id === "1099865496207287" &&
      !plan.cues.some((c) => /SPECTACULOAS/i.test(c.text))
    ) {
      plan.cues.push({
        start: 14.375,
        end: 15.5625,
        text: "SPECTACULOASĂ",
        x: 0.263,
        y: 0.695,
        w: 0.46,
        h: 0.07,
      });
    }
    for (const cue of plan.cues.filter(
      (c) => dense || c.end - c.start >= 0.2,
    )) {
      const times = dense
        ? Array.from(
            {
              length: Math.max(
                0,
                Math.ceil(cue.end * 30) - Math.ceil(cue.start * 30),
              ),
            },
            (_, i) => (Math.ceil(cue.start * 30) + i) / 30,
          )
        : [cue.start + 0.04, (cue.start + cue.end) / 2, cue.end - 0.04];
      for (const time of new Set(times)) {
        const matches = {};
        for (const stage of ["before", "after"]) {
          if (dense && stage === "before") {
            matches.before = [];
            continue;
          }
          const video = join(
            stage === "after" ? generatedDirectory : directory,
            `${id}-${stage === "after" ? afterStage : stage}.mp4`,
          );
          if (stage === "before" && !existsSync(video)) {
            matches[stage] = [];
            continue;
          }
          // These are 4:5 source ads. Centered fill scales source height to 1920.
          const y = Math.max(0, Math.floor(((cue.y - 0.018) * 1920) / 2) * 2);
          const h = Math.min(
            1920 - y,
            Math.ceil(((cue.h + 0.036) * 1920) / 2) * 2,
          );
          const png = execFileSync(
            ffmpeg,
            [
              "-v",
              "error",
              "-ss",
              String(time),
              "-i",
              video,
              "-vf",
              `crop=1080:${h}:0:${y}`,
              "-frames:v",
              "1",
              "-c:v",
              "png",
              "-f",
              "image2pipe",
              "-",
            ],
            { maxBuffer: 10e6 },
          );
          const { data } = await worker.recognize(png, {}, { blocks: true });
          const words =
            data.blocks?.flatMap((b) =>
              b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)),
            ) ?? [];
          const original = new Set(
            cue.text
              .split(/\s+/)
              .map(normalize)
              .filter((w) => w.length >= 2),
          );
          matches[stage] = words
            .filter((w) => {
              const expected = cue.words?.filter(
                (word) => normalize(word.text) === normalize(w.text),
              );
              const expectedHeight =
                Math.min(
                  ...(expected?.length
                    ? expected.map((word) => word.h)
                    : [cue.h]),
                ) * 1920;
              // Texture can be read as a tiny two-letter word. A residual
              // must also have a plausible size for the source lettering.
              return (
                w.confidence >= 70 &&
                original.has(normalize(w.text)) &&
                w.bbox.y1 - w.bbox.y0 >= expectedHeight * 0.4
              );
            })
            .map((w) => ({ text: w.text, confidence: w.confidence }));
          if (matches[stage].length) {
            const folder = join(generatedDirectory, "residuals");
            mkdirSync(folder, { recursive: true });
            writeFileSync(
              join(folder, `${id}-${stage}-${time.toFixed(3)}.png`),
              png,
            );
          }
        }
        rows.push({ time, original: cue.text, ...matches });
      }
    }
    report.push({
      id,
      comparedBefore: !dense,
      frames: rows.length,
      before: rows.filter((r) => r.before.length).length,
      after: rows.filter((r) => r.after.length).length,
      rows,
    });
    console.log(
      id,
      JSON.stringify({
        frames: rows.length,
        before: report.at(-1).before,
        after: report.at(-1).after,
      }),
    );
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  assert.ok(
    report.every((r) => r.after === 0),
    "Readable source words remain. Inspect residual-report.json and the saved frames.",
  );
  console.log(
    `All four ads passed the ${dense ? "30fps caption-interval" : "sampled"} repaired-area OCR check.`,
  );
  console.log("Report:", reportPath);
} finally {
  await worker.terminate();
}
