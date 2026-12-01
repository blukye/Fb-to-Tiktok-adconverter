import type { CaptionPlan } from "./detection";
export type PixelRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  start: number;
  end: number;
  highlight?: boolean;
  ink?: { x: number; y: number; w: number; h: number; highlight?: boolean }[];
};
const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
export function pixelGates(
  plan: CaptionPlan,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
): PixelRect[] {
  const source = plan.detections ?? plan.cues;
  const cues = source
    .filter(
      (c) =>
        Number.isFinite(c.confidence) &&
        c.confidence >= 65 &&
        (c.text.match(/\p{L}/gu) || []).length >= 3,
    )
    .sort((a, b) => a.start - b.start);
  const rects: PixelRect[] = [];
  for (let index = 0; index < cues.length; index++) {
    const cue = cues[index];
    // Nearby observations recover temporarily unreadable highlighted words.
    // The median glyph baseline prevents a tall ornament/glint expanding the band.
    const neighbors = plan.detections
      ? [cue]
      : cues.filter(
          (c) =>
            c.end >= cue.start - 0.45 &&
            c.start <= cue.end + 0.45 &&
            Math.abs(c.y + c.h / 2 - cue.y - cue.h / 2) < 0.04,
        );
    const boxes = neighbors.flatMap((c) => {
      const words = c.words?.filter(
        (word) =>
          word.text !== "highlight" &&
          word.text !== "accent" &&
          word.text !== "word" &&
          word.text !== "mark" &&
          word.confidence >= 35 &&
          (word.text.match(/\p{L}/gu) || []).length >= 2,
      );
      return words?.length ? words : [c];
    });
    const glyphH = median(boxes.map((b) => b.h)),
      centerY = median(boxes.map((b) => b.y + b.h / 2));
    const bounds = [
      ...boxes,
      ...(plan.detections
        ? cues
            .filter(
              (c) =>
                c.end >= cue.start - 0.4 &&
                c.start <= cue.end + 0.4 &&
                Math.abs(c.y + c.h / 2 - cue.y - cue.h / 2) < 0.04,
            )
            .flatMap((c) => c.words ?? [c])
        : []),
    ];
    const bx = Math.min(...bounds.map((b) => b.x)),
      rightEdge = Math.max(...bounds.map((b) => b.x + b.w));
    const padX = Math.max(3, glyphH * height * 0.2),
      padY = Math.max(3, glyphH * height * 0.7);
    const left = Math.max(0, Math.floor(bx * width - x - padX)),
      top = Math.max(0, Math.floor((centerY - glyphH / 2) * height - y - padY));
    const right = Math.min(w, Math.ceil(rightEdge * width - x + padX)),
      bottom = Math.min(
        h,
        Math.ceil((centerY + glyphH / 2) * height - y + padY),
      );
    let start = cue.start,
      end = cue.end;
    const previous = cues[index - 1],
      next = cues[index + 1];
    if (index === 0 && start < 0.3) start = 0;
    if (
      previous &&
      cue.start - previous.end > 0 &&
      cue.start - previous.end <= 0.35
    )
      start = (previous.end + cue.start) / 2;
    if (next && next.start - cue.end > 0 && next.start - cue.end <= 0.35)
      end = (cue.end + next.start) / 2;
    let ink: PixelRect["ink"];
    if (plan.detections) {
      ink = [];
      for (const c of cues.filter(
        (c) => c.end >= cue.start - 0.125 && c.start <= cue.end + 0.125,
      ))
        for (const b of c.words ?? [])
          if (
            b.text !== "highlight" &&
            (b.text !== "mark" || c === cue) &&
            (b.text !== "glyph" || !c.words?.some((b) => b.text === "word"))
          ) {
            const ix = Math.max(0, Math.floor(b.x * width - x - 2)),
              iy = Math.max(0, Math.floor(b.y * height - y - 2));
            const ir = Math.min(w, Math.ceil((b.x + b.w) * width - x + 2)),
              ib = Math.min(h, Math.ceil((b.y + b.h) * height - y + 2));
            if (ir > ix && ib > iy)
              ink.push({ x: ix, y: iy, w: ir - ix, h: ib - iy });
          }
      for (const c of cues.filter(
        (c) => c.end >= cue.start - 0.25 && c.start <= cue.end + 0.25,
      ))
        for (const b of c.words ?? [])
          if (b.text === "highlight") {
            const ix = Math.max(0, Math.floor(b.x * width - x - 2)),
              iy = Math.max(0, Math.floor(b.y * height - y - 2));
            const ir = Math.min(w, Math.ceil((b.x + b.w) * width - x + 2)),
              ib = Math.min(h, Math.ceil((b.y + b.h) * height - y + 2));
            if (ir > ix && ib > iy)
              ink.push({
                x: ix,
                y: iy,
                w: ir - ix,
                h: ib - iy,
                highlight: true,
              });
          }
    }
    if (ink)
      ink = [
        ...new Map(
          ink.map((b) => [`${b.x},${b.y},${b.w},${b.h},${b.highlight}`, b]),
        ).values(),
      ];
    if (right - left >= 3 && bottom - top >= 3)
      rects.push({
        x: plan.detections ? 0 : left,
        y: plan.detections ? 0 : top,
        w: plan.detections ? w : right - left,
        h: plan.detections ? h : bottom - top,
        start,
        end,
        ink,
      });
  }
  return rects;
}
export function gateFilter(rects: PixelRect[]) {
  let result =
    "[pixgatesrc]format=gray,lut=y=0,split=2[pixlettergate0][pixhighlightgate0];";
  for (const [name, highlighted] of [
    ["pixlettergate", false],
    ["pixhighlightgate", true],
  ] as const) {
    let index = 0;
    for (const r of rects)
      for (const box of r.ink ?? [r]) {
        if (r.ink && Boolean(box.highlight) !== highlighted) continue;
        result += `[${name}${index}]drawbox=x=${box.x}:y=${box.y}:w=${box.w}:h=${box.h}:color=white:t=fill:enable='gte(t,${r.start.toFixed(4)})*lt(t,${r.end.toFixed(4)})'[${name}${++index}];`;
      }
    result += `[${name}${index}]null[${name}];`;
  }
  return result;
}
