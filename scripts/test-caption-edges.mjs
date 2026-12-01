import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import ffmpeg from "ffmpeg-static";
import { subtitlePresence } from "../src/captions/presence.ts";
import { detectedRegion } from "../src/captions/detection.ts";

const work = mkdtempSync(join(tmpdir(), "adshift-caption-edges-"));
const ff = (args) => execFileSync(ffmpeg,
  ["-hide_banner", "-loglevel", "error", "-y", ...args],
  { maxBuffer: 24 * 1024 * 1024 });
try {
  const source = join(work, "source.mp4"), out = join(work, "out.mp4");
  // Pale skin immediately outside thick black lettering reproduced the copied
  // triangles in the user's ad. Lift it onto red to make any leakage measurable.
  ff(["-f", "lavfi", "-i", "color=c=0xc53030:s=720x900:r=12",
    "-vf", "drawbox=x=0:y=750:w=720:h=150:color=0xf3c7a6:t=fill," +
      "drawtext=fontfile=resources/Montserrat-Bold.ttf:text='TATA STAU':fontcolor=white:fontsize=32:borderw=5:bordercolor=black:x=155:y=830," +
      "drawtext=fontfile=resources/Montserrat-Bold.ttf:text='SINGURI':fontcolor=0x00d8f5:fontsize=32:borderw=5:bordercolor=black:x=350:y=830",
    "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]);
  const frames = [0, 0.25, 0.5, 0.75].map(time => {
    const png = ff(["-ss", String(time), "-i", source,
      "-vf", "crop=iw:trunc(ih*0.45/2)*2:0:ih-oh,scale=960:-2",
      "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
    return { time, image: "data:image/png;base64," + png.toString("base64"),
      width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  });
  const cues = [{ start: 0, end: 1, text: "TATA STAU SINGURI", confidence: 95,
    x: 0.215, y: 0.922, w: 0.49, h: 0.036 }];
  const detections = subtitlePresence(frames, cues, 1);
  assert.equal(detections.length, 4, "Outlined white/cyan sentence missed");
  const destination = { x: 0.1, y: 0.35, w: 0.8, h: 0.1 };
  const plan = { enabled: true, method: "pixels", cues, detections,
    region: detectedRegion(detections), destination, x: 0.5, y: 0.45,
    fontSize: 48, maxWidth: 0.8, repair: true };
  // Simulate an OCR/highlight transition that only sees the middle of the row.
  // Whole neighboring words must survive and the measured result must still fit.
  plan.cues = cues.map(c => ({...c, x:0.35, w:0.12, text:"STAU"}));
  plan.detections = detections.map(c => ({...c, x:0.35, w:0.12,
    words:c.words.filter(b => b.x+b.w/2>=0.35 && b.x+b.w/2<=0.47)}));
  const json = join(work, "plan.json");
  writeFileSync(json, JSON.stringify(plan));
  execFileSync(process.execPath,
    ["scripts/relocate-subtitles.mjs", source, "--plan", json, "--out", out],
    { stdio: "pipe" });
  const rgb = ff(["-i", out, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  let skin = 0, white = 0, cyan = 0, black = 0;
  const whiteXs=[], cyanXs=[];
  for (let y = 650; y < 880; y++) for (let x = 70; x < 1010; x++) {
    const at = (y * 1080 + x) * 3, r = rgb[at], g = rgb[at + 1], b = rgb[at + 2];
    if (r > 190 && g > 140 && b > 105 && r > g * 1.1 && g > b * 1.1) skin++;
    if (Math.min(r, g, b) > 210) {white++;whiteXs.push(x);}
    if (g > 150 && b > 150 && r < 100) {cyan++;cyanXs.push(x);}
    if (Math.max(r, g, b) < 60) black++;
  }
  assert.ok(white > 1000 && cyan > 1000 && black > 1000,
    `Original lettering/outline lost: ${JSON.stringify({white, cyan, black})}`);
  assert.ok(skin < 30, `Background fragments copied around lettering: ${skin} pale pixels`);
  assert.ok(Math.max(...cyanXs)-Math.min(...cyanXs)>250,"Last word was clipped by narrow OCR bounds");
  assert.ok(Math.min(...whiteXs)>=destination.x*1080 && Math.max(...cyanXs)<=(destination.x+destination.w)*1080,
    "Recovered words exceeded the destination box");
  console.log(`Subtitle edge cleanup passed: ${skin} pale background pixels; original white/cyan lettering and dark outlines retained.`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
