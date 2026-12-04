// Regenerates src/app/favicon.ico from src/app/icon.svg: run `npm run icons` after
// changing the SVG. The .ico is for browsers and tools that only request /favicon.ico;
// modern browsers use icon.svg directly.
//
// It rasterises the SVG with next/og's ImageResponse (already a dependency, so no
// image tooling is needed) and packs the PNGs into one ICO file, which has supported
// PNG-encoded images since Windows Vista.

import { readFile, writeFile } from "node:fs/promises";
import { createElement } from "react";
// next has no "exports" map, so plain Node needs the full file name.
import { ImageResponse } from "next/og.js";

const SOURCE = new URL("../src/app/icon.svg", import.meta.url);
const TARGET = new URL("../src/app/favicon.ico", import.meta.url);
const SIZES = [16, 32, 48];

async function renderPng(svg, size) {
  const src = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  const image = new ImageResponse(
    createElement("img", { src, width: size, height: size }),
    { width: size, height: size },
  );
  return Buffer.from(await image.arrayBuffer());
}

/** ICO container: a 6-byte header, a 16-byte entry per image, then the images. */
function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  let offset = header.length + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size, 0); // width
    entry.writeUInt8(size, 1); // height
    entry.writeUInt8(0, 2); // palette colours: none
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...images.map(({ png }) => png)]);
}

const svg = await readFile(SOURCE);
const images = [];
for (const size of SIZES) {
  images.push({ size, png: await renderPng(svg, size) });
}
await writeFile(TARGET, packIco(images));
console.log(`Wrote ${TARGET.pathname} (${SIZES.join(", ")} px)`);
