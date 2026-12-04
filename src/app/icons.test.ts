import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import AppleIcon, { contentType, size } from "./apple-icon";

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Reads the entries of an ICO file: each image's size and its PNG bytes. */
function readIco(file: Buffer) {
  expect(file.readUInt16LE(0)).toBe(0); // reserved
  expect(file.readUInt16LE(2)).toBe(1); // type: icon

  return Array.from({ length: file.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + 16 * i;
    const length = file.readUInt32LE(entry + 8);
    const offset = file.readUInt32LE(entry + 12);
    return {
      size: file.readUInt8(entry),
      png: file.subarray(offset, offset + length),
    };
  });
}

describe("favicon.ico", () => {
  it("holds 16, 32 and 48 px PNG images", async () => {
    const images = readIco(
      await readFile(new URL("./favicon.ico", import.meta.url)),
    );

    expect(images.map((image) => image.size)).toEqual([16, 32, 48]);
    for (const { size, png } of images) {
      expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);
      // PNG IHDR: width and height are the first fields after the 16-byte prefix.
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
    }
  });
});

describe("apple-icon", () => {
  it("renders a 180x180 PNG", async () => {
    const png = Buffer.from(await AppleIcon().arrayBuffer());

    expect(size).toEqual({ width: 180, height: 180 });
    expect(contentType).toBe("image/png");
    expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    expect(png.readUInt32BE(16)).toBe(180);
    expect(png.readUInt32BE(20)).toBe(180);
  });
});
