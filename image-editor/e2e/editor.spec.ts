import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, checksum]);
}

function createTestPng(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.from([0, 0x24, 0x56, 0xd7, 0xff, 0xf5, 0xbd, 0x4d, 0xff]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("imports an image, applies an edit, undoes it, and exports PNG", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Éditeur image" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Navigation principale" }).getByText("Éditeur image")).toBeVisible();
  await page.getByLabel("Fichier image à importer").setInputFiles({
    name: "pixel.png",
    mimeType: "image/png",
    buffer: createTestPng(),
  });

  await expect(page.getByRole("status")).toContainText("pixel.png");
  await expect(page.locator("canvas")).toBeVisible();
  await page.getByRole("button", { name: "Tourner à droite" }).click();
  await expect(page.getByRole("button", { name: "Annuler" })).toBeEnabled();
  await expect(page.getByText("1 × 2 px")).toBeVisible();
  await page.getByRole("button", { name: "Annuler" }).click();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exporter en PNG" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("pixel-edited.png");
});
