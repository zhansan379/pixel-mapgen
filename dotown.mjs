/**
 * DOTOWN 素材：下载 → 还原成 1x 像素图。
 * 素材版权归前田デザイン室，条款禁止再分发；这里只做本地缓存，目录已 gitignore。
 *
 * 用法：node tools/mapgen/dotown.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from './pngdecode.mjs';
import { encodePNG, nearestScale } from './png.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'assets', 'dotown');
const OUT = path.join(HERE, 'assets', 'dotown-1x');

const BASE = 'https://dotown.maeda-design-room.net/wp-content/uploads';
const ASSETS = {
  house: `${BASE}/2022/07/town_house_02.png`,
  school: `${BASE}/2022/01/town_school_01.png`,
  torii: `${BASE}/2022/01/town_torii_01.png`,
  stall: `${BASE}/2024/09/town_stall_01.png`,
  vending: `${BASE}/2022/01/town_vendingmachine_01.png`,
  dome: `${BASE}/2024/09/town_kyoceramicdome_01.png`,
  person_a: `${BASE}/2025/10/person_maskman_01.png`,
  person_b: `${BASE}/2025/10/person_goddess_01.png`,
};

async function download() {
  fs.mkdirSync(SRC, { recursive: true });
  for (const [name, url] of Object.entries(ASSETS)) {
    const file = path.join(SRC, `${name}.png`);
    if (fs.existsSync(file) && fs.statSync(file).size > 200) continue;
    const res = await fetch(url, { headers: { 'User-Agent': 'local-dev-preview' } });
    if (!res.ok) {
      console.log(`skip ${name}: ${res.status}`);
      continue;
    }
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    await new Promise((r) => setTimeout(r, 400));
  }
}

function detectScale(img) {
  for (const s of [60, 40, 30, 20, 10, 8, 6, 5, 4, 3, 2]) {
    if (img.width % s !== 0) continue;
    let ok = true;
    for (let y = 0; y < img.height && ok; y += s) {
      for (let x = 0; x < img.width; x += s) {
        const i = (y * img.width + x) * 4;
        for (let dy = 0; dy < s && ok; dy += 1) {
          for (let dx = 0; dx < s; dx += 1) {
            const j = ((y + dy) * img.width + (x + dx)) * 4;
            if (
              img.rgba[i] !== img.rgba[j] ||
              img.rgba[i + 1] !== img.rgba[j + 1] ||
              img.rgba[i + 2] !== img.rgba[j + 2]
            ) {
              ok = false;
              break;
            }
          }
        }
      }
    }
    if (ok) return s;
  }
  return 1;
}

function downsample(img, s) {
  const w = img.width / s;
  const h = img.height / s;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = ((y * s + (s >> 1)) * img.width + (x * s + (s >> 1))) * 4;
      const o = (y * w + x) * 4;
      rgba[o] = img.rgba[i];
      rgba[o + 1] = img.rgba[i + 1];
      rgba[o + 2] = img.rgba[i + 2];
      rgba[o + 3] = img.rgba[i + 3];
    }
  }
  return { width: w, height: h, rgba };
}

await download();

fs.mkdirSync(OUT, { recursive: true });
for (const file of fs.readdirSync(SRC)) {
  if (!file.endsWith('.png')) continue;
  const img = decodePNG(fs.readFileSync(path.join(SRC, file)));
  const s = detectScale(img);
  const small = downsample(img, s);
  fs.writeFileSync(path.join(OUT, file), encodePNG(small.width, small.height, small.rgba));
  const big = nearestScale(small.width, small.height, small.rgba, 4);
  fs.writeFileSync(
    path.join(OUT, file.replace('.png', '@4x.png')),
    encodePNG(big.width, big.height, big.rgba),
  );
  console.log(`${file}  ${img.width}x${img.height} /${s} -> ${small.width}x${small.height}`);
}
