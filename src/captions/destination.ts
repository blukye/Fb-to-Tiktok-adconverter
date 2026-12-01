import type { CaptionPlan } from "./detection";
export type DestinationBox = { x: number; y: number; w: number; h: number };
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
export function destinationBox(plan: CaptionPlan): DestinationBox {
  return plan.destination ?? { x: 0.07, y: 0.57, w: 0.76, h: 0.08 };
}
export function setDestination(
  plan: CaptionPlan,
  patch: Partial<DestinationBox>,
): CaptionPlan {
  const previous = destinationBox(plan);
  const w = clamp(patch.w ?? previous.w, 0.2, 0.96),
    h = clamp(patch.h ?? previous.h, 0.03, 0.3);
  const x = clamp(
    patch.x ??
      (patch.w !== undefined
        ? previous.x + previous.w / 2 - w / 2
        : previous.x),
    0.02,
    0.98 - w,
  );
  const y = clamp(patch.y ?? previous.y, 0.02, 0.98 - h);
  return {
    ...plan,
    destination: { x, y, w, h },
    x: x + w / 2,
    y: y + h,
    sourceAreaManual: false,
  };
}
