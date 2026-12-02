import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import ffmpeg from "ffmpeg-static";
import { subtitlePresence } from "../src/captions/presence.ts";
const work = mkdtempSync(join(tmpdir(), "adshift-caption-check-"));
const run = (args) =>
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    maxBuffer: 24 * 1024 * 1024,
  });
try {
  const source = join(work, "source.mp4"),
    out = join(work, "out.mp4"),
    plan = join(work, "plan.json");
  run([
    "-f",
    "lavfi",
    "-i",
    "color=c=0x6b777d:s=720x900:r=12",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-vf",
    "drawbox=x=0:y=450:w=720:h=200:color=0xc53030:t=fill,drawbox=x=80:y=830:w=20:h=30:color=black:t=fill,drawbox=x=85:y=835:w=10:h=20:color=white:t=fill,drawbox=x=545:y=830:w=20:h=30:color=black:t=fill,drawbox=x=550:y=835:w=10:h=20:color=white:t=fill,drawbox=x=210:y=820:w=300:h=60:color=0x9400c9:t=fill:enable='lt(t,0.7)',drawtext=fontfile=resources/Montserrat-Bold.ttf:text='HELLO WORLD':fontcolor=white:fontsize=32:borderw=3:bordercolor=black:x=(w-text_w)/2:y=h-65:enable='lt(t,0.7)',drawbox=x=350:y=840:w=20:h=16:color=lime:t=fill:enable='gt(t,1.05)'",
    "-t",
    "1.5",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    source,
  ]);
  const seeds = [
    {
      start: 0,
      end: 0.7,
      text: "HELLO WORLD",
      confidence: 100,
      x: 0.3,
      y: 0.928,
      w: 0.4,
      h: 0.03,
    },
  ];
  const frames = [0, 0.25, 0.5, 0.75, 1, 1.25].map((time) => {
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
  const detections = subtitlePresence(frames, seeds, 1.5);
  assert.ok(detections.length >= 2, "Confirmed lettering was missed");
  assert.ok(
    detections.every((d) => d.end < 1),
    "Isolated bright object was accepted without subtitles",
  );
  assert.ok(
    detections.some((d) => d.words.some((w) => w.text === "highlight")),
    "Original highlight block was missed",
  );
  writeFileSync(
    plan,
    JSON.stringify({
      enabled: true,
      method: "pixels",
      region: { x: 0.1, y: 0.9, w: 0.8, h: 0.085 },
      x: 0.45,
      y: 0.65,
      fontSize: 48,
      repair: true,
      detections,
      cues: [
        {
          start: 0,
          end: 0.7,
          text: "HELLO WORLD",
          confidence: 100,
          x: 0.3,
          y: 0.92,
          w: 0.4,
          h: 0.05,
        },
      ],
    }),
  );
  execFileSync(
    process.execPath,
    ["scripts/relocate-subtitles.mjs", source, "--out", out, "--plan", plan],
    { stdio: "pipe" },
  );
  let meta = "";
  try {
    execFileSync(ffmpeg, ["-hide_banner", "-i", out], { stdio: "pipe" });
  } catch (e) {
    meta = e.stderr.toString();
  }
  assert.match(meta, /1080x1920/);
  assert.match(meta, /Audio: aac/);
  const rgb = run([
    "-i",
    out,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  ]);
  const pixel = (x, y) => [
    ...rgb.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3),
  ];
  const clear = pixel(24, 1160);
  assert.ok(
    clear[0] > 160 && clear[1] < 90 && clear[2] < 90,
    `Opaque subtitle strip covered the original background: ${clear}`,
  );
  let lifted = 0,
    old = 0,
    purple = 0,
    speckles = 0;
  for (let y = 1050; y < 1300; y++)
    for (let x = 100; x < 900; x++) {
      const p = pixel(x, y);
      if (Math.min(...p) > 215) lifted++;
      if (p[0] > 100 && p[1] < 70 && p[2] > 130) purple++;
    }
  for (let y = 1740; y < 1890; y++)
    for (let x = 100; x < 900; x++) {
      const p = pixel(x, y);
      if (Math.min(...p) > 215) old++;
    }
  for (let y = 1160; y < 1230; y++)
    for (let x = 1000; x < 1040; x++) {
      const p = pixel(x, y);
      if (Math.min(...p) > 215 || Math.max(...p) < 50) speckles++;
    }
  assert.ok(
    speckles < 5,
    `Non-text highlights leaked into lifted mask: ${speckles}`,
  );
  assert.ok(purple > 500, `Original purple highlight styling lost: ${purple}`);
  const later = run([
    "-ss",
    "1.2",
    "-i",
    out,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  ]);
  // A new detail appears at the former subtitle position after a long pause.
  const backgroundDetail = (1810 * 1080 + 540) * 3;
  assert.ok(later[backgroundDetail + 1] > 170 && later[backgroundDetail] < 80,
    "A stale subtitle mask erased product detail during a caption-free interval");
  let unexpected = 0;
  for (let y = 1050; y < 1300; y++)
    for (let x = 75; x < 900; x++) {
      const offset = (y * 1080 + x) * 3;
      const p = [...later.subarray(offset, offset + 3)];
      if (Math.min(...p) > 215 || Math.max(...p) < 50) unexpected++;
    }
  assert.ok(
    unexpected < 5,
    `Pixels lifted during subtitle-free interval: ${unexpected}`,
  );
  assert.ok(lifted > 100, `Lifted glyphs missing: ${lifted}`);
  assert.ok(old < 30, `Original subtitles remain: ${old}`);
  // The actual burned-in text remains visible through this deliberate OCR gap.
  // Foreground extraction must be allowed to miss frames without turning off
  // source repair and flashing the original words back into the export.
  const savedPlan = JSON.parse(readFileSync(plan, "utf8"));
  const gapPlan = {
    ...savedPlan,
    cues: [
      {...savedPlan.cues[0], start:0, end:0.25},
      {...savedPlan.cues[0], start:0.6, end:0.7},
    ],
    detections: detections.filter(c=>c.end<=0.3 || c.start>=0.6),
  };
  const gapJson = join(work,"detection-gap.json");
  writeFileSync(gapJson,JSON.stringify(gapPlan));
  const originalWhiteCounts = file => {
    const data=run(["-i",file,"-vf","crop=800:150:100:1740","-pix_fmt","rgb24","-f","rawvideo","pipe:1"]);
    const frameBytes=800*150*3, counts=[];
    for(let frame=0;frame<data.length/frameBytes;frame++) {
      let white=0;
      for(let i=frame*frameBytes;i<(frame+1)*frameBytes;i+=3)
        if(Math.min(data[i],data[i+1],data[i+2])>215)white++;
      counts.push(white);
    }
    return counts;
  };
  for (const method of ["pixels","text"]) {
    const target=join(work,`gap-${method}.mp4`);
    const log=execFileSync(process.execPath,
      ["scripts/relocate-subtitles.mjs",source,"--out",target,"--plan",gapJson,"--method",method],
      {encoding:"utf8",stdio:"pipe"});
    if(method==="pixels") {
      const {spans}=JSON.parse(log.match(/Subtitle placement: (.+)/)[1]);
      assert.ok(spans.some((s,i)=>i>0 && s[0]-spans[i-1][1]>0.08),"Fixture did not produce the missed-detection gap");
    }
    const counts=originalWhiteCounts(target);
    assert.ok(counts.length>=18,"Export lost frames");
    assert.ok(Math.max(...counts)<30,`${method}: original text flashed back during a detection gap (${counts})`);
  }
  const unrepaired=join(work,"gap-without-repair.mp4");
  execFileSync(process.execPath,
    ["scripts/relocate-subtitles.mjs",source,"--out",unrepaired,"--plan",gapJson,"--no-repair"],
    {stdio:"pipe"});
  assert.ok(Math.max(...originalWhiteCounts(unrepaired))>100,"Disabling repair no longer leaves the original text visible");
  const before = readFileSync(out);
  assert.throws(() =>
    execFileSync(
      process.execPath,
      ["scripts/relocate-subtitles.mjs", source, "--out", out, "--plan", plan],
      { stdio: "pipe" },
    ),
  );
  assert.deepEqual(readFileSync(out), before);
  console.log(
    "Subtitle video checks passed: 1080×1920 + audio; continuous source repair through missed detections in both methods; repair-off option; transparent glyph lift; unrelated glints rejected; no overlay during subtitle-free frames; original purple style preserved; existing outputs preserved.",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
