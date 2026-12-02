/**
 * 地图工作台 · 本地服务
 *
 * 用法：node tools/mapgen/studio.mjs [--port=4173]
 * 打开：http://localhost:4173
 *
 * 页面按钮改参数 → 请求 /api/map → 现生成 PNG（1x 底色）→ 昼夜调色在浏览器里做（滑块才跟手）。
 * 生成器本身有模块级缓存，这里串行调用 + 结果缓存就够了。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG } from './png.mjs';
import { generateContinent, generateWorld, TIMES } from './gen.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(
  (process.argv.find((a) => a.startsWith('--port=')) ?? '').slice('--port='.length) || 4173,
);

const decks = JSON.parse(fs.readFileSync(path.join(HERE, 'sample-world.json'), 'utf8')).decks;

const RIDGES = { none: 0, few: 0.34, normal: 1, many: 1.7 };
const RIVERS = {
  continent: { none: 0, few: 2, normal: null, many: 6 },
  world: { none: 0, few: 1, normal: null, many: 3 },
};
const LAKES = {
  none: { lakeDepth: 2, lakeMin: 9999 },
  few: { lakeDepth: 0.055, lakeMin: 48 },
  normal: {},
  many: { lakeDepth: 0.018, lakeMin: 8 },
};
const THEMES = ['snes', 'paper', 'neon'];
const PACKS = ['loose', 'normal', 'tight'];

const cache = new Map();
const CACHE_MAX = 10;

function pick(map, key, fallback) {
  return key && Object.hasOwn(map, key) ? key : fallback;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

/** 章节区域归属：R 低字节、G 高字节，0 = 海/无主 */
function encodeOwners(w, h, owners) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const id = owners[i] || 0;
    const o = i * 4;
    rgba[o] = id & 255;
    rgba[o + 1] = (id >> 8) & 255;
    rgba[o + 2] = 0;
    rgba[o + 3] = 255;
  }
  return encodePNG(w, h, rgba);
}

function build(params) {
  const mode = params.mode === 'continent' ? 'continent' : 'world';
  const theme = THEMES.includes(params.theme) ? params.theme : 'snes';
  const seed = clamp(Math.round(Number(params.seed) || 0), 0, 99999999);
  const ridges = pick(RIDGES, params.ridges, 'normal');
  const rivers = pick(RIVERS[mode], params.rivers, 'normal');
  const lakes = pick(LAKES, params.lakes, 'normal');
  const pack = PACKS.includes(params.pack) ? params.pack : 'normal';
  const chapters = clamp(Math.round(Number(params.chapters) || 16), 4, 16);
  const mastRaw = Number(params.mast);
  const mastery =
    params.mast !== undefined && Number.isFinite(mastRaw) && mastRaw >= 0 && mastRaw <= 5
      ? Math.round(mastRaw)
      : null;
  const scope = typeof params.scope === 'string' ? params.scope : '';

  const key = JSON.stringify([mode, theme, seed, ridges, rivers, lakes, chapters, pack, mastery, scope]);
  const hit = cache.get(key);
  if (hit) return { ...hit, cached: true };

  const options = {
    ridgeScale: RIDGES[ridges],
    riverCount: RIVERS[mode][rivers],
    ...LAKES[lakes],
  };

  const scopedDecks =
    mastery == null
      ? decks
      : decks.map((d) =>
          scope && d.name !== scope
            ? d
            : { ...d, chapters: d.chapters.map((c) => ({ ...c, tier: mastery })) },
        );

  const started = Date.now();
  const map =
    mode === 'world'
      ? generateWorld({ seed, theme, decks: scopedDecks, options, pack, allLabels: true })
      : generateContinent({ seed, theme, chapters, options, allLabels: true, mastery });

  const png = encodePNG(map.w, map.h, map.rgba).toString('base64');
  const regions = encodeOwners(map.w, map.h, map.owner).toString('base64');
  const payload = {
    mode,
    theme,
    seed,
    chapters,
    pack,
    w: map.w,
    h: map.h,
    labels: map.labels,
    lamps: map.lamps,
    times: TIMES,
    png: `data:image/png;base64,${png}`,
    regions: `data:image/png;base64,${regions}`,
    ms: Date.now() - started,
  };

  cache.set(key, payload);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return payload;
}

function sendJSON(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/map') {
    try {
      sendJSON(res, 200, build(Object.fromEntries(url.searchParams)));
    } catch (err) {
      console.error(err);
      sendJSON(res, 500, { error: String(err?.stack || err) });
    }
    return;
  }

  if (url.pathname === '/' || url.pathname === '/studio.html') {
    const file = path.join(HERE, 'studio.html');
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(500);
        res.end('studio.html missing');
        return;
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(buf);
    });
    return;
  }

  if (url.pathname === '/assets/FusionPixel.woff2') {
    fs.readFile(path.join(HERE, 'assets', 'FusionPixel.woff2'), (err, buf) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=3600' });
      res.end(buf);
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.listen(PORT, () => {
  console.log(`map studio -> http://localhost:${PORT}`);
  console.log(`  sample decks: ${decks.length}`);
});
