import { mkdir, copyFile, readdir } from "node:fs/promises";
await mkdir("public/ocr/core", { recursive: true });
await copyFile(
  "node_modules/tesseract.js/dist/worker.min.js",
  "public/ocr/worker.min.js",
);
for (const name of await readdir("node_modules/tesseract.js-core")) {
  if (name.includes("lstm.wasm"))
    await copyFile(
      `node_modules/tesseract.js-core/${name}`,
      `public/ocr/core/${name}`,
    );
}
for (const lang of ["eng", "ron"])
  await copyFile(
    `node_modules/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`,
    `public/ocr/${lang}.traineddata.gz`,
  );
await copyFile(
  "node_modules/tesseract.js/LICENSE.md",
  "public/ocr/LICENSE-tesseract.txt",
);
