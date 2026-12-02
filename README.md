# Pixel Mapgen · 像素地图生成器

从「技能系 / 章节 / 掌握度」生成 16-bit 风格的像素世界图和大陆图。地形、海岸线、河流、湖泊、山脉、植被、城镇和建筑全部程序化生成，不依赖外部素材。

> A procedural 16-bit pixel-art map generator for skill decks. World maps, continent maps, mastery-driven settlements, day/night palettes and an interactive studio.

<img src="screenshots/studio.jpg" width="900" alt="地图工作台" />

## 它能画什么

- **世界图**：一门技能系 = 一座岛，多座岛撒在一片海上。Bridson 泊松盘点云选岛位，按面积反推画布高度，允许岛屿轻微交叠成半岛。
- **大陆图**：一门技能系的完整大陆，章节沿南北主轴铺开。地形用域扭曲 + 边缘斜坡收口，山脉是显式骨架而不是脊状噪声。
- **掌握度就是地形**：
  - `tier 0` 迷雾
  - `tier 1` 旗
  - `tier 2` 营地
  - `tier 3` 村落
  - `tier 4` 城镇
  - `tier 5` 城堡
- **城镇会升级**：小屋 → 两层楼 → 小店 → 集市 → 谷仓；高等级会出现礼拜堂、瞭望塔、风车和成片城区。
- **山脉分级**：主峰（大雪顶） / 山脊（岩带） / 山麓（小岩 + 丘陵抖动）。
- **昼夜**：黎明 / 白天 / 黄昏 / 夜晚连续调色，夜里在聚落点暖色灯。
- **主题**：SNES / 纸面 / 霓虹，同一份几何只换调色板。
- **地名与区域**：文字不进 PNG，前端叠在图上；区域归属可以导出成 PNG，用于点击高亮。

## 截图

| 世界图 | 大陆图 |
| --- | --- |
| <img src="screenshots/world.png" width="300" alt="世界图" /> | <img src="screenshots/continent.png" width="330" alt="大陆图" /> |

高等级技能系（16 章，全 4–5 级）会变成一座密集城市：

<img src="screenshots/city.jpg" width="900" alt="高等级城市" />

昼夜与主题：

| SNES · 夜 | 纸面 | 霓虹 |
| --- | --- | --- |
| <img src="screenshots/night.png" width="240" alt="夜晚" /> | <img src="screenshots/world-paper.png" width="240" alt="纸面主题" /> | <img src="screenshots/world-neon.png" width="240" alt="霓虹主题" /> |

## 快速开始

要求 **Node.js 18+**，没有第三方依赖。

```bash
git clone https://github.com/zhansan379/pixel-mapgen.git
cd pixel-mapgen
npm start
# http://localhost:4173
```

也可以直接生成 PNG：

```bash
node gen.mjs                                  # 默认示例大陆
node gen.mjs --seed=20261201                  # 换地形种子
node gen.mjs --world=sample-world.json        # 世界图（多座岛）
node gen.mjs --data=sample-data.json          # 自定义章节数据
node gen.mjs --route=coast --seed=20261201    # 指定章节路线
```

输出在 `out/`（已 gitignore），包含 1x PNG、@2x/@3x 预览、`labels.js` 地名与 `regions` 区域数据。

## 工作台

`npm start` 后打开 `http://localhost:4173`：

- 视图：世界图 / 单图
- 主题：SNES / 纸面 / 霓虹
- 世界图排布：舒展 / 标准 / 紧密
- 掌握度：原样 / 全部章节 / 单个技能系，0–5 级滑块即时重算
- 时间：黎明 → 白天 → 黄昏 → 夜晚连续滑块
- 地形：山脉 / 河流 / 湖泊密度
- 章节数、种子、缩放（1×–4× / 适应）、导出 PNG
- 点击地名会框出对应的领地；点击技能系牌匾会显示整座岛和岛内章节分界

工作台只负责调参，真正的生成在 `gen.mjs` 里；服务端把 `labels`、`lamps`、`regions` 和 1x 底色 PNG 返回给前端，昼夜调色和缩放都在 canvas 里做。

## 数据格式

单图：

```json
{
  "name": "操作系统",
  "seed": 20261201,
  "chapters": [
    { "name": "内存管理", "tier": 4 },
    { "name": "虚拟内存", "tier": 3 }
  ]
}
```

世界图：

```json
{
  "decks": [
    { "name": "操作系统", "seed": 20261201, "chapters": [{ "name": "进程与线程", "tier": 5 }] },
    { "name": "高等数学", "seed": 20261202, "chapters": [{ "name": "极限", "tier": 5 }] }
  ]
}
```

`tier` 是掌握度 0–5，决定建筑和迷雾；同一个 seed 永远得到同一块地形。

## 输出约定

- `out/*.png`：1x 原始像素图；@2x/@3x 是最近邻放大预览
- `out/labels.js`：`window.MAPS`，每块地图的 `w/h` 和地名 `{ text, x, y, w, h, tx, ty, tier, region }`
- 地名坐标是地图像素坐标，前端显示时乘以缩放；字宽按每字 6px 估算
- 区域 id 用于领地描边：`region` 是章节领地，`regions` 是技能系牌匾覆盖的所有章节
- 文字不烘焙进 PNG，放在 HTML 里叠字，避免 DPR 缩放糊掉

## 目录

```
gen.mjs         地形 / 水系 / 山脉 / 城镇 / 世界图 / 昼夜
studio.mjs      本地工作台服务 + 参数接口
studio.html     工作台页面
png.mjs         PNG 编码 + 最近邻放大
sample-data.json   单图示例
sample-world.json  世界图示例（含 16 章高等级技能系）
world.html / times.html / preview.html   静态预览
screenshots/    README 截图
assets/         FusionPixel 像素字体（OFL）
```

## 实现笔记

- 大陆用域扭曲 + 带噪声的边缘斜坡，避免「中心高、外面一圈」的土豆岛。
- 世界图用 Bridson 泊松盘点云选岛，按占位面积反推画布高度；山与山、建筑与建筑有各自的占位规则。
- 山脉分三层：主峰是独立峰点 + 大雪顶，山脊是 13–15px 岩带，山麓是丘陵色抖动过渡。
- 建筑允许重叠形成城区，但底座必须在陆地上；高等级会混入两层楼、礼拜堂、瞭望塔、风车、集市等风格。

## License

代码 MIT。`assets/FusionPixel.woff2` 是 Fusion Pixel 像素字体的子集，按 SIL Open Font License 1.1 使用，许可证见 `assets/OFL-FusionPixel.txt`。

---

从 [ListDungeon](https://github.com/zhansan379) 的地图生成器拆分出来的独立工具。
