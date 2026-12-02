import type { CaptionPlan } from "./detection";
export type Bounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};
export function sentenceBounds(plan: CaptionPlan): Bounds {
  const cues = [...(plan.detections ?? []), ...plan.cues];
  const boxes = cues.flatMap((c) => (c.words?.length ? c.words : [c]));
  if (!boxes.length) return { left: 0.1, top: 0.9, right: 0.9, bottom: 0.985 };
  return boxBounds(boxes);
}

export function boxBounds(boxes: { x: number; y: number; w: number; h: number }[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.w);
    bottom = Math.max(bottom, box.y + box.h);
  }
  return { left, top, right, bottom };
}
export function pixelPlacement(
  plan: CaptionPlan,
  bounds: Bounds,
  sourceWidth: number,
  sourceHeight: number,
  crop: { x: number; y: number; w: number; h: number },
) {
  const available = Math.max(
    64,
    2 * Math.min(plan.x * 1080 - 24, 1080 - 24 - plan.x * 1080),
  );
  const destination = plan.destination;
  const widthSpan = Math.max(0.02, bounds.right - bounds.left) * sourceWidth;
  const heightSpan = Math.max(0.005, bounds.bottom - bounds.top) * sourceHeight;
  const target = destination
    ? Math.min(
        (destination.w * 1080 - 8) / (widthSpan + 16),
        (destination.h * 1920 - 8) / (heightSpan + 16),
      ) * widthSpan
    : Math.min(
        (820 * plan.fontSize) / 48,
        (plan.maxWidth ?? 0.8) * 1080,
        available,
      );
  const span = Math.max(0.02, bounds.right - bounds.left) * sourceWidth;
  const layerWidth = Math.max(
    2,
    Math.min(4096, Math.floor(((target / span) * crop.w) / 2) * 2),
  );
  const scale = layerWidth / crop.w;
  return {
    layerWidth,
    destX: Math.round(
      (destination ? destination.x + destination.w / 2 : plan.x) * 1080 -
        (((bounds.left + bounds.right) / 2) * sourceWidth - crop.x) * scale,
    ),
    destY: Math.round(
      (destination ? destination.y + destination.h / 2 : plan.y) * 1920 -
        ((destination ? (bounds.top + bounds.bottom) / 2 : bounds.bottom) *
          sourceHeight -
          crop.y) *
          scale,
    ),
    boxWidth: span * scale,
    boxHeight: (bounds.bottom - bounds.top) * sourceHeight * scale,
  };
}
export function planPlacement(
  plan: CaptionPlan,
  sourceWidth: number,
  sourceHeight: number,
  bounds = sentenceBounds(plan),
) {
  const requested = plan.region ?? { x: 0.1, y: 0.9, w: 0.8, h: 0.085 };
  // Automatic fitting protects marks; explicit source-area edits take precedence.
  const r = plan.sourceAreaManual
    ? {
        x: requested.x,
        y: requested.y,
        right: Math.min(0.999, requested.x + requested.w),
        bottom: Math.min(0.999, requested.y + requested.h),
      }
    : {
        x: Math.max(0.001, Math.min(requested.x, bounds.left - Math.max(0.006, 8 / sourceWidth))),
        y: Math.max(0.001, Math.min(requested.y, bounds.top - Math.max(0.006, 8 / sourceHeight))),
        right: Math.min(
          0.999,
          Math.max(requested.x + requested.w, bounds.right + Math.max(0.006, 8 / sourceWidth)),
        ),
        bottom: Math.min(
          0.999,
          Math.max(requested.y + requested.h, bounds.bottom + Math.max(0.006, 8 / sourceHeight)),
        ),
      };
  const x =
    Math.floor(
      Math.max(2, Math.min(sourceWidth - 4, Math.floor(r.x * sourceWidth))) / 2,
    ) * 2;
  const y =
    Math.floor(
      Math.max(2, Math.min(sourceHeight - 4, Math.floor(r.y * sourceHeight))) /
        2,
    ) * 2;
  const w =
    Math.floor(
      Math.max(
        2,
        Math.min(sourceWidth - x - 2, Math.ceil(r.right * sourceWidth) - x + 1),
      ) / 2,
    ) * 2;
  const h =
    Math.floor(
      Math.max(
        2,
        Math.min(
          sourceHeight - y - 2,
          Math.ceil(r.bottom * sourceHeight) - y + 1,
        ),
      ) / 2,
    ) * 2;
  return {
    ...pixelPlacement(plan, bounds, sourceWidth, sourceHeight, { x, y, w, h }),
    crop: { x, y, w, h },
  };
}
