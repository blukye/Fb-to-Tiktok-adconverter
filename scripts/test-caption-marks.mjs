import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import ffmpeg from "ffmpeg-static";
import { subtitlePresence } from "../src/captions/presence.ts";
import { detectedRegion } from "../src/captions/detection.ts";
import { planPlacement } from "../src/captions/layout.ts";
const work = mkdtempSync(join(tmpdir(), "adshift-romanian-"));
const run = (args) =>
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    maxBuffer: 24 * 1024 * 1024,
  });
try {
  const source = join(work, "source.mp4"),
    out = join(work, "out.mp4");
  const vf =
    "drawtext=fontfile=resources/Montserrat-Bold.ttf:text='Ă Î Ț Â Ș î ț ă ș â':fontcolor=white:fontsize=32:borderw=3:bordercolor=black:x=170:y=820,drawtext=fontfile=resources/Montserrat-Bold.ttf:text='și':fontcolor=white:fontsize=18:borderw=2:bordercolor=black:x=125:y=838,drawtext=fontfile=resources/Montserrat-Bold.ttf:text='tu':fontcolor=white:fontsize=18:borderw=2:bordercolor=black:x=600:y=838";
  run([
    "-f",
    "lavfi",
    "-i",
    "color=c=0x6b777d:s=720x900:r=12",
    "-vf",
    vf,
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    source,
  ]);
  const frames = [0, 0.25, 0.5, 0.75].map((time) => {
    const png = run([
      "-ss",
      String(time),
      "-i",
      source,
      "-vf",
      "crop=iw:trunc(ih*0.45/2)*2:0:ih-oh,scale=960:-2",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ]);
    return {
      time,
      image: "data:image/png;base64," + png.toString("base64"),
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
    };
  });
  // Deliberately omit marks in the OCR transcript. Pixel preservation must not
  // depend on OCR spelling or on a one-to-one count of recognized characters.
  const cues = [
    {
      start: 0,
      end: 1,
      text: "SI A I T A S i t a s a TU",
      confidence: 100,
      x: 0.17,
      y: 0.91,
      w: 0.7,
      h: 0.05,
    },
  ];
  const detections = subtitlePresence(frames, cues, 1);
  assert.equal(detections.length, 4, "A complete sentence was missed");
  const plan = {
    enabled: true,
    method: "pixels",
    cues,
    detections,
    region: { x: 0.4, y: 0.94, w: 0.2, h: 0.03 },
    x: 0.25,
    y: 0.6,
    fontSize: 80,
    maxWidth: 0.94,
    repair: true,
  };
  let placement = planPlacement(plan, 720, 900);
  assert.ok(
    placement.boxWidth <= 492.1,
    "The longest sentence exceeds the available frame width",
  );
  const planPath = join(work, "plan.json");
  writeFileSync(planPath, JSON.stringify(plan));
  const renderLog = execFileSync(
    process.execPath,
    [
      "scripts/relocate-subtitles.mjs",
      source,
      "--out",
      out,
      "--plan",
      planPath,
    ],
    { stdio: "pipe", encoding: "utf8" },
  );
  placement = JSON.parse(renderLog.match(/Subtitle placement: (.+)/)[1]);
  const rgb = (file) =>
    run([
      "-i",
      file,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ]);
  const input = rgb(source),
    output = rgb(out);
  const white = (data, width, x, y) => {
    const i = (Math.round(y) * width + Math.round(x)) * 3;
    return Math.min(data[i], data[i + 1], data[i + 2]) > 180;
  };
  const points = [];
  for (let y = 810; y < 880; y++)
    for (let x = 120; x < 650; x++)
      if (white(input, 720, x, y)) points.push([x, y]);
  const minY = Math.min(...points.map((p) => p[1])),
    maxY = Math.max(...points.map((p) => p[1]));
  const groups = {
    left: points.filter((p) => p[0] < 160),
    right: points.filter((p) => p[0] >= 595),
    upper: points.filter((p) => p[0] >= 165 && p[0] < 595 && p[1] < minY + 8),
    lower: points.filter((p) => p[0] >= 165 && p[0] < 595 && p[1] > maxY - 8),
    all: points,
  };
  const scale = placement.layerWidth / placement.crop.w;
  for (const [name, samples] of Object.entries(groups)) {
    assert.ok(samples.length > 5, `Missing source fixture pixels for ${name}`);
    let kept = 0;
    for (const [x, y] of samples) {
      const dx = placement.destX + (x - placement.crop.x) * scale,
        dy = placement.destY + (y - placement.crop.y) * scale;
      let hit = false;
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++)
          if (white(output, 1080, dx + ox, dy + oy)) hit = true;
      if (hit) kept++;
    }
    const fraction = kept / samples.length;
    console.log(
      `${name}: ${(fraction * 100).toFixed(1)}% source strokes retained (${samples.length} pixels)`,
    );
    assert.ok(
      fraction > 0.93,
      `${name} lettering/marks were clipped: ${fraction}`,
    );
  }
  const brightBounds = (data) => {
    const points = [];
    for (let y = 0; y < 1920; y++)
      for (let x = 0; x < 1080; x++)
        if (white(data, 1080, x, y)) points.push([x, y]);
    assert.ok(points.length > 50, "Destination subtitle pixels missing");
    return {
      left: Math.min(...points.map((p) => p[0])),
      right: Math.max(...points.map((p) => p[0])),
      top: Math.min(...points.map((p) => p[1])),
      bottom: Math.max(...points.map((p) => p[1])),
    };
  };
  const renderDestination = (name, destination, method = "pixels") => {
    const p = {
        ...plan,
        method,
        destination,
        x: destination.x + destination.w / 2,
        y: destination.y + destination.h,
        sourceAreaManual: false,
      },
      file = join(work, name + ".mp4"),
      json = join(work, name + ".json");
    writeFileSync(json, JSON.stringify(p));
    execFileSync(
      process.execPath,
      ["scripts/relocate-subtitles.mjs", source, "--out", file, "--plan", json],
      { stdio: "pipe" },
    );
    const b = brightBounds(rgb(file));
    assert.ok(
      b.left >= destination.x * 1080 - 1 &&
        b.right <= (destination.x + destination.w) * 1080 + 1,
      "Subtitle escaped the destination width",
    );
    assert.ok(
      b.top >= destination.y * 1920 - 1 &&
        b.bottom <= (destination.y + destination.h) * 1920 + 1,
      "Subtitle escaped the destination height",
    );
    return b;
  };
  const destination = { x: 0.16, y: 0.2, w: 0.6, h: 0.12 };
  const original = renderDestination("destination", destination);
  const moved = renderDestination("destination-top", {
    ...destination,
    y: 0.38,
  });
  assert.ok(
    Math.abs(moved.top - original.top - 0.18 * 1920) < 3,
    "Top did not move exported subtitles",
  );
  const short = renderDestination("destination-height", {
    ...destination,
    h: 0.03,
  });
  assert.ok(
    short.bottom - short.top < original.bottom - original.top,
    "Height did not resize exported subtitles",
  );
  const narrow = renderDestination("destination-width", {
    ...destination,
    w: 0.3,
  });
  assert.ok(
    narrow.right - narrow.left < (original.right - original.left) * 0.7,
    "Width did not resize exported subtitles",
  );
  renderDestination("destination-rebuilt", destination, "text");
  renderDestination("destination-edge", { x: 0.02, y: 0.8, w: 0.2, h: 0.08 });
  console.log(
    "Destination top, height, width, and rebuilt-text fitting passed.",
  );
  const manual = {
    ...plan,
    sourceAreaManual: true,
    region: { x: 0.3, y: 0.65, w: 0.4, h: 0.03 },
  };
  const manualGeometry = planPlacement(manual, 720, 900);
  assert.ok(
    Math.abs(manualGeometry.crop.y - 0.65 * 900) <= 2,
    "Manual source top was overridden",
  );
  assert.ok(
    Math.abs(manualGeometry.crop.w - 0.4 * 720) <= 2,
    "Manual source width was overridden",
  );
  assert.ok(
    Math.abs(manualGeometry.crop.h - 0.03 * 900) <= 2,
    "Manual source height was overridden",
  );
  const manualPath = join(work, "manual.json"),
    manualOut = join(work, "manual.mp4");
  writeFileSync(manualPath, JSON.stringify(manual));
  execFileSync(
    process.execPath,
    [
      "scripts/relocate-subtitles.mjs",
      source,
      "--out",
      manualOut,
      "--plan",
      manualPath,
    ],
    { stdio: "pipe" },
  );
  const manualImage = rgb(manualOut);
  let leaked = 0;
  for (let y = 900; y < 1300; y++)
    for (let x = 24; x < 1056; x++)
      if (white(manualImage, 1080, x, y)) leaked++;
  assert.equal(
    leaked,
    0,
    "Manual source area excluding subtitles still moved them",
  );
  console.log(
    "Romanian marks, small words, edge fitting, and explicit source-area overrides passed.",
  );
} finally {
  if (process.env.ADSHIFT_KEEP_FIXTURES) console.log(work);
  else rmSync(work, { recursive: true, force: true });
}
