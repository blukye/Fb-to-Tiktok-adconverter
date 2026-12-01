// Advance widths from the bundled TrueType font. OpenType cmap format 4:
// https://learn.microsoft.com/en-us/typography/opentype/spec/cmap
import { readFileSync, writeFileSync } from "node:fs";
const font = readFileSync(
  new URL("../resources/Montserrat-Bold.ttf", import.meta.url),
);
const tables = {};
for (let i = 0; i < font.readUInt16BE(4); i++) {
  const at = 12 + i * 16;
  tables[font.toString("ascii", at, at + 4)] = font.readUInt32BE(at + 8);
}
const units = font.readUInt16BE(tables.head + 18),
  metrics = font.readUInt16BE(tables.hhea + 34);
let cmap;
for (let i = 0; i < font.readUInt16BE(tables.cmap + 2); i++) {
  const at = tables.cmap + 4 + i * 8,
    sub = tables.cmap + font.readUInt32BE(at + 4);
  if (font.readUInt16BE(sub) === 4 && [0, 3].includes(font.readUInt16BE(at)))
    cmap = sub;
}
if (!cmap) throw new Error("A Unicode cmap format 4 is required");
const segments = font.readUInt16BE(cmap + 6) / 2,
  end = cmap + 14,
  start = end + 2 * segments + 2,
  delta = start + 2 * segments,
  range = delta + 2 * segments;
const widths = {};
for (let code = 32; code < 0xffff; code++) {
  let segment = 0;
  while (segment < segments && code > font.readUInt16BE(end + 2 * segment))
    segment++;
  if (segment === segments || code < font.readUInt16BE(start + 2 * segment))
    continue;
  const difference = font.readInt16BE(delta + 2 * segment),
    offset = font.readUInt16BE(range + 2 * segment);
  let glyph = offset
    ? font.readUInt16BE(
        range +
          2 * segment +
          offset +
          2 * (code - font.readUInt16BE(start + 2 * segment)),
      )
    : code;
  if (offset && !glyph) continue;
  glyph = (glyph + difference) & 0xffff;
  if (!glyph) continue;
  widths[String.fromCodePoint(code)] =
    font.readUInt16BE(tables.hmtx + 4 * Math.min(glyph, metrics - 1)) / units;
}
writeFileSync(
  new URL("../resources/font-metrics.json", import.meta.url),
  JSON.stringify(widths),
);
console.log(
  `Stored ${Object.keys(widths).length} bundled font advances; Ă=${widths["Ă"]}, Ț=${widths["Ț"]}`,
);
