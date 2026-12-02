/**
 * 城市视图生成器（1x 188×406，前端按 2x 显示）
 * 素材：tools/mapgen/assets/dotown-1x/（DRTOWN，仅本地，不入库）
 *
 * 用法：node tools/mapgen/town.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from './pngdecode.mjs';
import { encodePNG, nearestScale } from './png.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPR = path.join(HERE, 'assets', 'dotown-1x');
const OUT = path.join(HERE, 'out');

const W = 188;
const H = 406;

const P = {
  skyTop: [110, 182, 216],
  skyBottom: [176, 216, 232],
  hill: [96, 132, 104],
  hillDark: [78, 112, 88],
  grass: [111, 154, 79],
  grassDark: [92, 132, 66],
  grassLight: [137, 178, 98],
  road: [194, 163, 114],
  roadDark: [156, 128, 86],
  stone: [176, 172, 160],
  stoneDark: [140, 136, 126],
  water: [74, 132, 150],
  wood: [138, 101, 68],
  ink: [40, 34, 28],
  lamp: [255, 214, 128],
};

function mulberry32(a) {
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rnd = mulberry32(20261202);
const buf = new Uint8ClampedArray(W * H * 4);

function put(x, y, c, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const o = (y * W + x) * 4;
  if (a >= 255) {
    buf[o] = c[0];
    buf[o + 1] = c[1];
    buf[o + 2] = c[2];
    buf[o + 3] = 255;
    return;
  }
  const t = a / 255;
  buf[o] = buf[o] * (1 - t) + c[0] * t;
  buf[o + 1] = buf[o + 1] * (1 - t) + c[1] * t;
  buf[o + 2] = buf[o + 2] * (1 - t) + c[2] * t;
  buf[o + 3] = 255;
}

function rect(x, y, w, h, c) {
  for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) put(x + i, y + j, c);
}

function loadSprite(name) {
  const file = path.join(SPR, `${name}.png`);
  if (!fs.existsSync(file)) return null;
  const img = decodePNG(fs.readFileSync(file));
  return img;
}

function blit(img, x, y, tint = 1) {
  for (let sy = 0; sy < img.height; sy += 1) {
    for (let sx = 0; sx < img.width; sx += 1) {
      const i = (sy * img.width + sx) * 4;
      const a = img.rgba[i + 3];
      if (a < 8) continue;
      put(
        x + sx,
        y + sy,
        [img.rgba[i] * tint, img.rgba[i + 1] * tint, img.rgba[i + 2] * tint],
        a,
      );
    }
  }
}

// ---------------------------------------------------------------- 天空与远景

const SKY_END = 150;

for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    if (y < SKY_END) {
      const t = y / SKY_END;
      const c = [
        P.skyTop[0] + (P.skyBottom[0] - P.skyTop[0]) * t,
        P.skyTop[1] + (P.skyBottom[1] - P.skyTop[1]) * t,
        P.skyTop[2] + (P.skyBottom[2] - P.skyTop[2]) * t,
      ];
      put(x, y, c);
    } else {
      put(x, y, P.grass);
    }
  }
}

// 云
for (let i = 0; i < 5; i += 1) {
  const cx = Math.floor(rnd() * W);
  const cy = 20 + Math.floor(rnd() * 70);
  const cw = 12 + Math.floor(rnd() * 18);
  const ch = 3 + Math.floor(rnd() * 3);
  for (let j = 0; j < ch; j += 1) {
    const w2 = cw - j * 2;
    if (w2 <= 0) break;
    rect(cx - (w2 >> 1), cy + j, w2, 1, [238, 246, 250]);
  }
}

// 远山
for (let x = 0; x < W; x += 1) {
  const h1 = 96 + Math.round(Math.sin(x * 0.05) * 6 + Math.sin(x * 0.017 + 1.7) * 9);
  const h2 = 118 + Math.round(Math.sin(x * 0.07 + 2.2) * 5 + Math.sin(x * 0.023) * 7);
  for (let y = h1; y < SKY_END; y += 1) put(x, y, P.hillDark);
  for (let y = h2; y < SKY_END; y += 1) put(x, y, P.hill);
}

// 草地纹理
for (let y = SKY_END; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const r = rnd();
    if (r > 0.94) put(x, y, P.grassLight);
    else if (r < 0.05) put(x, y, P.grassDark);
  }
}

// ---------------------------------------------------------------- 街道

const ROAD_Y = 236;
const ROAD_H = 40;
const BUILD_BASE = ROAD_Y + 2;

for (let y = ROAD_Y; y < ROAD_Y + ROAD_H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const edge = y === ROAD_Y || y === ROAD_Y + ROAD_H - 1;
    put(x, y, edge ? P.roadDark : P.road);
  }
}
// 石板缝
for (let y = ROAD_Y + 2; y < ROAD_Y + ROAD_H - 1; y += 4) {
  for (let x = (y % 8) * 3; x < W; x += 11) put(x, y, P.roadDark);
}

// ---------------------------------------------------------------- 建筑

// 后排：压暗表示远景
const backRow = [
  { name: 'school', x: 26 },
  { name: 'dome', x: 60 },
  { name: 'house', x: 92 },
  { name: 'stall', x: 128 },
  { name: 'house', x: 156 },
];
for (const b of backRow) {
  const img = loadSprite(b.name);
  if (!img) continue;
  blit(img, b.x, BUILD_BASE - 14 - img.height, 0.7);
}

const buildings = [
  { name: 'house', x: 6 },
  { name: 'stall', x: 44 },
  { name: 'house', x: 78 },
  { name: 'torii', x: 110 },
  { name: 'house', x: 144 },
];

const windows = [];

for (const b of buildings) {
  const img = loadSprite(b.name);
  if (!img) continue;
  const bx = b.x;
  const by = BUILD_BASE - img.height;
  blit(img, bx, by);
  rect(bx + 1, BUILD_BASE, img.width - 2, 2, [70, 96, 58]);
  windows.push({ x: bx + Math.round(img.width * 0.28), y: by + Math.round(img.height * 0.44) });
  windows.push({ x: bx + Math.round(img.width * 0.66), y: by + Math.round(img.height * 0.44) });
}

// 路灯
function lampPost(x) {
  const base = ROAD_Y - 1;
  rect(x, base - 22, 1, 22, P.ink);
  rect(x - 2, base - 26, 5, 4, P.ink);
  rect(x - 1, base - 25, 3, 2, P.lamp);
}
lampPost(36);
lampPost(126);

// 树
function tree(x, y) {
  rect(x, y, 3, 5, P.wood);
  for (let j = 0; j < 7; j += 1) {
    const w = j < 2 ? 3 : j < 5 ? 7 : 5;
    rect(x + 1 - (w >> 1), y - 8 + j, w, 1, j < 3 ? [72, 112, 62] : [58, 96, 54]);
  }
}
tree(24, ROAD_Y + 30);
tree(150, ROAD_Y + 34);
tree(96, ROAD_Y + 44);
tree(52, ROAD_Y + 48);

// 前景小路
for (let y = ROAD_Y + ROAD_H; y < H; y += 1) {
  const t = (y - ROAD_Y - ROAD_H) / (H - ROAD_Y - ROAD_H);
  const half = 6 + Math.round(t * 22);
  const cx = W >> 1;
  for (let x = cx - half; x <= cx + half; x += 1) put(x, y, rnd() > 0.15 ? P.road : P.roadDark);
}

// 池塘
for (let y = 340; y < 372; y += 1) {
  for (let x = 18; x < 62; x += 1) {
    const dx = (x - 40) / 22;
    const dy = (y - 356) / 16;
    if (dx * dx + dy * dy < 1) put(x, y, rnd() > 0.9 ? [96, 158, 172] : P.water);
  }
}

// ---------------------------------------------------------------- 输出

function render(night) {
  const out = Buffer.from(buf);
  if (night) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = Math.round(out[i] * 0.58);
      out[i + 1] = Math.round(out[i + 1] * 0.64);
      out[i + 2] = Math.round(out[i + 2] * 0.9);
    }
    for (const w of windows) {
      for (let dy = -1; dy <= 2; dy += 1) {
        for (let dx = -1; dx <= 2; dx += 1) {
          const o = ((w.y + dy) * W + w.x + dx) * 4;
          if (o < 0 || o >= out.length) continue;
          const k = dx >= 0 && dx <= 1 && dy >= 0 && dy <= 1 ? 1 : 0.45;
          out[o] = Math.min(255, Math.round(out[o] + 255 * k));
          out[o + 1] = Math.min(255, Math.round(out[o + 1] + 200 * k));
          out[o + 2] = Math.min(255, Math.round(out[o + 2] + 110 * k));
        }
      }
    }
    // 路灯亮
    for (const lx of [36, 126]) {
      const ly = ROAD_Y - 24;
      for (let dy = -6; dy <= 10; dy += 1) {
        for (let dx = -6; dx <= 6; dx += 1) {
          const d = Math.hypot(dx, dy);
          if (d > 6) continue;
          const o = ((ly + dy) * W + lx + dx) * 4;
          if (o < 0 || o >= out.length) continue;
          const k = (1 - d / 6) * 0.5;
          out[o] = Math.min(255, Math.round(out[o] + 255 * k));
          out[o + 1] = Math.min(255, Math.round(out[o + 1] + 190 * k));
          out[o + 2] = Math.min(255, Math.round(out[o + 2] + 100 * k));
        }
      }
    }
  }
  return out;
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, night] of [
  ['town-day', false],
  ['town-night', true],
]) {
  const rgba = render(night);
  fs.writeFileSync(path.join(OUT, `${name}.png`), encodePNG(W, H, rgba));
  const big = nearestScale(W, H, rgba, 2);
  fs.writeFileSync(path.join(OUT, `${name}@2x.png`), encodePNG(big.width, big.height, big.rgba));
}

// 角色单独导出，前端做走动动画
for (const [src, dst] of [
  ['person_a', 'char-a'],
  ['person_b', 'char-b'],
]) {
  const file = path.join(SPR, `${src}.png`);
  if (fs.existsSync(file)) fs.copyFileSync(file, path.join(OUT, `${dst}.png`));
}

console.log(`town ${W}x${H} -> ${OUT}`);
