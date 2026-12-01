import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
test("workspace, settings, metadata, and preview-only export", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:1420");
  await expect(
    page.getByRole("heading", { name: "Your workspace" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Convert.*videos/ }),
  ).toBeDisabled();
  await page.getByRole("button", { name: /Solid color/ }).click();
  await page.getByLabel("Padding color").fill("#112233");
  await page.reload();
  await expect(page.getByLabel("Padding color")).toHaveValue("#112233");
  await page.getByRole("button", { name: /Blur pad/ }).click();
  await page
    .locator("input[type=file]")
    .setInputFiles(join(tmpdir(), "adshift-fixture.mp4"));
  await expect(
    page.getByText("adshift-fixture.mp4", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("1080 × 1350", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: /Convert 1 video/ }).click();
  await expect(page.getByRole("alert")).toContainText("browser preview");
  await page.getByLabel("Dismiss message").click();
  await page.screenshot({ path: "/tmp/adshift-workspace.png", fullPage: true });
  await page.getByLabel("Help", { exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Close help").click();
  await page.getByLabel("Remove adshift-fixture.mp4").click();
  await expect(
    page.getByText("Big things start with a small drop."),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("accent settings apply immediately and persist, with an accessible folder control", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1420");
  await expect(page.getByText("01 — 03", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Accent hex color").fill("#5844dd");
  await expect(page.locator(".app-shell")).toHaveCSS("--accent", "#5844dd");
  await expect(page.locator(".export-actions .convert-button")).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Settings", exact: true }),
  ).toBeFocused();
  await page.reload();
  await expect(page.locator(".app-shell")).toHaveCSS("--accent", "#5844dd");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const wheel = page.getByRole("group", { name: "Accent color wheel" });
  const bounds = (await wheel.boundingBox())!;
  await page.mouse.click(
    bounds.x + bounds.width / 2 + 40,
    bounds.y + bounds.height / 2 + 30,
  );
  await expect(page.locator(".app-shell")).not.toHaveCSS("--accent", "#5844dd");
  await page.getByRole("button", { name: "Change save folder" }).click();
  await expect(dialog.getByRole("alert")).toContainText("desktop app");
  await page.screenshot({
    path: "/tmp/adshift-preferences.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveCSS("--accent", "#c8dba5");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Change export folder" }),
  ).toBeVisible();
});

test("Fill 9:16 previews a centered crop and remembers the selected mode", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:1420");
  await page
    .locator("input[type=file]")
    .setInputFiles(join(tmpdir(), "adshift-fixture.mp4"));
  const fill = page.getByRole("button", { name: /Fill 9:16/ });
  await fill.click();
  await expect(fill).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".preview-video")).toHaveCSS("object-fit", "cover");
  await expect(
    page.getByText("Edges are cropped to fit 9:16.", { exact: false }),
  ).toBeVisible();
  await expect(page.locator(".export-copy small")).toContainText("Center crop");
  await page.reload();
  await expect(fill).toHaveAttribute("aria-pressed", "true");
  await page
    .locator("input[type=file]")
    .setInputFiles(join(tmpdir(), "adshift-fixture.mp4"));
  await page.getByRole("button", { name: /Blur pad/ }).click();
  await expect(page.locator(".preview-video")).toHaveCSS(
    "object-fit",
    "contain",
  );
  await expect(page.locator(".export-copy small")).toContainText("No cropping");
});

test("moved text controls and dragging change the destination, never the source", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.goto("http://127.0.0.1:1420");
  await page
    .locator("input[type=file]")
    .setInputFiles(join(tmpdir(), "adshift-caption-fixture.mp4"));
  await page
    .getByRole("button", { name: "Lift subtitles", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Lift subtitles",
    exact: true,
  });
  const box = dialog.getByTestId("caption-placeholder");
  await expect(box).toHaveText("text");
  await expect(dialog.getByLabel("Source subtitle top")).toHaveCount(0);
  for (const [key, value] of [
    ["top", "40"],
    ["height", "12"],
    ["width", "70"],
    ["left", "10"],
  ])
    await dialog.getByLabel(`Moved text ${key}`).fill(value);
  expect(
    await box.evaluate((e) => [
      e.style.left,
      e.style.top,
      e.style.width,
      e.style.height,
    ]),
  ).toEqual(["10%", "40%", "70%", "12%"]);
  await dialog.getByLabel("Subtitle relocation method").selectOption("text");
  // Detection starts on entry; no Detect button click is needed.
  await expect(dialog.getByLabel("Caption 1 text")).toContainText("CLEAR", {
    timeout: 90000,
  });
  await dialog
    .getByLabel("Caption 1 text")
    .fill("ȚINE PRODUSUL ÎN CADRU CU ĂÎȚÂȘ");
  expect(
    await box.evaluate((e) => [e.style.top, e.style.width, e.style.height]),
  ).toEqual(["40%", "70%", "12%"]);
  await page.evaluate(() => {
    const w = window as unknown as {
      isTauri: boolean;
      previewCalls: number;
      previewPlan: unknown;
      __TAURI_INTERNALS__: unknown;
    };
    w.isTauri = true;
    w.previewCalls = 0;
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { plan: unknown }) => {
        if (cmd !== "subtitle_preview")
          throw new Error(`Unexpected command ${cmd}`);
        w.previewCalls++;
        w.previewPlan = args.plan;
        await new Promise((r) => setTimeout(r, 150));
        return (
          "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960"><rect width="540" height="960" fill="#697a5f"/></svg>',
          )
        );
      },
    };
  });
  for (const [key, value] of [
    ["top", "45"],
    ["height", "10"],
    ["width", "60"],
    ["left", "15"],
  ])
    await dialog.getByLabel(`Moved text ${key}`).fill(value);
  await page.waitForTimeout(650);
  expect(
    await page.evaluate(
      () => (window as unknown as { previewCalls: number }).previewCalls,
    ),
  ).toBe(0);
  await dialog
    .getByRole("button", { name: "Render preview", exact: true })
    .click();
  await expect(
    dialog.getByAltText("Rendered subtitle relocation preview"),
  ).toBeVisible();
  const before = await page.evaluate(
    () =>
      (
        window as unknown as {
          previewPlan: {
            destination: { x: number; y: number; w: number; h: number };
            region: unknown;
          };
        }
      ).previewPlan,
  );
  expect(before.destination).toEqual({ x: 0.15, y: 0.45, w: 0.6, h: 0.1 });
  await dialog.getByLabel("Moved text top").fill("50");
  await expect(box).toHaveText("text");
  const rect = (await box.boundingBox())!;
  await page.mouse.move(rect.x + 10, rect.y + 10);
  await page.mouse.down();
  await page.mouse.move(rect.x + 30, rect.y + 25, { steps: 5 });
  await page.mouse.up();
  expect(
    Number(await dialog.getByLabel("Moved text left").inputValue()),
  ).toBeGreaterThan(15);
  expect(
    Number(await dialog.getByLabel("Moved text top").inputValue()),
  ).toBeGreaterThan(50);
  await dialog.getByLabel("Moved text height").fill("8");
  await dialog.getByLabel("Moved text width").fill("45");
  await page.waitForTimeout(650);
  expect(
    await page.evaluate(
      () => (window as unknown as { previewCalls: number }).previewCalls,
    ),
  ).toBe(1);
  await dialog
    .getByRole("button", { name: "Render preview", exact: true })
    .click();
  await expect(
    dialog.getByAltText("Rendered subtitle relocation preview"),
  ).toBeVisible();
  const after = await page.evaluate(
    () =>
      (
        window as unknown as {
          previewPlan: {
            destination: { w: number; h: number };
            region: unknown;
            sourceAreaManual: boolean;
          };
        }
      ).previewPlan,
  );
  expect(after.region).toEqual(before.region);
  expect(after.sourceAreaManual).toBe(false);
  expect(after.destination.w).toBe(0.45);
  expect(after.destination.h).toBe(0.08);
  await page.evaluate(() => {
    (window as unknown as { isTauri: boolean }).isTauri = false;
  });
  await dialog.getByLabel("Moved text top").fill("45");
  await page.screenshot({
    path: "/tmp/adshift-moved-text-controls.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Use subtitles", exact: true })
    .click();
  await expect(page.getByLabel("Use lifted subtitles")).toBeChecked();
  await page.getByRole("button", {name:"Edit subtitles", exact:true}).click();
  await expect(dialog.getByLabel("Caption 1 text")).toHaveValue("ȚINE PRODUSUL ÎN CADRU CU ĂÎȚÂȘ");
  await expect(dialog.getByRole("button", {name:"Rescan subtitles", exact:true})).toBeEnabled();
  await expect(dialog.getByRole("button", {name:"Cancel scan", exact:true})).toHaveCount(0);
});

test("automatic scanning starts once per entry and ignores a cancelled scan's late result", async ({page}) => {
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:1420");
  await page.locator("input[type=file]").setInputFiles(join(tmpdir(),"adshift-caption-fixture.mp4"));
  await page.evaluate(()=>{
    const w=window as unknown as {isTauri:boolean; scans:number; pendingScans:Array<(value:unknown[])=>void>;__TAURI_INTERNALS__:unknown};
    w.isTauri=true;w.scans=0;w.pendingScans=[];
    w.__TAURI_INTERNALS__={invoke:(cmd:string)=>{
      if(cmd!=="subtitle_frames")throw new Error(`Unexpected command ${cmd}`);
      w.scans++;
      return new Promise(resolve=>w.pendingScans.push(resolve));
    }};
  });
  const editor=page.getByRole("dialog",{name:"Lift subtitles",exact:true});
  const open=()=>page.getByRole("button",{name:"Lift subtitles",exact:true}).click();
  await open();
  await expect(editor.getByRole("button",{name:"Cancel scan",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as unknown as {scans:number}).scans)).toBe(1);
  await editor.getByLabel("Close subtitle editor").click();
  await open();
  await expect(editor.getByRole("button",{name:"Cancel scan",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as unknown as {scans:number}).scans)).toBe(2);
  await page.evaluate(()=>(window as unknown as {pendingScans:Array<(value:unknown[])=>void>}).pendingScans[0]([]));
  await expect(editor.getByRole("button",{name:"Detect subtitles",exact:true})).toBeDisabled();
  await expect(editor.getByRole("button",{name:"Cancel scan",exact:true})).toBeVisible();
  await editor.getByLabel("Close subtitle editor").click();
  await page.evaluate(()=>{
    const w=window as unknown as {isTauri:boolean;pendingScans:Array<(value:unknown[])=>void>};
    w.pendingScans[1]([]);w.isTauri=false;
  });
  expect(errors).toEqual([]);
});
