/**
 * 像素大陆生成器
 *
 * 输入：技能系 + 章节 + 掌握档位
 * 输出：一张 16-bit 风格的大陆图。进度不是色块，而是：
 *   - 没学过的区域压在迷雾下
 *   - 学过的区域长出营地、村落、城堡和道路
 *
 * 用法：node tools/mapgen/gen.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG, nearestScale } from './png.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');

const MAXW = 208;
const MAXH = 420;
let W = 176;
let H = 380;

// 可调参数：由 studio 的按钮改，默认值保持原样
const DEFAULTS = {
  seaOffset: -0.07, // 越负陆地越多
  ridgeScale: 1, // 山脉数量倍率，0 = 无山
  riverCount: null, // null = 用各模式默认值
  lakeDepth: 0.035, // 洼地积水阈值，越大湖越少
  lakeMin: 22, // 小于这个格数的水坑丢掉
};
const OPTIONS = { ...DEFAULTS };

function useOptions(next = {}) {
  Object.assign(OPTIONS, DEFAULTS, next);
}

// ---------------------------------------------------------------- 随机 / 噪声

function hash2(x, y, seed) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 362437);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

function valueNoise(x, y, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = smooth(x - xi);
  const v = smooth(y - yi);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, y, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amp * valueNoise(x * freq, y * freq, seed + i * 131);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// ---------------------------------------------------------------- 调色板
const C = {
  DEEP: 0,
  WATER: 1,
  SHALLOW: 2,
  FOAM: 3,
  SAND: 4,
  SAND_D: 5,
  GRASS: 6,
  GRASS_D: 7,
  GRASS_L: 8,
  FOREST: 9,
  TREE: 10,
  TREE_L: 11,
  HILL: 12,
  HILL_D: 13,
  ROCK: 14,
  ROCK_L: 15,
  SNOW: 16,
  ROAD: 17,
  ROAD_D: 18,
  WOOD: 19,
  WOOD_D: 20,
  ROOF: 21,
  ROOF_D: 22,
  WALL: 23,
  WALL_D: 24,
  ROCK_D: 25,
  INK: 26,
  FLAG: 27,
  TUNDRA: 28,
  ICE: 29,
  JUNGLE: 30,
};

const PALETTES = {
  snes: {
    fog: '#131b2c',
    colors: [
      '#16304f', '#22456b', '#356e91', '#63a0b4', '#dcc78e', '#bda86f',
      '#6f9a4f', '#5b8242', '#89b262', '#3f6b3c', '#2d5433', '#41764a',
      '#8b9a5c', '#76854b', '#75736c', '#96948a', '#eceade',
      '#c3a473', '#9a7d52', '#8a6544', '#5d442a', '#b4553f', '#7d3527',
      '#e2d5b3', '#b7a985', '#5b5a55', '#241f1a', '#e8d24a', '#9fae8f',
      '#cfe6f2', '#2f6b3a',
    ],
  },
  paper: {
    fog: '#2b3130',
    colors: [
      '#3d5a63', '#4d7079', '#6a9099', '#8fb0b3', '#ddcda0', '#c0ae7f',
      '#7fa258', '#6b8c49', '#93b46a', '#5d7f4a', '#3a5a38', '#4b6d40',
      '#a39d72', '#8a855e', '#847e70', '#ada795', '#f0ebde',
      '#c8af80', '#a68d5f', '#8a6a4a', '#6a4f36', '#a85a45', '#7e4132',
      '#e6dabe', '#c4b694', '#666055', '#2f2a26', '#d9c04a', '#a9b39c',
      '#dfeaf0', '#4a7a45',
    ],
  },
  neon: {
    fog: '#05070f',
    colors: [
      '#0a1426', '#101f3a', '#1c3c5e', '#25587d', '#3a4a66', '#2b3a52',
      '#3a6b58', '#2a5244', '#4c8570', '#2c5a49', '#1d4234', '#3a7a5e',
      '#465a52', '#33443f', '#4d5b6b', '#6f83a0', '#b6ecdc',      '#4a3f2a', '#352e20', '#3a2f28', '#241d18', '#5a2f3a', '#3d1f28',
      '#2b3550', '#1e2740', '#161d2e', '#5b6785', '#ddff49', '#3d5a55',
      '#7fd6e8', '#1e5a3e',
    ],
  },
};

function hexToRgb(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

// ---------------------------------------------------------------- 网格

const idx = new Uint8Array(MAXW * MAXH);
const fogged = new Uint8Array(MAXW * MAXH);
const occupied = new Uint8Array(MAXW * MAXH);
const height = new Float32Array(MAXW * MAXH);
const mount = new Float32Array(MAXW * MAXH);
const peak = new Float32Array(MAXW * MAXH);
const peaks = [];
const moist = new Float32Array(MAXW * MAXH);
const lake = new Uint8Array(MAXW * MAXH);
const fillLevel = new Float32Array(MAXW * MAXH);
const coastDist = new Float32Array(MAXW * MAXH);
const owner = new Uint16Array(MAXW * MAXH);
const buildingRects = [];
const lamps = [];

function px(x, y, c) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  idx[y * W + x] = c;
  occupied[y * W + x] = 1;
}

function rect(x, y, w, h, c) {
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) px(x + i, y + j, c);
  }
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// ---------------------------------------------------------------- 地形

function buildTerrain(seed) {
  let maxV = 0.0001;
  const land = [];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const nx = (x + 0.5) / W;
      const ny = (y + 0.5) / H;

      // 域扭曲：让海岸线碎成海湾、半岛、岬角，而不是同心圆
      const wx = (fbm(nx * 3.2, ny * 3.2, seed + 11, 3) - 0.5) * 0.55;
      const wy = (fbm(nx * 3.2 + 7.1, ny * 3.2 + 3.7, seed + 12, 3) - 0.5) * 0.55;
      const px = nx + wx;
      const py = ny + wy;

      const base = fbm(px * 2.6, py * 2.6, seed + 13, 5);

      const ex = Math.abs(px - 0.5) * 2;
      const ey = Math.abs(py - 0.5) * 2;
      let edge = Math.max(ex, ey) + (fbm(px * 5.0, py * 5.0, seed + 14, 2) - 0.5) * 0.62;
      const env = 1 - Math.pow(Math.min(1, Math.max(0, edge)), 2.6);

      let h = (base - 0.5) * 1.9 * env + OPTIONS.seaOffset;
      const inland = Math.min(1, Math.max(0, (env - 0.5) * 2.5));
      mount[y * W + x] = inland; // 先记下内陆度，山脊稍后画

      moist[y * W + x] = fbm(px * 3.6 + 11.3, py * 3.6 + 5.7, seed + 71, 4);

      const bdRaw = Math.min(x, W - 1 - x, y, H - 1 - y) / 26;
      const bdN = bdRaw + (fbm(x * 0.11, y * 0.11, seed + 19, 2) - 0.5) * 0.5;
      const border = Math.max(0, Math.min(1, bdN));
      h = h * border - (1 - border) * 0.5;

      height[y * W + x] = h;
      if (h > maxV) maxV = h;
      if (h > 0) land.push(h);
    }
  }
  land.sort((a, b) => a - b);
  const p = land[Math.floor(land.length * 0.985)] ?? maxV;
  return Math.max(0.2, p);
}

/** 山脉骨架：几条主脉 + 支脉，所以会分叉，而不是一个个闭合圈 */
function buildMountains(seed) {
  const inlandMask = Float32Array.from(mount.subarray(0, W * H));
  mount.fill(0);
  peak.fill(0);
  peaks.length = 0;
  const landCells = [];
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      if (isLand(x, y)) landCells.push([x, y]);
    }
  }
  if (landCells.length < 40) return;

  const pick = (minD, from, salt) => {
    for (let t = 0; t < 220; t += 1) {
      const c = landCells[Math.floor(hash2(t, seed + salt, 97) * landCells.length)];
      if (!from || Math.hypot(c[0] - from[0], c[1] - from[1]) > minD) return c;
    }
    return null;
  };

  const stamp = (x, y, r) => {
    const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy += 1) {
      for (let dx = -ri; dx <= ri; dx += 1) {
        const d = Math.hypot(dx, dy);
        if (d > r) continue;
        const nx = Math.round(x + dx);
        const ny = Math.round(y + dy);
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const v = Math.pow(Math.max(0, 1 - d / r), 1.7);
        const k = ny * W + nx;
        if (v > mount[k]) mount[k] = v;
      }
    }
  };

  const stampPeak = (x, y, r, power) => {
    const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy += 1) {
      for (let dx = -ri; dx <= ri; dx += 1) {
        const d = Math.hypot(dx, dy);
        if (d > r) continue;
        const nx = Math.round(x + dx);
        const ny = Math.round(y + dy);
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const v = Math.pow(Math.max(0, 1 - d / r), 1.15) * power;
        const k = ny * W + nx;
        if (v > peak[k]) peak[k] = v;
      }
    }
  };

  const spine = (a, b, radius, wob, sd, peakT = null) => {
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const steps = Math.max(10, Math.round(dist * 1.6));
    const nx = -(b[1] - a[1]) / dist;
    const ny = (b[0] - a[0]) / dist;
    let peakDone = false;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const w =
        Math.sin(t * Math.PI * 2.3 + sd) * wob +
        (fbm(t * 9, sd * 0.7, seed + 97, 2) - 0.5) * wob * 1.8;
      const x = a[0] + (b[0] - a[0]) * t + nx * w;
      const y = a[1] + (b[1] - a[1]) * t + ny * w;
      const taper = Math.min(1, Math.min(t, 1 - t) * 7);
      stamp(x, y, radius * (0.3 + 0.7 * taper));

      if (peakT != null && !peakDone && t >= peakT) {
        peakDone = true;
        const pr = Math.max(3, radius * 0.7);
        stampPeak(x, y, pr, 1);
        peaks.push({ x: Math.round(x), y: Math.round(y), r: pr });
      }
    }
  };

  const mains =
    OPTIONS.ridgeScale <= 0
      ? 0
      : Math.max(1, Math.round((W >= 176 ? 3 : 1) * OPTIONS.ridgeScale));
  for (let k = 0; k < mains; k += 1) {
    const a = pick(0, null, k * 13);
    const b = a ? pick(W * 0.45, a, k * 13 + 5) : null;
    if (!a || !b) continue;
    const radius = (W >= 176 ? 5.5 : 3.4) + hash2(k, seed, 5) * 2.2;
    const peakT = 0.3 + hash2(k, seed, 7) * 0.38;
    spine(a, b, radius, 4 + hash2(k, seed, 6) * 5, k + 1, peakT);

    const branches = W >= 176 ? 1 + (k % 2) : 1;
    for (let j = 0; j < branches; j += 1) {
      const t = 0.28 + hash2(k, j, seed + 31) * 0.44;
      const bx = a[0] + (b[0] - a[0]) * t;
      const by = a[1] + (b[1] - a[1]) * t;
      const ang = (hash2(k, j, seed + 41) - 0.5) * 2.6;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * (0.24 + hash2(k, j, seed + 51) * 0.22);
      spine([bx, by], [bx + Math.cos(ang) * len, by + Math.sin(ang) * len], radius * 0.72, 3, k * 7 + j);
    }
  }

  // 只保留内陆，并把山脚往外摊一点
  for (let i = 0; i < W * H; i += 1) {
    const inl = inlandMask[i] ?? 0;
    if (inl < 0.12) {
      mount[i] = 0;
      peak[i] = 0;
      continue;
    }
    const k = 0.55 + 0.45 * inl;
    mount[i] = Math.min(1, mount[i] * k);
    peak[i] = Math.min(1, peak[i] * k);
  }
}


let shapeExp = 1.8;

function paintTerrain(seed, maxV) {
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const v = height[i];
      const dith = BAYER[(y & 3) * 4 + (x & 3)] / 16;

      // 湖：内陆洼地积水
      if (lake[i]) {
        idx[i] = v > 0.16 ? C.WATER : C.SHALLOW;
        continue;
      }

      if (v <= 0) {
        let c = C.DEEP;
        if (v > -0.012) c = C.SHALLOW;
        else if (v > -0.075) c = C.WATER;
        if (c === C.WATER && dith < 0.2) c = C.DEEP;
        idx[i] = c;
        continue;
      }

      const e = Math.min(1, v / maxV);
      const mt = mount[i];
      const pk = peak[i];
      // 湿润度：噪声 + 离海越近越湿；沙漠由干湿决定，而不是单纯纬度
      const m = Math.min(
        1,
        Math.max(0, moist[i] + Math.max(0, 0.24 - coastDist[i] * 0.018)),
      );
      // 温度：赤道热、两极冷
      const lat = 1 - Math.abs((y + 0.5) / H - 0.5) * 1.92;

      let coast = false;
      for (let k = 0; k < 4 && !coast; k += 1) {
        const nx = x + [1, -1, 0, 0][k];
        const ny = y + [0, 0, 1, -1][k];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (height[ny * W + nx] <= 0 || lake[ny * W + nx]) coast = true;
      }
      if (coast && dith > 0.62) {
        idx[i] = C.FOAM;
        continue;
      }

      if (e < 0.035) {
        idx[i] = hash2(x, y, seed + 3) > 0.8 ? C.SAND_D : C.SAND;
        continue;
      }

      // 山：主峰雪顶 / 山脊岩带 / 山麓丘陵，三层用不同阈值和颜色
      if (mt > 0.34 || pk > 0.2) {
        const r = hash2(x, y, seed + 23);
        const cold = lat < 0.35;
        const snowLine = cold ? 0.24 : 0.42;
        if (pk > snowLine) {
          // 主峰：大面积雪顶，边缘掺一点亮岩，避免一整块死白
          idx[i] = r > 0.84 ? C.ROCK_L : C.SNOW;
        } else if (pk > 0.1) {
          // 雪线附近：岩石和残雪混杂
          idx[i] = r > 0.86 ? C.SNOW : r > 0.45 ? C.ROCK_L : C.ROCK;
        } else {
          // 山脊：偏暗的岩带，亮岩只做零星高光
          idx[i] = r > 0.94 ? C.ROCK_L : r < 0.72 ? C.ROCK_D : C.ROCK;
        }
        continue;
      }

      // 山麓：丘陵向草地做 Bayer 抖动过渡
      if (mt > 0.1) {
        const mix = Math.min(1, (mt - 0.1) / 0.26);
        if (dith < mix * 0.9 + 0.05) {
          idx[i] = hash2(x, y, seed + 29) > 0.6 ? C.HILL_D : C.HILL;
          continue;
        }
      }

      if (e < 0.72) {
        if (lat < 0.1) {
          // 冰盖
          idx[i] = hash2(x, y, seed + 5) > 0.25 ? C.ICE : C.SNOW;
        } else if (lat < 0.19) {
          idx[i] = hash2(x, y, seed + 6) > 0.55 ? C.ICE : C.TUNDRA;
        } else if (lat < 0.31) {
          // 针叶林带
          idx[i] = m > 0.46 ? C.FOREST : C.TUNDRA;
        } else if (m < 0.29 && lat > 0.45) {
          // 沙漠
          idx[i] = hash2(x, y, seed + 9) > 0.7 ? C.SAND_D : C.SAND;
        } else if (m < 0.41 && lat > 0.55) {
          // 稀树草原
          idx[i] = hash2(x, y, seed + 11) > 0.62 ? C.SAND_D : C.GRASS_D;
        } else if (m > 0.66 && lat > 0.72) {
          // 热带雨林：加一层深浅叶簇
          const rj = hash2(x, y, seed + 57);
          idx[i] = rj > 0.82 ? C.FOREST : rj < 0.12 ? C.TREE_L : C.JUNGLE;
        } else if (m > 0.58) {
          // 森林：深浅叶簇，避免一大块纯色
          const rf = hash2(x, y, seed + 57);
          idx[i] = rf > 0.92 ? C.TREE : rf < 0.08 ? C.TREE_L : C.FOREST;
        } else {
          const r = hash2(x, y, seed + 17);
          idx[i] = r > 0.95 ? C.GRASS_L : r < 0.05 ? C.GRASS_D : C.GRASS;
        }
        continue;
      }

      const r2 = hash2(x, y, seed + 19);
      idx[i] = r2 > 0.82 ? C.HILL_D : r2 < 0.14 ? C.GRASS_D : C.HILL;
    }
  }
}

const NB = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function makeHeap() {
  const ids = [];
  const keys = [];
  return {
    size: () => ids.length,
    push(id, key) {
      let i = ids.length;
      ids.push(id);
      keys.push(key);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (keys[p] <= keys[i]) break;
        [ids[p], ids[i]] = [ids[i], ids[p]];
        [keys[p], keys[i]] = [keys[i], keys[p]];
        i = p;
      }
    },
    pop() {
      const id = ids[0];
      const key = keys[0];
      const lk = keys.pop();
      const li = ids.pop();
      if (ids.length) {
        keys[0] = lk;
        ids[0] = li;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < keys.length && keys[l] < keys[m]) m = l;
          if (r < keys.length && keys[r] < keys[m]) m = r;
          if (m === i) break;
          [ids[m], ids[i]] = [ids[i], ids[m]];
          [keys[m], keys[i]] = [keys[i], keys[m]];
          i = m;
        }
      }
      return { id, key };
    },
  };
}

/** 海岸距离 + 内陆洼地积水（优先洪水） */
function computeWater() {
  const N = W * H;
  coastDist.fill(999);
  const queue = [];
  for (let i = 0; i < N; i += 1) {
    if (height[i] <= 0) {
      coastDist[i] = 0;
      queue.push(i);
    }
  }
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cur = queue[qi];
    const cx = cur % W;
    const cy = (cur / W) | 0;
    const d = coastDist[cur] + 1;
    for (const [dx, dy] of NB) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (coastDist[ni] > d) {
        coastDist[ni] = d;
        queue.push(ni);
      }
    }
  }

  const filled = fillLevel;
  filled.fill(Infinity);
  const heap = makeHeap();
  for (let i = 0; i < N; i += 1) {
    if (height[i] <= 0) {
      filled[i] = height[i];
      heap.push(i, filled[i]);
    }
  }
  while (heap.size()) {
    const { id, key } = heap.pop();
    if (key > filled[id] + 1e-6) continue;
    const cx = id % W;
    const cy = (id / W) | 0;
    for (const [dx, dy] of NB) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      const nk = Math.max(height[ni], key);
      if (nk < filled[ni] - 1e-6) {
        filled[ni] = nk;
        heap.push(ni, nk);
      }
    }
  }

  lake.fill(0);
  for (let i = 0; i < N; i += 1) {
    if (height[i] <= 0) continue;
    if (filled[i] - height[i] > OPTIONS.lakeDepth) lake[i] = 1;
  }

  // 去掉太小的水坑
  const seen = new Uint8Array(N);
  for (let i = 0; i < N; i += 1) {
    if (!lake[i] || seen[i]) continue;
    const comp = [i];
    seen[i] = 1;
    for (let qi = 0; qi < comp.length; qi += 1) {
      const cur = comp[qi];
      const cx = cur % W;
      const cy = (cur / W) | 0;
      for (const [dx, dy] of NB) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (lake[ni] && !seen[ni]) {
          seen[ni] = 1;
          comp.push(ni);
        }
      }
    }
    if (comp.length < OPTIONS.lakeMin) for (const c of comp) lake[c] = 0;
  }
}

function isLand(x, y) {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  const i = y * W + x;
  return height[i] > 0 && !lake[i];
}

const elevAt = (x, y, maxV) => Math.min(1, Math.max(0, height[y * W + x]) / maxV);

// ---------------------------------------------------------------- 河流

function carveRivers(seed, count, maxV) {
  const sources = [];
  const hi = maxV * 0.7;
  for (let y = 4; y < H - 4; y += 1) {
    for (let x = 4; x < W - 4; x += 1) {
      const v = height[y * W + x];
      if (v > hi && !lake[y * W + x]) sources.push({ x, y, v, used: false });
    }
  }
  sources.sort((a, b) => b.v - a.v);

  let made = 0;
  for (const src of sources) {
    if (made >= count) break;
    if (src.used) continue;
    const far = sources
      .filter((s) => s.used)
      .every((s) => Math.hypot(s.x - src.x, s.y - src.y) > W * 0.24);
    if (!far) continue;
    src.used = true;

    let { x, y } = src;
    const trail = [];
    for (let step = 0; step < 420; step += 1) {
      trail.push([x, y]);
      if (!isLand(x, y)) break;
      let best = null;
      let bestV = height[y * W + x];
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!isLand(nx, ny)) continue;
          const nv = height[ny * W + nx];
          if (nv < bestV) {
            bestV = nv;
            best = [nx, ny];
          }
        }
      }
      if (!best) break;
      if (hash2(x, y, seed + 41) > 0.74) {
        const alt = [best[0] + (best[1] - y), best[1] - (best[0] - x)];
        if (isLand(alt[0], alt[1])) best = alt;
      }
      x = best[0];
      y = best[1];
    }

    for (const [tx, ty] of trail) {
      px(tx, ty, C.SHALLOW);
      if (hash2(tx, ty, seed + 43) > 0.85) px(tx + 1, ty, C.SAND);
    }
    made += 1;
  }

  connectLakes(seed);
}

/** 湖泊出口：从最低的溢出口切一条河到海里，让河和湖连成一套水系 */
function connectLakes(seed) {
  const seen = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i += 1) {
    if (!lake[i] || seen[i]) continue;
    const comp = [i];
    seen[i] = 1;
    for (let qi = 0; qi < comp.length; qi += 1) {
      const cur = comp[qi];
      const cx = cur % W;
      const cy = (cur / W) | 0;
      for (const [dx, dy] of NB) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (lake[ni] && !seen[ni]) {
          seen[ni] = 1;
          comp.push(ni);
        }
      }
    }
    if (comp.length < 30) continue;

    let spill = comp[0];
    for (const c of comp) if (fillLevel[c] < fillLevel[spill]) spill = c;

    let x = spill % W;
    let y = (spill / W) | 0;
    let guard = 0;
    while (guard < 400) {
      guard += 1;
      if (height[y * W + x] <= 0) break;
      let best = null;
      let bestV = Infinity;
      for (const [dx, dy] of NB) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const nv = height[ny * W + nx];
        if (nv < bestV) {
          bestV = nv;
          best = [nx, ny];
        }
      }
      if (!best) break;
      x = best[0];
      y = best[1];
      if (!lake[y * W + x]) {
        px(x, y, C.SHALLOW);
        if (hash2(x, y, seed + 43) > 0.86) px(x + 1, y, C.SAND);
      }
    }
  }
}

// ---------------------------------------------------------------- 植被 / 山
function drawTree(x, y) {
  // 7×8，带明暗层次；比房屋小一圈
  px(x, y, C.WOOD_D);
  px(x, y - 1, C.WOOD_D);
  px(x, y - 8, C.TREE);
  for (let dx = -1; dx <= 1; dx += 1) px(x + dx, y - 7, dx === 0 ? C.TREE_L : C.TREE);
  for (let dx = -2; dx <= 2; dx += 1) px(x + dx, y - 6, dx === 0 ? C.TREE_L : C.TREE);
  for (let dx = -3; dx <= 3; dx += 1) {
    const c = dx <= -2 ? C.TREE : dx <= 0 ? C.TREE_L : C.TREE;
    px(x + dx, y - 5, c);
  }
  for (let dx = -3; dx <= 3; dx += 1) {
    const c = dx <= 0 ? C.TREE_L : C.TREE;
    px(x + dx, y - 4, c);
  }
  for (let dx = -2; dx <= 2; dx += 1) px(x + dx, y - 3, dx <= 0 ? C.TREE : C.FOREST);
  for (let dx = -1; dx <= 1; dx += 1) px(x + dx, y - 2, C.FOREST);
}

function drawMountain(x, y, size, snow) {
  const rows =
    size === 3
      ? [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 21]
      : size === 2
        ? [1, 3, 5, 7, 9, 11, 13, 15, 15]
        : size === 1
          ? [1, 3, 5, 7, 9, 11, 13, 13]
          : [1, 3, 5, 7, 7];
  const snowRows = size === 3 ? 4 : size === 2 ? 2 : size === 1 ? 1 : 0;
  const lean = size >= 2 && hash2(x, y, 11) > 0.5 ? 1 : 0;
  const split = lean ? 1 : -1;
  const base = y - (rows.length - 1);

  for (let k = 0; k < rows.length; k += 1) {
    const half = rows[k] >> 1;
    const notchL = k > 2 && hash2(x, k, 13) > 0.72 ? 1 : 0;
    const notchR = k > 3 && hash2(x, k, 17) > 0.78 ? 1 : 0;
    const left = Math.max(0, half + (k > 1 && !lean ? 1 : 0) - notchL);
    const right = Math.max(0, half + (k > 1 && lean ? 1 : 0) - notchR);
    const yy = base + k;
    for (let dx = -left; dx <= right; dx += 1) {
      let c = C.ROCK;
      if (dx === -left || dx === right) {
        c = C.ROCK_D;
      } else if (k <= snowRows) {
        // 雪帽底边打散，不切齐
        const ragged = k === snowRows && hash2(x + dx, yy, 77) > 0.5;
        c = ragged ? C.ROCK_L : snow ? C.SNOW : C.ROCK_L;
      } else {
        // 左亮右暗的山体 + 岩面颗粒
        const speck = hash2(x + dx, yy, 5);
        if (dx < split) c = speck > 0.86 ? C.ROCK : C.ROCK_L;
        else c = speck < 0.14 ? C.ROCK_L : C.ROCK_D;
        if (dx === split) c = C.ROCK;
      }
      px(x + dx, yy, c);
    }
  }
  const w = rows[rows.length - 1];
  rect(x - (w >> 1), y + 1, w + 1, 1, C.ROCK_D);
}

function scatter(seed, maxV) {
  const blocked = new Uint8Array(W * H);
  const MW = [7, 13, 15, 21];
  const MH = [5, 8, 9, 12];
  const block = (cx, cy, halfW, up, down) => {
    for (let y = cy - up; y <= cy + down; y += 1) {
      for (let x = cx - halfW; x <= cx + halfW; x += 1) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        blocked[y * W + x] = 1;
      }
    }
  };

  // 主峰：在真正的山顶位置放一座带雪帽的大山，保证每座岛有明确的主峰
  for (const p of peaks) {
    if (p.x < 12 || p.x >= W - 12 || p.y < 14 || p.y >= H - 2) continue;
    if (!isLand(p.x, p.y)) continue;
    if (peak[p.y * W + p.x] < 0.2) continue;
    if (occupied[p.y * W + p.x] || blocked[p.y * W + p.x]) continue;
    drawMountain(p.x, p.y, 3, true);
    block(p.x, p.y, 11, 12, 2);
  }

  for (let y = 8; y < H - 2; y += 1) {
    for (let x = 5; x < W - 5; x += 1) {
      const i = y * W + x;
      if (occupied[i] || blocked[i]) continue;
      if (!isLand(x, y)) continue;
      if (mount[i] < 0.18) continue;
      if (peak[i] > 0.3) continue;
      const r = hash2(x, y, seed + 67);
      if (r > 0.06) continue;
      let clear = true;
      for (let dy = -3; dy <= 2 && clear; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          if (occupied[(y + dy) * W + (x + dx)]) clear = false;
        }
      }
      if (!clear) continue;
      const size = mount[i] > 0.58 ? 2 : mount[i] > 0.34 ? 1 : 0;
      drawMountain(x, y, size, false);
      block(x, y, MW[size] >> 1, MH[size] - 1, 2);
    }
  }

  for (let y = 9; y < H - 2; y += 1) {
    for (let x = 4; x < W - 4; x += 1) {
      const i = y * W + x;
      if (occupied[i] || blocked[i]) continue;
      const c = idx[i];
      const r = hash2(x, y, seed + 61);
      if (c === C.FOREST && r > 0.68) {
        drawTree(x, y);
      } else if (c === C.GRASS && r > 0.994) {
        drawTree(x, y);
      }
    }
  }
}

// ---------------------------------------------------------------- 章节点位

/** 远征路线：归一化坐标，按顺序走过去就是章节顺序 */
const ROUTES = {
  coast: [
    [0.46, 0.04], [0.26, 0.1], [0.13, 0.24], [0.16, 0.4],
    [0.27, 0.53], [0.31, 0.68], [0.45, 0.82], [0.64, 0.9],
  ],
  spine: [
    [0.78, 0.06], [0.64, 0.16], [0.52, 0.28], [0.46, 0.43],
    [0.5, 0.58], [0.56, 0.72], [0.62, 0.88],
  ],
  crossing: [
    [0.06, 0.28], [0.24, 0.22], [0.41, 0.34], [0.54, 0.28],
    [0.69, 0.38], [0.8, 0.52], [0.9, 0.7],
  ],
  island: [
    [0.5, 0.08], [0.34, 0.2], [0.63, 0.24], [0.44, 0.36],
    [0.7, 0.44], [0.36, 0.54], [0.6, 0.62], [0.44, 0.74],
    [0.66, 0.82], [0.5, 0.92],
  ],
};

function resampleRoute(points, count) {
  const segs = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const d = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    segs.push(d);
    total += d;
  }
  const out = [];
  for (let k = 0; k < count; k += 1) {
    const target = (total * k) / Math.max(1, count - 1);
    let acc = 0;
    let i = 0;
    while (i < segs.length - 1 && acc + segs[i] < target) {
      acc += segs[i];
      i += 1;
    }
    const t = segs[i] ? (target - acc) / segs[i] : 0;
    out.push([
      (points[i][0] + (points[i + 1][0] - points[i][0]) * t) * W,
      (points[i][1] + (points[i + 1][1] - points[i][1]) * t) * H,
    ]);
  }
  return out;
}

function placeByRoute(routeId, count, maxV) {
  const pts = resampleRoute(ROUTES[routeId], count);
  return placePoints(pts, maxV);
}

/** 自适应路线：沿岛的南北主轴走，横向随岛宽摆动 */
function placeAuto(count, seed, maxV) {
  const spine = [];
  for (let y = 4; y < H - 4; y += 3) {
    let sum = 0;
    let cnt = 0;
    for (let x = 0; x < W; x += 1) {
      if (!isLand(x, y)) continue;
      sum += x;
      cnt += 1;
    }
    if (cnt > 8) spine.push({ y, cx: sum / cnt, width: cnt });
  }
  if (spine.length === 0) return [];
  const pts = [];
  for (let k = 0; k < count; k += 1) {
    const t = count === 1 ? 0.5 : k / (count - 1);
    const row = spine[Math.min(spine.length - 1, Math.round(t * (spine.length - 1)))];
    const wob = Math.sin(t * Math.PI * 3.1 + seed * 0.01) * row.width * 0.22;
    pts.push([row.cx + wob, row.y]);
  }
  return placePoints(pts, maxV);
}

function placePoints(pts, maxV) {
  const chosen = [];
  const find = (tx, ty, minGap, maxE, margin = 0) => {
    for (let r = 0; r <= 30; r += 2) {
      for (let dy = -r; dy <= r; dy += 2) {
        for (let dx = -r; dx <= r; dx += 2) {
          if (r > 0 && Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const x = Math.round(tx + dx);
          const y = Math.round(ty + dy);
          if (!isLand(x, y)) continue;
          const e = elevAt(x, y, maxV);
          if (e < 0.05 || e > 0.72) continue;
          if (mount[y * W + x] > 0.35) continue;
          if (chosen.some((c) => Math.hypot(c.x - x, c.y - y) < minGap)) continue;
          if (occupied[y * W + x]) continue;
          if (margin > 0) {
            let clear = true;
            for (const [mx, my] of [
              [-margin, 0], [margin, 0], [0, margin], [0, -margin],
              [-margin, -margin], [margin, -margin],
            ]) {
              if (!isLand(x + mx, y + my)) {
                clear = false;
                break;
              }
            }
            if (!clear) continue;
          }
          return { x, y };
        }
      }
    }
    return null;
  };

  for (const [tx, ty] of pts) {
    const best =
      find(tx, ty, 20, 0.5, 5) ??
      find(tx, ty, 16, 0.62, 3) ??
      find(tx, ty, 12, 0.72, 0) ??
      (() => {
        for (let r = 0; r <= 44; r += 1) {
          for (let dy = -r; dy <= r; dy += 1) {
            for (let dx = -r; dx <= r; dx += 1) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
              const x = Math.round(tx + dx);
              const y = Math.round(ty + dy);
              if (isLand(x, y)) return { x, y };
            }
          }
        }
        return null;
      })();
    if (best) chosen.push(best);
  }
  return chosen;
}

function pickSeeds(count, seed, maxV) {
  const cols = 4;
  const rows = 4;
  const seeds = [];
  const bandW = W / cols;
  const bandH = H / rows;

  for (let by = 0; by < rows; by += 1) {
    const order = [];
    for (let bx = 0; bx < cols; bx += 1) order.push(by % 2 === 0 ? bx : cols - 1 - bx);
    for (const bx of order) {
      const scan = (minE, maxE) => {
        let best = null;
        let bestScore = Infinity;
        for (let y = Math.floor(by * bandH) + 2; y < (by + 1) * bandH - 1; y += 1) {
          for (let x = Math.floor(bx * bandW) + 2; x < (bx + 1) * bandW - 1; x += 1) {
            if (!isLand(x, y)) continue;
            const ee = elevAt(x, y, maxV);
            if (ee > maxE || ee < minE) continue;
            const cx = (bx + 0.5) * bandW;
            const cy = (by + 0.5) * bandH;
            let score = Math.hypot(x - cx, y - cy);
            for (const s of seeds) {
              const d = Math.hypot(x - s.x, y - s.y);
              if (d < 13) score += (13 - d) * 6;
            }
            score += hash2(x, y, seed + 83) * 2;
            if (score < bestScore) {
              bestScore = score;
              best = { x, y };
            }
          }
        }
        return best;
      };
      const best = scan(0.07, 0.5) ?? scan(0, 0.62);
      if (best) seeds.push(best);
    }
  }
  return seeds.slice(0, count);
}

// ---------------------------------------------------------------- 建造
function drawFlag(x, y) {
  px(x, y - 1, C.WOOD_D);
  px(x, y - 2, C.WOOD_D);
  px(x, y - 3, C.WOOD_D);
  px(x, y - 4, C.WOOD_D);
  px(x + 1, y - 4, C.FLAG);
  px(x + 2, y - 4, C.FLAG);
  px(x + 1, y - 3, C.FLAG);
  px(x, y, C.ROAD_D);
}

function drawTent(x, y) {
  rect(x - 3, y - 1, 7, 1, C.INK);
  for (let i = 0; i < 3; i += 1) {
    px(x - 2 + i, y - 2 - i, C.INK);
    px(x + 2 - i, y - 2 - i, C.INK);
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      px(x - i + j * 2, y - 1 - i, j === 0 ? C.WALL : C.WALL_D);
    }
  }
  px(x, y - 1, C.WOOD_D);
}

function roofPair(style) {
  if (style === 1) return [C.WOOD, C.WOOD_D];
  if (style === 2) return [C.ROCK, C.ROCK_D];
  return [C.ROOF, C.ROOF_D];
}

function drawHouse(x, y, big = false, style = 0) {
  const w = big ? 9 : 7;
  const h = big ? 5 : 4;
  const [roof, roofD] = roofPair(style);
  // 墙体
  rect(x, y, w, h, C.WALL);
  rect(x, y + h - 1, w, 1, C.WALL_D);
  for (let i = 1; i < h - 1; i += 1) px(x + w - 1, y + i, C.WALL_D);
  // 屋檐 + 屋顶
  rect(x - 1, y - 1, w + 2, 1, C.INK);
  rect(x, y - 2, w, 1, roof);
  rect(x + 1, y - 3, w - 2, 1, roof);
  rect(x + 2, y - 4, w - 4, 1, roofD);
  // 烟囱
  px(x + w - 2, y - 4, C.WOOD_D);
  px(x + w - 2, y - 3, C.WOOD_D);
  // 门
  const doorX = x + (w >> 1) - 1;
  rect(doorX, y + h - 2, 2, 2, C.WOOD_D);
  px(doorX, y + h - 1, C.INK);
  // 窗
  px(x + 1, y + 1, C.INK);
  if (big) px(x + w - 3, y + 1, C.INK);
  // 地脚阴影
  rect(x, y + h, w, 1, C.INK);
}

/** 两层小楼 9×12 */
function drawTownhouse(x, y, style = 0) {
  const [roof, roofD] = roofPair(style);
  rect(x, y, 7, 7, C.WALL);
  rect(x, y + 6, 7, 1, C.WALL_D);
  for (let i = 1; i < 6; i += 1) px(x + 6, y + i, C.WALL_D);
  rect(x - 1, y - 1, 9, 1, C.INK);
  rect(x, y - 2, 7, 1, roof);
  rect(x + 1, y - 3, 5, 1, roof);
  rect(x + 2, y - 4, 3, 1, roofD);
  px(x + 4, y - 4, C.WOOD_D);
  px(x + 1, y + 2, C.INK);
  px(x + 4, y + 2, C.INK);
  px(x + 1, y + 4, C.INK);
  px(x + 4, y + 4, C.INK);
  rect(x + 2, y + 5, 2, 2, C.WOOD_D);
  px(x + 2, y + 5, C.INK);
}

/** 带遮阳篷的小店 8×8 */
function drawShop(x, y, style = 0) {
  const [roof, roofD] = roofPair(style);
  rect(x, y, 6, 4, C.WALL);
  rect(x, y + 3, 6, 1, C.WALL_D);
  rect(x - 1, y - 1, 8, 1, C.INK);
  for (let i = 0; i < 8; i += 1) px(x - 1 + i, y - 2, i % 2 ? roof : roofD);
  px(x + 4, y - 1, C.INK);
  rect(x + 1, y + 2, 2, 2, C.WOOD_D);
  px(x + 4, y + 1, C.INK);
  px(x + 5, y + 2, C.WOOD);
  px(x - 1, y + 3, C.WOOD_D);
}

/** 礼拜堂 9×18 */
function drawChapel(x, y, style = 0) {
  const [roof, roofD] = roofPair(style);
  rect(x, y, 7, 6, C.WALL);
  rect(x, y + 5, 7, 1, C.WALL_D);
  rect(x - 1, y - 1, 9, 1, C.INK);
  rect(x, y - 2, 7, 1, roof);
  rect(x + 1, y - 3, 5, 1, roof);
  rect(x + 2, y - 4, 3, 1, roofD);
  // 塔楼
  rect(x + 2, y - 9, 3, 9, C.WALL);
  rect(x + 2, y - 9, 3, 1, C.INK);
  px(x + 3, y - 7, C.INK);
  rect(x + 1, y - 11, 5, 2, roof);
  px(x + 3, y - 12, roofD);
  // 十字架
  px(x + 3, y - 14, C.WOOD_D);
  px(x + 2, y - 13, C.WOOD_D);
  px(x + 3, y - 13, C.WOOD_D);
  px(x + 4, y - 13, C.WOOD_D);
  // 门
  rect(x + 2, y + 2, 3, 3, C.WOOD_D);
  px(x + 3, y + 4, C.INK);
}

/** 石制瞭望塔 7×16 */
function drawTower(x, y) {
  rect(x, y, 5, 10, C.ROCK);
  for (let j = 0; j < 10; j += 2) {
    for (let i = (j >> 1) % 2; i < 5; i += 2) px(x + i, y + j, C.ROCK_D);
  }
  rect(x - 1, y - 1, 7, 1, C.ROCK_D);
  for (let i = -1; i <= 5; i += 2) px(x + i, y - 2, C.ROCK_L);
  px(x + 2, y + 3, C.INK);
  rect(x + 2, y + 8, 1, 2, C.WOOD_D);
  px(x + 2, y - 5, C.WOOD_D);
  px(x + 3, y - 5, C.FLAG);
  px(x + 4, y - 5, C.FLAG);
  px(x + 3, y - 4, C.FLAG);
}

/** 风车 11×14 */
function drawWindmill(x, y, style = 0) {
  const [roof, roofD] = roofPair(style);
  rect(x, y, 5, 7, C.WALL);
  rect(x, y + 6, 5, 1, C.WALL_D);
  rect(x - 1, y - 1, 7, 1, C.INK);
  rect(x, y - 2, 5, 1, roof);
  rect(x + 1, y - 3, 3, 1, roofD);
  // 叶轮
  rect(x - 4, y - 2, 9, 1, C.WOOD);
  rect(x, y - 6, 1, 9, C.WOOD);
  px(x - 4, y - 2, C.WALL);
  px(x + 4, y - 2, C.WALL);
  px(x, y - 6, C.WALL);
  px(x, y + 2, C.WALL);
  px(x + 2, y - 1, C.INK);
  rect(x + 2, y + 4, 1, 3, C.WOOD_D);
}

/** 谷仓 11×10 */
function drawBarn(x, y) {
  rect(x, y, 9, 5, C.WOOD);
  rect(x, y + 4, 9, 1, C.WOOD_D);
  rect(x - 1, y - 1, 11, 1, C.INK);
  rect(x, y - 2, 9, 1, C.ROOF_D);
  rect(x + 1, y - 3, 7, 1, C.ROOF);
  rect(x + 2, y - 4, 5, 1, C.ROOF_D);
  rect(x + 3, y + 1, 3, 4, C.WOOD_D);
  px(x + 4, y + 1, C.INK);
  px(x + 3, y + 3, C.ROOF_D);
  px(x + 5, y + 3, C.ROOF_D);
  px(x + 4, y - 2, C.INK);
}

/** 集市摊位 7×6 */
function drawStall(x, y) {
  for (let i = 0; i < 7; i += 1) px(x + i, y - 2, i % 2 ? C.ROOF : C.WALL);
  px(x, y + 3, C.WOOD_D);
  px(x + 6, y + 3, C.WOOD_D);
  px(x + 1, y + 2, C.WOOD);
  px(x + 4, y + 2, C.WOOD);
  px(x + 3, y + 3, C.INK);
}

function drawCastle(x, y) {
  // 主体 9×7
  rect(x - 4, y - 7, 9, 7, C.WALL);
  for (let j = 0; j < 7; j += 2) {
    for (let i = (j >> 1) % 2; i < 9; i += 2) px(x - 4 + i, y - 7 + j, C.WALL_D);
  }
  for (let i = 0; i < 9; i += 2) px(x - 4 + i, y - 8, C.WALL);
  rect(x - 5, y - 8, 1, 9, C.INK);
  rect(x + 5, y - 8, 1, 9, C.INK);
  rect(x - 4, y, 9, 1, C.INK);
  // 侧塔
  rect(x - 6, y - 12, 3, 5, C.WALL);
  rect(x + 4, y - 12, 3, 5, C.WALL);
  rect(x - 6, y - 12, 3, 1, C.INK);
  rect(x + 4, y - 12, 3, 1, C.INK);
  px(x - 5, y - 10, C.INK);
  px(x + 5, y - 10, C.INK);
  // 塔顶
  rect(x - 7, y - 14, 4, 2, C.ROOF);
  rect(x + 3, y - 14, 4, 2, C.ROOF);
  rect(x - 6, y - 15, 3, 1, C.ROOF_D);
  rect(x + 4, y - 15, 3, 1, C.ROOF_D);
  // 门和窗
  rect(x - 1, y - 3, 3, 3, C.WOOD_D);
  px(x, y - 1, C.INK);
  px(x - 3, y - 5, C.INK);
  px(x + 3, y - 5, C.INK);
  // 旗
  px(x, y - 17, C.WOOD_D);
  px(x + 1, y - 17, C.FLAG);
  px(x + 2, y - 17, C.FLAG);
  px(x + 1, y - 16, C.FLAG);
}

function drawWell(x, y) {
  rect(x - 1, y - 1, 3, 2, C.ROCK);
  px(x, y - 2, C.ROCK_L);
  px(x, y - 1, C.DEEP);
}

function drawHut(x, y) {
  rect(x, y, 4, 3, C.WALL);
  rect(x, y + 2, 4, 1, C.WALL_D);
  rect(x - 1, y - 1, 6, 1, C.INK);
  rect(x, y - 2, 4, 1, C.ROOF);
  rect(x + 1, y - 3, 2, 1, C.ROOF_D);
  px(x + 1, y + 1, C.WOOD_D);
  px(x, y + 1, C.INK);
}

function drawBuilding(cell, tier) {
  const { x, y } = cell;
  if (tier <= 0) return;
  if (tier === 1) {
    drawFlag(x, y);
    return;
  }
  if (tier === 2) {
    drawTent(x, y);
    return;
  }

  const canHouse = (ax, ay, big) => {
    const w = big ? 9 : 7;
    for (let tx = 1; tx < w - 1; tx += 2) {
      if (!isLand(ax + tx, ay + 4)) return false;
    }
    return isLand(ax + (w >> 1), ay + 1);
  };
  const canHut = (ax, ay) => {
    for (let tx = 0; tx < 4; tx += 2) {
      if (!isLand(ax + tx, ay + 3)) return false;
    }
    return isLand(ax + 1, ay + 1);
  };
  const canCastle = (ax, ay) => {
    for (let tx = -4; tx <= 4; tx += 2) {
      if (!isLand(ax + tx, ay)) return false;
    }
    return isLand(ax, ay - 4);
  };

  const putHouse = (ox, oy, big = false, style = null) => {
    const w = big ? 9 : 7;
    const ax = Math.round(x - w / 2 + ox);
    const ay = Math.round(y - 4 + oy);
    if (!canHouse(ax, ay, big)) return;
    const st = style == null ? hash2(Math.round(x + ox), Math.round(y + oy), 431) % 3 : style;
    drawHouse(ax, ay, big, st);
    buildingRects.push({ x: ax - 1, y: ay - 4, w: w + 2, h: 9 });
  };
  const putHut = (ox, oy) => {
    const ax = Math.round(x - 2 + ox);
    const ay = Math.round(y - 3 + oy);
    if (!canHut(ax, ay)) return;
    drawHut(ax, ay);
    buildingRects.push({ x: ax - 1, y: ay - 3, w: 6, h: 6 });
  };
  const putSprite = (dx, dy, draw, bx, by, w, h, baseRow) => {
    const ax = Math.round(x + dx);
    const ay = Math.round(y + dy);
    for (let tx = 0; tx < w; tx += 2) {
      if (!isLand(ax + bx + tx, ay + baseRow)) return;
    }
    if (!isLand(ax + bx + (w >> 1), ay + baseRow - 2)) return;
    draw(ax, ay);
    buildingRects.push({ x: ax + bx, y: ay + by, w, h });
  };

  if (tier >= 5) {
    if (canCastle(x, y)) {
      drawCastle(x, y);
      buildingRects.push({ x: x - 7, y: y - 17, w: 14, h: 18 });
    }
    for (const [ox, oy] of [
      [-14, 0], [14, 0], [-10, -7], [9, -7], [-10, 7], [9, 7], [-5, 10],
    ]) {
      putHouse(ox, oy);
    }
    for (const [ox, oy] of [[-4, -12], [4, -12], [16, -6]]) {
      putHut(ox, oy);
    }
    putSprite(-11, -7, drawChapel, -1, -14, 9, 20, 5);
    putSprite(9, -10, drawTower, -1, -5, 7, 16, 9);
    putSprite(-7, 4, drawShop, -1, -2, 8, 8, 3);
    putSprite(5, 5, drawStall, 0, -2, 7, 6, 3);
    putSprite(12, 3, drawStall, 0, -2, 7, 6, 3);
    putSprite(-15, -2, drawWindmill, -4, -6, 11, 14, 6);
  } else if (tier === 4) {
    putHouse(0, 0, true);
    for (const [ox, oy] of [[-12, 0], [11, 0], [-7, -7], [6, -7]]) {
      putHouse(ox, oy);
    }
    putHut(-3, 10);
    if (isLand(x - 3, y + 7)) drawWell(x - 3, y + 7);
    putSprite(-6, -8, drawTownhouse, -1, -4, 9, 12, 6);
    putSprite(4, -3, drawShop, -1, -2, 8, 8, 3);
    putSprite(6, 4, drawStall, 0, -2, 7, 6, 3);
  } else {
    putHouse(0, 0);
    putHouse(-10, 0);
    putHouse(10, 0);
    putHut(-4, 9);
    putSprite(-9, -6, drawBarn, -1, -4, 11, 10, 4);
  }
}

// ---------------------------------------------------------------- 道路

function snapWalkable(x, y) {
  if (isLand(x, y)) return [x, y];
  for (let r = 1; r <= 4; r += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        if (isLand(x + dx, y + dy)) return [x + dx, y + dy];
      }
    }
  }
  return null;
}

function drawRoad(a, b, seed) {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(8, Math.round(dist * 1.4));
  const nx = -(b.y - a.y) / dist;
  const ny = (b.x - a.x) / dist;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const wob = Math.sin(t * Math.PI * 2.4) * 2.2 + (fbm(t * 12, 0.5, seed + 97, 2) - 0.5) * 3;
    const x = Math.round(a.x + (b.x - a.x) * t + nx * wob);
    const y = Math.round(a.y + (b.y - a.y) * t + ny * wob);
    const p = snapWalkable(x, y);
    if (!p) continue;
    px(p[0], p[1], hash2(p[0], p[1], seed + 101) > 0.82 ? C.ROAD_D : C.ROAD);
  }
}

function renderSheet(theme) {
  const SW = 150;
  const SH = 30;
  const savedIdx = idx.slice();
  const savedOcc = occupied.slice();
  idx.fill(C.GRASS);
  occupied.fill(0);
  for (let y = 24; y < SH; y += 1) {
    for (let x = 0; x < SW; x += 1) {
      px(x, y, hash2(x, y, 7) > 0.85 ? C.GRASS_D : C.GRASS);
    }
  }
  [14, 42, 70, 98, 126].forEach((x, i) => drawBuilding({ x, y: 24 }, i + 1));

  const pal = PALETTES[theme];
  const rgb = pal.colors.map(hexToRgb);
  const rgba = Buffer.alloc(SW * SH * 4);
  for (let y = 0; y < SH; y += 1) {
    for (let x = 0; x < SW; x += 1) {
      const [r, g, b] = rgb[idx[y * W + x]];
      const o = (y * SW + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  idx.set(savedIdx);
  occupied.set(savedOcc);

  fs.writeFileSync(path.join(OUT, `buildings-${theme}.png`), encodePNG(SW, SH, rgba));
  const big = nearestScale(SW, SH, rgba, 6);
  fs.writeFileSync(
    path.join(OUT, `buildings-${theme}@6x.png`),
    encodePNG(big.width, big.height, big.rgba),
  );
}

// ---------------------------------------------------------------- UI 框体

const FRAMES = {
  snes: { ink: '#241f1a', light: '#efe3c6', dark: '#8a7750', fill: '#c9b184', accent: '#b4553f' },
  paper: { ink: '#2f2a26', light: '#f6edd8', dark: '#9c8a66', fill: '#dccfae', accent: '#a85a45' },
  neon: { ink: '#05070f', light: '#3a4666', dark: '#141a30', fill: '#1b2340', accent: '#ddff49' },
};

function generateUI(theme) {
  const st = FRAMES[theme];

  // 九宫格窗（slice 8）
  const S = 24;
  const win = Buffer.alloc(S * S * 4);
  const putWin = (x, y, hex) => {
    const [r, g, b] = hexToRgb(hex);
    const o = (y * S + x) * 4;
    win[o] = r;
    win[o + 1] = g;
    win[o + 2] = b;
    win[o + 3] = 255;
  };
  for (let y = 0; y < S; y += 1) for (let x = 0; x < S; x += 1) putWin(x, y, st.fill);
  for (let i = 0; i < S; i += 1) {
    putWin(i, 0, st.ink);
    putWin(i, S - 1, st.ink);
    putWin(0, i, st.ink);
    putWin(S - 1, i, st.ink);
  }
  for (let i = 1; i < S - 1; i += 1) {
    putWin(i, 1, st.light);
    putWin(1, i, st.light);
    putWin(i, S - 2, st.dark);
    putWin(S - 2, i, st.dark);
  }
  for (let i = 2; i < S - 2; i += 1) {
    putWin(i, 3, st.dark);
    putWin(3, i, st.dark);
  }
  for (const [cx, cy] of [[4, 4], [S - 5, 4], [4, S - 5], [S - 5, S - 5]]) putWin(cx, cy, st.accent);
  fs.writeFileSync(path.join(OUT, `window-${theme}.png`), encodePNG(S, S, win));

  // 按钮（也是九宫格）
  const B = 16;
  const btn = Buffer.alloc(B * B * 4);
  const putBtn = (x, y, hex) => {
    const [r, g, b] = hexToRgb(hex);
    const o = (y * B + x) * 4;
    btn[o] = r;
    btn[o + 1] = g;
    btn[o + 2] = b;
    btn[o + 3] = 255;
  };
  for (let y = 0; y < B; y += 1) for (let x = 0; x < B; x += 1) putBtn(x, y, st.accent);
  for (let i = 0; i < B; i += 1) {
    putBtn(i, 0, st.ink);
    putBtn(i, B - 1, st.ink);
    putBtn(0, i, st.ink);
    putBtn(B - 1, i, st.ink);
  }
  for (let i = 1; i < B - 1; i += 1) {
    putBtn(i, 1, st.light);
    putBtn(1, i, st.light);
    putBtn(i, B - 2, st.dark);
    putBtn(B - 2, i, st.dark);
  }
  fs.writeFileSync(path.join(OUT, `button-${theme}.png`), encodePNG(B, B, btn));
}

// ---------------------------------------------------------------- 迷雾

function fogRegions(seeds, tiers, seed) {
  if (seeds.length === 0) return;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (!isLand(x, y)) continue;
      let fogBest = 0;
      let fogD = Infinity;
      let ownBest = 0;
      let ownD = Infinity;
      for (let s = 0; s < seeds.length; s += 1) {
        const dist = (x - seeds[s].x) ** 2 + (y - seeds[s].y) ** 2;
        const n1 = valueNoise(x * 0.05 + s * 37.3, y * 0.05 + s * 17.7, seed + 131) - 0.5;
        const n2 = valueNoise(x * 0.14 + s * 11.1, y * 0.14 + s * 5.3, seed + 173) - 0.5;

        // 迷雾用大一点的噪声，边界更碎
        const dFog = dist + n1 * 1900 + n2 * 520;
        if (dFog < fogD) {
          fogD = dFog;
          fogBest = s;
        }
        // 领地用小一点的噪声，保证每块地紧凑、能包住自己的地名
        const dOwn = dist + n1 * 700 + n2 * 220;
        if (dOwn < ownD) {
          ownD = dOwn;
          ownBest = s;
        }
      }
      owner[y * W + x] = ownBest + 1;
      if (tiers[fogBest] <= 0) fogged[y * W + x] = 1;
    }
  }
  for (let y = 1; y < H - 1; y += 1) {
    for (let x = 1; x < W - 1; x += 1) {
      const i = y * W + x;
      if (fogged[i] !== 1) continue;
      if (fogged[i - 1] === 0 || fogged[i + 1] === 0 || fogged[i - W] === 0 || fogged[i + W] === 0) {
        fogged[i] = 2;
      }
    }
  }
}

/**
 * 把岛屿贴图上但不在地形陆地里的像素（城堡屋顶、树冠、礁石等落在海岸线上的外沿）
 * 归给相邻的章节领地，避免出现「看得见却不属于任何章节」的碎块。
 */
function growOwner() {
  for (let pass = 0; pass < 12; pass += 1) {
    let changed = false;
    for (let y = 1; y < H - 1; y += 1) {
      for (let x = 1; x < W - 1; x += 1) {
        const i = y * W + x;
        if (owner[i] || idx[i] <= C.FOAM) continue;
        const near = owner[i - 1] || owner[i + 1] || owner[i - W] || owner[i + W];
        if (near) {
          owner[i] = near;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
}

// ---------------------------------------------------------------- 地名

function layoutLabels(seeds, tiers, chapters, all = false, reserve = null) {
  const placed = [{ x: 0, y: 0, w: 44, h: 16 }];
  if (reserve) placed.push({ x: reserve.x, y: reserve.y, w: reserve.w, h: reserve.h });
  const labels = [];
  const order = seeds
    .map((s, i) => ({ s, i, t: tiers[i] ?? 0 }))
    .filter((o) => chapters[o.i] && (all || o.t >= 3))
    .sort((a, b) => b.t - a.t || a.i - b.i);

  // 每个区域的范围和重心，只扫一遍
  const stats = new Map();
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const r = owner[y * W + x];
      if (!r) continue;
      let st = stats.get(r);
      if (!st) {
        st = { minX: x, maxX: x, minY: y, maxY: y, sx: 0, sy: 0, n: 0 };
        stats.set(r, st);
      }
      if (x < st.minX) st.minX = x;
      if (x > st.maxX) st.maxX = x;
      if (y < st.minY) st.minY = y;
      if (y > st.maxY) st.maxY = y;
      st.sx += x;
      st.sy += y;
      st.n += 1;
    }
  }

  const rect = (x, y, w, h) => ({ x, y, w, h });
  const overlapArea = (a, b) => {
    const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return ow > 0 && oh > 0 ? ow * oh : 0;
  };
  const coverage = (x, y, w, h, region) => {
    let inside = 0;
    let total = 0;
    const rows = [y + 1, y + Math.floor(h / 2), y + h - 2];
    for (let xx = x + 2; xx < x + w - 2; xx += 3) {
      for (const yy of rows) {
        total += 1;
        if (owner[yy * W + xx] === region) inside += 1;
      }
    }
    return total ? inside / total : 0;
  };

  for (const { s, i, t } of order) {
    const text = chapters[i].name;
    // 地名按 2x 显示，1x 网格里每个字占 6px
    const w = text.length * 6 + 1;
    const h = 7;
    const region = i + 1;
    const cands = [];

    const push = (x, y) => {
      cands.push({
        x: Math.round(Math.max(2, Math.min(W - w - 2, x))),
        y: Math.round(Math.max(2, Math.min(H - h - 2, y))),
      });
    };

    // 建筑周围的传统位置，作为候选补充
    for (const [dx, dy] of [
      [10, -9],
      [-10 - w, -9],
      [17, -9],
      [-17 - w, -9],
      [26, -9],
      [-26 - w, -9],
      [36, -9],
      [-36 - w, -9],
      [-w / 2, -15],
      [-w / 2, 5],
      [10, -16],
      [-10 - w, -16],
    ]) {
      push(s.x + dx, s.y + dy);
    }

    const st = stats.get(region);
    if (st && st.n > 0) {
      // 在区域内部铺候选：标签中心落在这一章的领地里
      for (let y = st.minY; y <= st.maxY; y += 2) {
        for (let x = st.minX; x <= st.maxX; x += 2) {
          if (owner[y * W + x] !== region) continue;
          push(x - w / 2, y - h / 2);
        }
      }
      push(st.sx / st.n - w / 2, st.sy / st.n - h / 2);
    }

    const seen = new Set();
    const scored = [];
    for (const c of cands) {
      const key = `${c.x},${c.y}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const box = rect(c.x, c.y, w, h);
      const cov = st ? coverage(c.x, c.y, w, h, region) : 0;
      let overlap = 0;
      for (const p of placed) overlap += overlapArea(box, p);
      let seedHit = 0;
      for (const o of seeds) seedHit += overlapArea(box, rect(o.x - 7, o.y - 18, 14, 20));
      let built = 0;
      for (const b of buildingRects) built += overlapArea(box, b);
      const dist = Math.hypot(c.x + w / 2 - s.x, c.y + h / 2 - s.y);

      // 先保证字号框尽量落进自己的领地，其次避开建筑和已放地名
      scored.push({ ...c, score: cov * 1200 - overlap * 6 - seedHit * 5 - built * 4 - dist });
    }
    scored.sort((a, b) => b.score - a.score);

    const pick = scored[0] ?? {
      x: Math.round(Math.max(2, Math.min(W - w - 2, s.x - w / 2))),
      y: Math.round(Math.max(2, Math.min(H - h - 2, s.y - 15))),
    };

    const box = rect(pick.x, pick.y, w, h);
    placed.push(box);
    labels.push({ ...box, text, tx: s.x, ty: s.y, tier: t, region });
  }
  return labels;
}

// ---------------------------------------------------------------- 世界图
function runIsland(deck, seed0, islandH, allLabels = false) {
  const build = (sd) => {
    W = 160;
    H = islandH;
    idx.fill(0);
    fogged.fill(0);
    occupied.fill(0);
    height.fill(0);
    mount.fill(0);
    owner.fill(0);
    const maxV = buildTerrain(sd);
    computeWater();
    buildMountains(sd);
    paintTerrain(sd, maxV);
    return maxV;
  };

  let seed = seed0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    seed = seed0 + attempt * 977;
    build(seed);
    let landCount = 0;
    for (let i = 0; i < W * H; i += 1) if (height[i] > 0) landCount += 1;
    const ratio = landCount / (W * H);
    if (ratio >= 0.26 && ratio <= 0.56) break;
  }

  const maxV = build(seed);
  carveRivers(seed, OPTIONS.riverCount == null ? 2 : OPTIONS.riverCount, maxV);
  scatter(seed, maxV);

  const seeds = placeAuto(deck.chapters.length, seed, maxV);
  const tiers = seeds.map((_, i) => deck.chapters[i]?.tier ?? 0);
  for (let i = 0; i < seeds.length - 1; i += 1) {
    if (tiers[i] >= 2 && tiers[i + 1] >= 2) drawRoad(seeds[i], seeds[i + 1], seed);
  }
  buildingRects.length = 0;
  seeds.forEach((s, i) => drawBuilding(s, tiers[i]));
  fogRegions(seeds, tiers, seed);
  growOwner();

  seeds.forEach((s, i) => {
    if ((tiers[i] ?? 0) >= 3) lamps.push({ x: s.x, y: s.y - 4, tier: tiers[i] });
  });

  const deckW = deck.name.length * 6 + 1;
  const reserve = { x: Math.round(W / 2 - deckW / 2), y: Math.round(H / 2 - 4), w: deckW, h: 7 };
  return layoutLabels(seeds, tiers, deck.chapters, allLabels, reserve);
}

// ---------------------------------------------------------------- 世界图排布

// 世界图里一座岛的占位盒是 160 × h；泊松盘按半径 (h/2) 做间距。
// fill = 岛屿占位盒总面积 / 画布面积，用来从面积反推画布高度。
const PACKING = {
  loose: { k: 0.96, fill: 0.55, salt: 11 },
  normal: { k: 0.84, fill: 0.68, salt: 29 },
  tight: { k: 0.72, fill: 0.95, salt: 47 },
};

const ISLAND_W = 160;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bridson 泊松盘：返回互相至少隔开 minDist 的点 */
function bridsonPoints(w, h, minDist, seed) {
  const rand = mulberry32(seed);
  const cell = minDist / Math.SQRT2;
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const grid = new Int32Array(gw * gh).fill(-1);
  const pts = [];
  const active = [];

  const add = (x, y) => {
    const id = pts.length;
    pts.push({ x, y });
    grid[Math.floor(y / cell) * gw + Math.floor(x / cell)] = id;
    active.push(id);
  };
  add(rand() * w, rand() * h);

  while (active.length) {
    const ai = Math.floor(rand() * active.length);
    const p = pts[active[ai]];
    let found = false;
    for (let k = 0; k < 30 && !found; k += 1) {
      const ang = rand() * Math.PI * 2;
      const rad = minDist * (1 + rand());
      const x = p.x + Math.cos(ang) * rad;
      const y = p.y + Math.sin(ang) * rad;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const gx = Math.floor(x / cell);
      const gy = Math.floor(y / cell);
      let ok = true;
      for (let yy = Math.max(0, gy - 2); yy <= Math.min(gh - 1, gy + 2) && ok; yy += 1) {
        for (let xx = Math.max(0, gx - 2); xx <= Math.min(gw - 1, gx + 2); xx += 1) {
          const id = grid[yy * gw + xx];
          if (id < 0) continue;
          const q = pts[id];
          if ((q.x - x) ** 2 + (q.y - y) ** 2 < minDist * minDist) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        add(x, y);
        found = true;
      }
    }
    if (!found) active.splice(ai, 1);
  }
  return pts;
}

/**
 * 世界图撒岛：Bridson 生成一片泊松盘点云，再从点云里挑 n 个「离已选最远」的点。
 * 点云保证最小间距，最远点挑选保证四角和边缘都用上，不会缩在一条斜线上。
 */
function poissonIslands(sizes, WW, pad, pack, layoutSeed) {
  if (sizes.length === 0) return { slots: [], WH: 260 };
  const preset = PACKING[pack] ?? PACKING.normal;
  const halfW = ISLAND_W / 2;
  const radii = sizes.map((h) => Math.max(halfW, h / 2 + 1));
  const maxR = Math.max(...radii);
  const usableW = WW - pad * 2;
  const footprint = sizes.reduce((sum, h) => sum + ISLAND_W * h, 0);

  let WH = Math.max(260, Math.round(footprint / (usableW * preset.fill)) + pad * 2);
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[b] - sizes[a]);
  const candDist = Math.max(24, (preset.k * Math.min(...radii)) / 2);
  let slots = null;

  for (let level = 0; level < 6 && !slots; level += 1) {
    for (let rep = 0; rep < 3 && !slots; rep += 1) {
      const domainW = WW - pad * 2 - ISLAND_W;
      const domainH = Math.max(10, WH - pad * 2 - maxR * 2);
      const cloud = bridsonPoints(
        domainW,
        domainH,
        candDist,
        (layoutSeed * 7919 + level * 104729 + rep * 15485863 + preset.salt) >>> 0,
      );
      const points = cloud.map((p) => ({ x: pad + halfW + p.x, y: pad + maxR + p.y }));
      const used = new Set();
      const chosen = [];
      let nodes = 0;
      const rand = mulberry32(
        (layoutSeed * 131 + level * 977 + rep * 7919 + preset.salt) >>> 0,
      );

      // 回溯选点：候选按「离已选点最远 + 尽量错开行高」排序，
      // 然后在候选里随机挑，避免每次都把岛摆成整齐的 2×3 方阵。
      const place = (depth) => {
        if (depth === order.length) return true;
        if ((nodes += 1) > 24000) return false;

        const i = order[depth];
        const hy = sizes[i] / 2;
        const scored = [];

        for (let c = 0; c < points.length; c += 1) {
          if (used.has(c)) continue;
          const p = points[c];
          if (p.y - hy < pad || p.y + hy > WH - pad) continue;

          let gap = Infinity;
          let rowGap = Infinity;
          let valid = true;
          for (const q of chosen) {
            const need = preset.k * (radii[i] + radii[q.i]);
            const d = Math.hypot(p.x - q.x, p.y - q.y);
            if (d < need) {
              valid = false;
              break;
            }
            gap = Math.min(gap, d - need);
            rowGap = Math.min(rowGap, Math.abs(p.y - q.y));
          }
          if (!valid) continue;

          const base =
            depth === 0 ? Math.hypot(p.x - WW / 2, p.y - WH / 2) : gap;
          const stagger = Number.isFinite(rowGap) ? Math.min(rowGap, 90) : 90;
          scored.push({ c, score: base + stagger * 2.2 });
        }

        scored.sort((a, b) => b.score - a.score);
        const top = scored.slice(0, 60);
        for (let k = top.length - 1; k > 0; k -= 1) {
          const j = Math.floor(rand() * (k + 1));
          [top[k], top[j]] = [top[j], top[k]];
        }
        for (const s of top) {
          used.add(s.c);
          chosen.push({ i, x: points[s.c].x, y: points[s.c].y });
          if (place(depth + 1)) return true;
          chosen.pop();
          used.delete(s.c);
        }
        return false;
      };

      if (place(0)) {
        slots = new Array(sizes.length);
        for (const p of chosen) {
          const h = sizes[p.i];
          slots[p.i] = {
            x: Math.round(p.x - halfW),
            y: Math.round(p.y - h / 2),
            h,
            cx: p.x,
            cy: p.y,
          };
        }
      }
    }
    if (!slots) WH = Math.round(WH * 1.06) + 10;
  }

  if (!slots) {
    // 兜底：两列网格
    const maxH = Math.max(...sizes);
    WH = Math.ceil(sizes.length / 2) * (maxH + 12) + pad * 2;
    slots = sizes.map((h, i) => ({
      x: i % 2 ? 182 : 14,
      y: pad + Math.floor(i / 2) * (maxH + 12),
      h,
      cx: (i % 2 ? 182 : 14) + halfW,
      cy: pad + Math.floor(i / 2) * (maxH + 12) + h / 2,
    }));
  }

  // 收紧画布：水平居中，垂直裁到包裹盒，去掉多余空海
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of slots) {
    minX = Math.min(minX, s.x);
    maxX = Math.max(maxX, s.x + ISLAND_W);
    minY = Math.min(minY, s.y);
    maxY = Math.max(maxY, s.y + s.h);
  }
  const dx = Math.round((WW - (maxX - minX)) / 2) - minX;
  const dy = pad - minY;
  for (const s of slots) {
    s.x = Math.round(s.x + dx);
    s.y = Math.round(s.y + dy);
    s.cx = s.x + halfW;
    s.cy = s.y + s.h / 2;
  }
  WH = Math.round(maxY - minY + pad * 2);

  return { slots, WH };
}

function buildWorld(world, options = {}) {
  const WW = 356;
  const pad = 14;
  const sizes = world.decks.map((d) =>
    Math.max(140, Math.min(250, 110 + d.chapters.length * 9)),
  );

  const { slots, WH } = poissonIslands(
    sizes,
    WW,
    pad,
    options.pack,
    options.layoutSeed ?? 0,
  );

  const widx = new Uint8Array(WW * WH).fill(C.DEEP);
  const wfog = new Uint8Array(WW * WH);
  const wowner = new Uint16Array(WW * WH);
  const labels = [];
  const deckLabels = [];
  let regionBase = 0;
  lamps.length = 0;

  world.decks.forEach((deck, k) => {
    const { x: ox, y: oy, h } = slots[k];
    const lampMark = lamps.length;
    const chapterLabels = runIsland(deck, deck.seed ?? 1, h, options.allLabels);
    let localMax = 0;
    for (let i = 0; i < W * H; i += 1) if (owner[i] > localMax) localMax = owner[i];
    for (let li = lampMark; li < lamps.length; li += 1) {
      lamps[li].x += ox;
      lamps[li].y += oy;
    }

    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const si = y * W + x;
        if (idx[si] < C.SHALLOW) continue;
        const di = (oy + y) * WW + ox + x;
        if (di < 0 || di >= widx.length) continue;
        widx[di] = idx[si];
        wfog[di] = fogged[si];
        const o = owner[si];
        if (o) wowner[di] = o + regionBase;
      }
    }

    for (const l of chapterLabels) {
      labels.push({
        ...l,
        x: l.x + ox,
        y: l.y + oy,
        tx: l.tx + ox,
        ty: l.ty + oy,
        region: l.region + regionBase,
      });
    }

    const regions = [];
    for (let r = 1; r <= localMax; r += 1) regions.push(regionBase + r);
    deckLabels.push({
      text: deck.name,
      cx: ox + ISLAND_W / 2,
      cy: oy + h / 2,
      w: deck.name.length * 6 + 1,
      regions,
    });
    regionBase += localMax;
  });

  paintSea(widx, WW, WH);

  // 技能系名字直接压在岛上，不做避让
  for (const d of deckLabels) {
    const w = d.w;
    const x = Math.max(2, Math.min(WW - w - 2, Math.round(d.cx - w / 2)));
    const y = Math.max(2, Math.min(WH - 10, Math.round(d.cy - 4)));
    labels.push({
      text: d.text,
      x,
      y,
      w,
      h: 7,
      tx: d.cx,
      ty: d.cy,
      tier: 9,
      kind: 'deck',
      regions: d.regions,
    });
  }

  return { WW, WH, widx, wfog, wowner, labels };
}

/** 海面：波纹、暗涌、零散礁石 */
function paintSea(widx, WW, WH) {
  for (let y = 1; y < WH - 1; y += 1) {
    for (let x = 1; x < WW - 1; x += 1) {
      const i = y * WW + x;
      if (widx[i] !== C.DEEP) continue;
      const r = hash2(x, y, 777);
      // 长条波纹：3 格一组的浅色
      if (r > 0.9955) {
        const len = 2 + Math.floor(hash2(x, y, 991) * 3);
        for (let k = 0; k < len && x + k < WW - 1; k += 1) {
          widx[i + k] = C.WATER;
        }
      } else if (r < 0.0006) {
        widx[i] = C.SHALLOW;
        widx[i + 1] = C.SHALLOW;
      }
    }
  }
  // 礁石
  for (let y = 3; y < WH - 3; y += 1) {
    for (let x = 3; x < WW - 3; x += 1) {
      const i = y * WW + x;
      if (widx[i] !== C.DEEP && widx[i] !== C.WATER) continue;
      if (hash2(x, y, 1234) < 0.9988) continue;
      widx[i] = C.ROCK_D;
      if (widx[i + 1] === C.DEEP) widx[i + 1] = C.ROCK;
      if (widx[i - WW] === C.DEEP) widx[i - WW] = C.FOAM;
    }
  }
}

function renderWorld(theme, world) {
  const pal = PALETTES[theme];
  const rgb = pal.colors.map(hexToRgb);
  const [fr, fg, fb] = hexToRgb(pal.fog);
  const { WW, WH, widx, wfog } = world;
  const rgba = Buffer.alloc(WW * WH * 4);
  for (let y = 0; y < WH; y += 1) {
    for (let x = 0; x < WW; x += 1) {
      const i = y * WW + x;
      let [r, g, b] = rgb[widx[i]];
      if (wfog[i]) {
        const edge = wfog[i] === 2;
        let t = edge ? 0.3 : 0.46;
        if ((x + y) % 7 === 0) t += 0.18;
        t += BAYER[(y & 3) * 4 + (x & 3)] > 7 ? 0 : 0.1;
        t = Math.min(0.92, t);
        r = Math.round(r * (1 - t) + fr * t);
        g = Math.round(g * (1 - t) + fg * t);
        b = Math.round(b * (1 - t) + fb * t);
      }
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

// ---------------------------------------------------------------- 昼夜

const TIMES = {
  dawn: { mul: [0.9, 0.86, 0.98], add: [26, 16, 34], sky: [96, 78, 110], skyK: 0.3, lamp: 0.25 },
  day: { mul: [1, 1, 1], add: [0, 0, 0], sky: [255, 255, 255], skyK: 0, lamp: 0 },
  dusk: { mul: [1.04, 0.84, 0.68], add: [28, 10, 0], sky: [150, 66, 26], skyK: 0.32, lamp: 0.35 },
  night: { mul: [0.52, 0.6, 0.92], add: [6, 10, 30], sky: [18, 28, 68], skyK: 0.3, lamp: 1.1 },
};

function applyTime(rgba, w, h, timeName) {
  const t = TIMES[timeName] ?? TIMES.day;
  const [mr, mg, mb] = t.mul;
  const [ar, ag, ab] = t.add;
  const [sr, sg, sb] = t.sky;
  for (let y = 0; y < h; y += 1) {
    const skyK = t.skyK * (1 - y / h);
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      let r = rgba[o] * mr + ar;
      let g = rgba[o + 1] * mg + ag;
      let b = rgba[o + 2] * mb + ab;
      if (skyK > 0) {
        r = r * (1 - skyK) + sr * skyK;
        g = g * (1 - skyK) + sg * skyK;
        b = b * (1 - skyK) + sb * skyK;
      }
      rgba[o] = Math.min(255, Math.round(r));
      rgba[o + 1] = Math.min(255, Math.round(g));
      rgba[o + 2] = Math.min(255, Math.round(b));
    }
  }

  // 夜里点灯
  if (t.lamp > 0) {
    for (const lamp of lamps) {
      const cx = lamp.x;
      const cy = lamp.y;
      const radius = lamp.tier >= 5 ? 7 : 4.5;
      for (let dy = -Math.ceil(radius); dy <= Math.ceil(radius); dy += 1) {
        for (let dx = -Math.ceil(radius); dx <= Math.ceil(radius); dx += 1) {
          const px2 = cx + dx;
          const py2 = cy + dy;
          if (px2 < 0 || py2 < 0 || px2 >= w || py2 >= h) continue;
          const d = Math.hypot(dx, dy);
          if (d > radius) continue;
          const k = (1 - d / radius) ** 2 * t.lamp * 0.85;
          const o = (py2 * w + px2) * 4;
          rgba[o] = Math.min(255, Math.round(rgba[o] + 255 * k));
          rgba[o + 1] = Math.min(255, Math.round(rgba[o + 1] + 196 * k));
          rgba[o + 2] = Math.min(255, Math.round(rgba[o + 2] + 110 * k));
        }
      }
    }
  }
  return rgba;
}

// ---------------------------------------------------------------- 输出

function render(theme) {
  const pal = PALETTES[theme];
  const rgb = pal.colors.map(hexToRgb);
  const [fr, fg, fb] = hexToRgb(pal.fog);
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      let [r, g, b] = rgb[idx[i]];
      if (fogged[i]) {
        const edge = fogged[i] === 2;
        let t = edge ? 0.3 : 0.46;
        if ((x + y) % 7 === 0) t += 0.18;
        t += BAYER[(y & 3) * 4 + (x & 3)] > 7 ? 0 : 0.1;
        t = Math.min(0.92, t);
        r = Math.round(r * (1 - t) + fr * t);
        g = Math.round(g * (1 - t) + fg * t);
        b = Math.round(b * (1 - t) + fb * t);
      }
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

// ---------------------------------------------------------------- 数据

const DATA = {
  name: '操作系统',
  seed: 20261201,
  chapters: [
    { name: '进程与线程', tier: 5 },
    { name: '调度算法', tier: 5 },
    { name: '同步与锁', tier: 4 },
    { name: '死锁', tier: 4 },
    { name: '内存管理', tier: 3 },
    { name: '虚拟内存', tier: 3 },
    { name: '分段与分页', tier: 2 },
    { name: '页面置换', tier: 2 },
    { name: '文件系统', tier: 1 },
    { name: '目录与索引', tier: 1 },
    { name: 'IO 管理', tier: 0 },
    { name: '设备驱动', tier: 0 },
    { name: '网络协议', tier: 0 },
    { name: '安全与权限', tier: 0 },
    { name: '分布式', tier: 0 },
    { name: '归档与恢复', tier: 0 },
  ],
};

function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const worldArg = process.argv.find((a) => a.startsWith('--world='));
  if (worldArg) {
    const world = JSON.parse(fs.readFileSync(path.resolve(worldArg.slice('--world='.length)), 'utf8'));
    const built = buildWorld(world);
    const file = path.join(OUT, 'labels.js');
    let all = {};
    if (fs.existsSync(file)) {
      const m = fs.readFileSync(file, 'utf8').match(/window\.MAPS = ([\s\S]*);\s*$/);
      if (m) {
        try {
          all = JSON.parse(m[1]);
        } catch {
          all = {};
        }
      }
    }
    all.world = { w: built.WW, h: built.WH, deck: 'world', labels: built.labels };

    for (const theme of Object.keys(PALETTES)) {
      const rgba = renderWorld(theme, built);
      const times = ['dawn', 'day', 'dusk', 'night'];
      for (const tm of times) {
        const copy = Buffer.from(rgba);
        applyTime(copy, built.WW, built.WH, tm);
        fs.writeFileSync(
          path.join(OUT, `world-${theme}-${tm}.png`),
          encodePNG(built.WW, built.WH, copy),
        );
        if (tm === 'day') {
          fs.writeFileSync(path.join(OUT, `world-${theme}.png`), encodePNG(built.WW, built.WH, copy));
          const big = nearestScale(built.WW, built.WH, copy, 2);
          fs.writeFileSync(
            path.join(OUT, `world-${theme}@2x.png`),
            encodePNG(big.width, big.height, big.rgba),
          );
        }
      }
    }
    fs.writeFileSync(file, `window.MAPS = ${JSON.stringify(all)};\n`);
    console.log(`world ${built.WW}x${built.WH}  decks ${world.decks.length}`);
    return;
  }

  const arg = process.argv.find((a) => a.startsWith('--data='));
  if (arg) {
    const file = arg.slice('--data='.length);
    const parsed = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    Object.assign(DATA, parsed);
  }

  const routeArg = process.argv.find((a) => a.startsWith('--route='));
  const route = routeArg ? routeArg.slice('--route='.length) : null;
  if (route && route !== 'auto' && route !== 'grid' && !ROUTES[route]) {
    throw new Error(`unknown route: ${route} (auto, grid, ${Object.keys(ROUTES).join(', ')})`);
  }

  const seedArg = process.argv.find((a) => a.startsWith('--seed='));
  const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : (DATA.seed ?? 1);

  // 章节越多，大陆越长，避免建筑挤成一团
  const n = DATA.chapters.length;
  H = Math.max(320, Math.min(400, 240 + n * 9));
  W = 176;
  const maxV = buildTerrain(seed);
  computeWater();
  buildMountains(seed);
  paintTerrain(seed, maxV);
  carveRivers(seed, 3, maxV);
  scatter(seed, maxV);

  const seeds =
    !route || route === 'auto'
      ? placeAuto(DATA.chapters.length, seed, maxV)
      : route === 'grid'
        ? pickSeeds(DATA.chapters.length, seed, maxV)
        : placeByRoute(route, DATA.chapters.length, maxV);
  const tiers = seeds.map((_, i) => DATA.chapters[i]?.tier ?? 0);

  for (let i = 0; i < seeds.length - 1; i += 1) {
    if (tiers[i] >= 2 && tiers[i + 1] >= 2) drawRoad(seeds[i], seeds[i + 1], seed);
  }
  buildingRects.length = 0;
  seeds.forEach((s, i) => drawBuilding(s, tiers[i]));

  fogRegions(seeds, tiers, seed);
  growOwner();

  for (const theme of Object.keys(PALETTES)) {
    const rgba = render(theme);
    const suffix = route ? `-${route}` : '';
    fs.writeFileSync(path.join(OUT, `continent${suffix}-${theme}.png`), encodePNG(W, H, rgba));
    const big = nearestScale(W, H, rgba, 3);
    fs.writeFileSync(
      path.join(OUT, `continent${suffix}-${theme}@3x.png`),
      encodePNG(big.width, big.height, big.rgba),
    );
    renderSheet(theme);
    generateUI(theme);
  }

  const land = height.reduce((n2, v) => n2 + (v > 0 ? 1 : 0), 0);

  // 地名：直接标在建筑旁边，坐标交给前端叠字
  const labels = layoutLabels(seeds, tiers, DATA.chapters);
  const key = route ?? 'auto';
  const file = path.join(OUT, 'labels.js');
  let all = {};
  if (fs.existsSync(file)) {
    const m = fs.readFileSync(file, 'utf8').match(/window\.MAPS = ([\s\S]*);\s*$/);
    if (m) {
      try {
        all = JSON.parse(m[1]);
      } catch {
        all = {};
      }
    }
  }
  all[key] = { w: W, h: H, deck: DATA.name, labels };
  fs.writeFileSync(file, `window.MAPS = ${JSON.stringify(all)};\n`);

  console.log(`land ${((land / (W * H)) * 100).toFixed(1)}%  seeds ${seeds.length}  size ${W}x${H}`);
  console.log(`out -> ${OUT}`);
}

// ---------------------------------------------------------------- 供 studio 页面调用
// 生成过程用模块级缓存数组，同一个进程里串行调用没问题（studio 的请求是同步的）。

function resetBoard() {
  idx.fill(0);
  fogged.fill(0);
  occupied.fill(0);
  height.fill(0);
  mount.fill(0);
  lake.fill(0);
  owner.fill(0);
  lamps.length = 0;
}

export function generateContinent({
  seed = 1,
  theme = 'snes',
  chapters = 16,
  route = null,
  options = {},
  allLabels = false,
  mastery = null,
} = {}) {
  useOptions(options);
  resetBoard();

  const raw = DATA.chapters.slice(0, Math.max(1, Math.min(DATA.chapters.length, chapters)));
  const list = mastery == null ? raw : raw.map((c) => ({ ...c, tier: mastery }));
  const n = list.length;
  H = Math.max(320, Math.min(400, 240 + n * 9));
  W = 176;

  const maxV = buildTerrain(seed ?? 1);
  computeWater();
  buildMountains(seed ?? 1);
  paintTerrain(seed ?? 1, maxV);
  carveRivers(seed ?? 1, OPTIONS.riverCount ?? 3, maxV);
  scatter(seed ?? 1, maxV);

  const seeds =
    !route || route === 'auto'
      ? placeAuto(n, seed ?? 1, maxV)
      : route === 'grid'
        ? pickSeeds(n, seed ?? 1, maxV)
        : placeByRoute(route, n, maxV);
  const tiers = seeds.map((_, i) => list[i]?.tier ?? 0);

  for (let i = 0; i < seeds.length - 1; i += 1) {
    if (tiers[i] >= 2 && tiers[i + 1] >= 2) drawRoad(seeds[i], seeds[i + 1], seed ?? 1);
  }
  buildingRects.length = 0;
  seeds.forEach((s, i) => drawBuilding(s, tiers[i]));
  fogRegions(seeds, tiers, seed ?? 1);
  growOwner();
  seeds.forEach((s, i) => {
    if ((tiers[i] ?? 0) >= 3) lamps.push({ x: s.x, y: s.y - 4, tier: tiers[i] });
  });

  const labels = layoutLabels(seeds, tiers, list, allLabels);
  const rgba = render(PALETTES[theme] ? theme : 'snes');
  return {
    w: W,
    h: H,
    rgba: Buffer.from(rgba),
    labels,
    lamps: lamps.map((l) => ({ ...l })),
    owner: Uint16Array.from(owner.subarray(0, W * H)),
    seed: seed ?? 1,
  };
}

export function generateWorld({
  seed = 0,
  theme = 'snes',
  decks = [],
  options = {},
  pack = 'normal',
  allLabels = false,
} = {}) {
  useOptions(options);
  resetBoard();

  // 用世界种子扰动每座岛的种子，换一张就是整片海都重排
  const shifted = decks.map((d, i) => ({
    ...d,
    seed: ((d.seed ?? 1) + seed * 1319 + i * 17) % 100000000,
  }));
  const built = buildWorld({ decks: shifted }, { pack, layoutSeed: seed, allLabels });
  const rgba = renderWorld(PALETTES[theme] ? theme : 'snes', built);
  return {
    w: built.WW,
    h: built.WH,
    rgba: Buffer.from(rgba),
    labels: built.labels,
    lamps: lamps.map((l) => ({ ...l })),
    owner: built.wowner,
    seed,
  };
}

export { TIMES, PALETTES };

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invokedDirectly) main();

