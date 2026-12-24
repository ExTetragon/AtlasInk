'use strict';

// AtlasInk Portal — 7 套出版级风格交互预览台（style_showcase.js）
// 全部名称、文案与核心 RGB 色值均忠实提取自 apps/jade/web/js/themes.js，
// 无实机截图时以精绘矢量微缩舆图实时着色呈现；配置 showcaseImages 后自动接管展示实机样张。

import { PORTAL_CONFIG } from './config.js';

export const JADE_THEMES = [
  {
    id: 'cambridge_atlas',
    label: '现代百科 · 清爽通史',
    tierLabel: '默认',
    featured: false,
    tag: '多层冰蓝浅海 · 弯曲衬线国名',
    desc: '清爽冰蓝多层浅海、真实投海阴影、浅水蓝宽河道与极细淡墨国界，配康熙内府简弯曲国名，通透耐看。',
    waterNorth: '#84b0d0',
    waterMid: '#94beda',
    waterSouth: '#b0d0e4',
    shelf: '#c6deec',
    coast: '#5490be',
    river: '#4e90c2',
    border: '#404a56',
    borderStyle: 'solid',
    landBase: '#dde5d7',
    regions: ['#c7d9b7', '#e7d5b4', '#d8c5cf', '#cfe0c9'],
    hollowRegions: false,
    showWaterlines: false,
    showRhumb: false,
    bathySteps: false,
    paperOpacity: 0.05,
    gridColor: 'rgba(104, 142, 170, 0.24)',
    textFill: '#1a1e24',
    textStroke: '#f6f8fa',
  },
  {
    id: 'roc_litho',
    label: '民国石印 · 东方舆图',
    tierLabel: '基准',
    featured: false,
    tag: '海岸水波纹 · 宣纸石印晕边',
    desc: '复古石印历史地图册质感：青灰浅海、海岸水波纹、浅蟹青宽河与湖泊、宣纸纤维与无界宽水彩晕边。',
    waterNorth: '#94b0bc',
    waterMid: '#9ebac4',
    waterSouth: '#9ebac4',
    shelf: '#c8dce0',
    coast: '#467084',
    river: '#446c80',
    border: '#403228',
    borderStyle: 'solid',
    landBase: '#ebe4d2',
    regions: ['#d7c8a6', '#c6d1b6', '#dec1b2', '#cfd5be'],
    hollowRegions: false,
    showWaterlines: true,
    showRhumb: false,
    bathySteps: false,
    paperOpacity: 0.24,
    gridColor: 'rgba(84, 102, 108, 0.22)',
    textFill: '#241c16',
    textStroke: '#f5efe2',
  },
  {
    id: 'cyberpunk_neon',
    label: '落日星图 · 浅海流光',
    tierLabel: '招牌',
    featured: true,
    tag: '四段暮橘海面 · 暖金发光国界',
    desc: '招牌风格：蓝紫至暮橘四段渐变海洋、流光浅滩水波、冰蓝宽河水系、双层内晕与暖金发光国界。',
    waterNorth: '#3e4c8a',
    waterMid: '#526098',
    waterSouth: '#c4907c',
    shelf: '#749cc2',
    coast: '#4c82bc',
    river: '#4c82bc',
    border: '#ffd36b',
    borderStyle: 'glow',
    landBase: '#2d314b',
    regions: ['#484d78', '#684c6c', '#3c5a74', '#5b517c'],
    hollowRegions: false,
    showWaterlines: true,
    showRhumb: false,
    bathySteps: false,
    paperOpacity: 0.14,
    gridColor: 'rgba(180, 198, 240, 0.16)',
    textFill: '#f5f2eb',
    textStroke: '#0e121a',
  },
  {
    id: 'tan_atlas',
    label: '谭图古韵 · 历史地理',
    tierLabel: '基准',
    featured: false,
    tag: '绿原褐山 · 空心彩边 · 双线夹心国界',
    desc: '经典《谭其骧历史地图集》风貌：分层设色绿原褐山、空心彩边政区、阶梯等深海面、浮雕双缘海岸与双线夹心国界。',
    waterNorth: '#76a6ca',
    waterMid: '#86b6d6',
    waterSouth: '#a0c8e0',
    shelf: '#c2e0ee',
    coast: '#4a86b2',
    river: '#4082b6',
    border: '#762a3a',
    borderStyle: 'double',
    landBase: '#d8e0c2',
    regions: ['#b65058', '#528c68', '#b88246', '#667ca6'],
    hollowRegions: true,
    showWaterlines: false,
    showRhumb: false,
    bathySteps: true,
    paperOpacity: 0.10,
    gridColor: 'rgba(88, 126, 154, 0.22)',
    textFill: '#2a181c',
    textStroke: '#f7f4ec',
  },
  {
    id: 'parchment_engraving',
    label: '羊皮古卷 · 铜版舆图',
    tierLabel: '特色',
    featured: false,
    tag: '古海图罗盘射线 · 手工矿彩卷轴',
    desc: '18世纪古海图与手工矿彩卷轴：泛黄羊皮纸旧底、经典航海罗盘方位射线、水渍旧彩政区与双点划线古国界。',
    waterNorth: '#b8b2a0',
    waterMid: '#c0baa6',
    waterSouth: '#c8c0ac',
    shelf: '#d6ceba',
    coast: '#605242',
    river: '#5c6a6e',
    border: '#543a2a',
    borderStyle: 'dashdot',
    landBase: '#dfd4bc',
    regions: ['#d5bfa0', '#c4c7ab', '#d4b4a2', '#cdc1a4'],
    hollowRegions: false,
    showWaterlines: true,
    showRhumb: true,
    bathySteps: false,
    paperOpacity: 0.34,
    gridColor: 'rgba(116, 98, 76, 0.24)',
    textFill: '#2f2014',
    textStroke: '#efe6d2',
  },
  {
    id: 'tactical_dark',
    label: '战术推演 · 冷战暗图',
    tierLabel: '特色',
    featured: false,
    tag: '阶梯暗海 · 海底浮雕 · 冷银双线国界',
    desc: '沉稳深空藏青指挥室风格：阶梯等深暗海、强海底浮雕、哑光深邃政区、浮雕双缘亮岸与冷银双线夹心国界。',
    waterNorth: '#182332',
    waterMid: '#1c293a',
    waterSouth: '#243446',
    shelf: '#2e435a',
    coast: '#6092bc',
    river: '#4c80a8',
    border: '#b8cde0',
    borderStyle: 'double',
    landBase: '#202935',
    regions: ['#2b3b4c', '#3c3342', '#263e3c', '#303c4d'],
    hollowRegions: false,
    showWaterlines: false,
    showRhumb: false,
    bathySteps: true,
    paperOpacity: 0.04,
    gridColor: 'rgba(130, 168, 204, 0.16)',
    textFill: '#e8eff7',
    textStroke: '#0d141d',
  },
  {
    id: 'minimal_white',
    label: '极简素海 · 学术排版',
    tierLabel: '实用',
    featured: false,
    tag: '瓷灰浅雾海面 · 浓郁实色政区',
    desc: '柔和瓷灰浅雾海面、浓郁实色政区填色、浅蓝水系与淡墨细国界，干净利落，适合学术插图、打印或二次排版。',
    waterNorth: '#c6d0da',
    waterMid: '#ced6de',
    waterSouth: '#d6dde4',
    shelf: '#dce3ea',
    coast: '#7a8a99',
    river: '#5280a6',
    border: '#363c44',
    borderStyle: 'solid',
    landBase: '#edf0f2',
    regions: ['#a9c4a0', '#e3c496', '#cfb0be', '#b5cad6'],
    hollowRegions: false,
    showWaterlines: false,
    showRhumb: false,
    bathySteps: false,
    paperOpacity: 0.03,
    gridColor: 'rgba(100, 114, 128, 0.18)',
    textFill: '#1e242b',
    textStroke: '#ffffff',
  },
];

// 生成 16 向古海图罗盘方位射线（仅羊皮古卷主题显示）
function buildRhumbLinesMarkup() {
  const cx = 640;
  const cy = 365;
  const radius = 780;
  const lines = [];
  for (let i = 0; i < 16; i++) {
    const rad = (i * Math.PI) / 8;
    const x2 = (cx + Math.cos(rad) * radius).toFixed(1);
    const y2 = (cy + Math.sin(rad) * radius).toFixed(1);
    const sw = i % 4 === 0 ? 1.0 : 0.65;
    lines.push(`<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="#6c5840" stroke-opacity="0.30" stroke-width="${sw}"/>`);
  }
  return `
    ${lines.join('')}
    <circle cx="${cx}" cy="${cy}" r="26" fill="none" stroke="#6c5840" stroke-opacity="0.46" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="4.5" fill="#6c5840" fill-opacity="0.52"/>
    <path d="M${cx} ${cy - 34} L${cx + 5} ${cy - 8} L${cx} ${cy - 14} L${cx - 5} ${cy - 8} Z" fill="#6c5840" fill-opacity="0.58"/>
  `;
}

// 精绘 800×500 微缩海湾/半岛/岛链舆图 SVG，全部图层由 themes.js 真实色板驱动
function buildAtlasSvgMarkup() {
  const landOutline =
    'M -10 -10 L 538 -10 C 522 34, 496 66, 474 96 C 452 126, 466 154, 494 176 C 524 200, 540 232, 518 264 C 498 294, 456 300, 424 316 C 394 332, 396 364, 370 396 C 344 426, 300 442, 260 456 C 216 472, 168 492, 128 512 L -10 512 Z';
  const islandMain =
    'M 604 166 C 638 148, 682 156, 704 186 C 724 214, 712 254, 684 274 C 656 294, 622 288, 600 264 C 578 240, 574 184, 604 166 Z';
  const islandSouth =
    'M 556 334 C 576 324, 602 332, 608 350 C 612 366, 594 378, 572 374 C 552 370, 540 344, 556 334 Z';
  const islandTiny =
    'M 642 308 C 654 303, 666 310, 664 321 C 660 330, 644 331, 638 322 C 634 316, 636 310, 642 308 Z';

  // 三大相邻大陆政区 + 东溟群岛政区（共享边界坐标严格吻合）
  const regionNorth =
    'M -10 -10 L 538 -10 C 522 34, 496 66, 474 96 C 452 126, 466 154, 494 176 C 460 190, 412 198, 366 196 C 314 194, 272 172, 224 182 C 166 194, 118 228, 66 234 L -10 232 Z';
  const regionCenter =
    'M -10 232 L 66 234 C 118 228, 166 194, 224 182 C 272 172, 314 194, 366 196 C 412 198, 460 190, 494 176 C 524 200, 540 232, 518 264 C 498 294, 456 300, 424 316 C 394 332, 396 364, 370 396 C 334 376, 294 352, 248 346 C 194 340, 146 364, 92 358 L -10 348 Z';
  const regionSouth =
    'M -10 348 L 92 358 C 146 364, 194 340, 248 346 C 294 352, 334 376, 370 396 C 344 426, 300 442, 260 456 C 216 472, 168 492, 128 512 L -10 512 Z';

  const sharedBorder1 =
    'M -10 232 L 66 234 C 118 228, 166 194, 224 182 C 272 172, 314 194, 366 196 C 412 198, 460 190, 494 176';
  const sharedBorder2 =
    'M -10 348 L 92 358 C 146 364, 194 340, 248 346 C 294 352, 334 376, 370 396';

  return `
    <svg id="atlasPreviewSvg" viewBox="0 0 800 500" preserveAspectRatio="xMidYMid slice" role="img" aria-label="AtlasInk Jade 地图风格实时色板示意图">
      <defs>
        <linearGradient id="sgSeaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop id="sgSeaStop0" offset="0%" stop-color="#84b0d0"/>
          <stop id="sgSeaStop1" offset="54%" stop-color="#94beda"/>
          <stop id="sgSeaStop2" offset="100%" stop-color="#b0d0e4"/>
        </linearGradient>

        <linearGradient id="sgReliefShade" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.22"/>
          <stop offset="50%" stop-color="#000000" stop-opacity="0.0"/>
          <stop offset="100%" stop-color="#000000" stop-opacity="0.24"/>
        </linearGradient>

        <filter id="sgShadow" x="-8%" y="-8%" width="120%" height="120%">
          <feDropShadow dx="4" dy="5" stdDeviation="5" flood-color="#0a1622" flood-opacity="0.28"/>
        </filter>

        <filter id="sgBorderGlow" x="-15%" y="-15%" width="130%" height="130%">
          <feGaussianBlur stdDeviation="3.2" result="blur"/>
          <feMerge>
            <feMergeNode in="blur"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>

        <filter id="sgPaperNoise">
          <feTurbulence type="fractalNoise" baseFrequency="0.72" numOctaves="3" stitchTiles="stitch"/>
          <feColorMatrix type="saturate" values="0"/>
        </filter>

        <clipPath id="sgLandClip">
          <path d="${landOutline}"/>
          <path d="${islandMain}"/>
          <path d="${islandSouth}"/>
          <path d="${islandTiny}"/>
        </clipPath>

        <!-- 弯曲国名路径 -->
        <path id="sgLabelNorth"  d="M 118 118 Q 220 82 332 114"/>
        <path id="sgLabelCenter" d="M 156 292 Q 266 258 378 278"/>
        <path id="sgLabelSouth"  d="M 78 432 Q 160 408 242 426"/>
        <path id="sgLabelIsland" d="M 596 226 Q 648 206 696 224"/>
      </defs>

      <!-- 0. 深海面渐变 -->
      <rect width="800" height="500" fill="url(#sgSeaGrad)"/>

      <!-- 1. 阶梯等深海面环带（谭图古韵 / 战术暗图激活） -->
      <g id="sgBathySteps" opacity="0">
        <path d="${landOutline}" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="110" stroke-linejoin="round"/>
        <path d="${landOutline}" fill="none" stroke="#ffffff" stroke-opacity="0.15" stroke-width="64" stroke-linejoin="round"/>
        <path d="${islandMain}"  fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="58" stroke-linejoin="round"/>
      </g>

      <!-- 2. 古海图罗盘方位线（羊皮古卷激活） -->
      <g id="sgRhumbLines" opacity="0">
        ${buildRhumbLinesMarkup()}
      </g>

      <!-- 3. 经纬网 -->
      <g id="sgGraticule" stroke="rgba(104,142,170,0.24)" stroke-width="0.9" fill="none">
        <path d="M 0 112 Q 400 84 800 112"/>
        <path d="M 0 248 Q 400 222 800 248"/>
        <path d="M 0 384 Q 400 360 800 384"/>
        <line x1="160" y1="0" x2="128" y2="500"/>
        <line x1="340" y1="0" x2="328" y2="500"/>
        <line x1="520" y1="0" x2="534" y2="500"/>
        <line x1="700" y1="0" x2="736" y2="500"/>
      </g>

      <!-- 4. 多层浅海陆架 + 海岸水波纹 -->
      <g id="sgShelfOuter" fill="none" stroke="#c6deec" stroke-opacity="0.58" stroke-width="34" stroke-linejoin="round">
        <path d="${landOutline}"/>
        <path d="${islandMain}"/>
        <path d="${islandSouth}"/>
      </g>
      <g id="sgShelfInner" fill="none" stroke="#c6deec" stroke-opacity="0.86" stroke-width="14" stroke-linejoin="round">
        <path d="${landOutline}"/>
        <path d="${islandMain}"/>
        <path d="${islandSouth}"/>
        <path d="${islandTiny}"/>
      </g>
      <g id="sgWaterlines" fill="none" stroke="#467084" stroke-opacity="0.34" stroke-width="1" opacity="0">
        <path d="${landOutline}" stroke-width="1.1" transform="translate(8, 6)"/>
        <path d="${landOutline}" stroke-width="0.9" transform="translate(17, 13)"/>
        <path d="${islandMain}"  stroke-width="1"   transform="translate(5, 4)"/>
        <path d="${islandMain}"  stroke-width="0.8" transform="translate(11, 9)"/>
      </g>

      <!-- 5. 陆地基座与投海阴影 -->
      <g id="sgLandBase" filter="url(#sgShadow)">
        <path d="${landOutline}" fill="#dde5d7"/>
        <path d="${islandMain}"  fill="#dde5d7"/>
        <path d="${islandSouth}" fill="#dde5d7"/>
        <path d="${islandTiny}"  fill="#dde5d7"/>
      </g>

      <!-- 6. 政区色彩层（支持实色/水彩填色与谭图空心彩边） -->
      <g clip-path="url(#sgLandClip)">
        <path id="sgReg0" d="${regionNorth}"  fill="#c7d9b7" fill-opacity="0.72" stroke="none"/>
        <path id="sgReg1" d="${regionCenter}" fill="#e7d5b4" fill-opacity="0.72" stroke="none"/>
        <path id="sgReg2" d="${regionSouth}"  fill="#d8c5cf" fill-opacity="0.72" stroke="none"/>
        <path id="sgReg3" d="${islandMain}"   fill="#cfe0c9" fill-opacity="0.74" stroke="none"/>
        <path id="sgReg3b" d="${islandSouth}" fill="#cfe0c9" fill-opacity="0.74" stroke="none"/>

        <!-- 分层山脉山影示意（表达地形起伏与高程冷暖光） -->
        <g id="sgMountainRelief" opacity="0.52">
          <path d="M 38 148 Q 92 98 156 122 Q 214 78 286 112 Q 226 146 164 156 Q 94 176 38 148 Z" fill="#5e6850" fill-opacity="0.26"/>
          <path d="M 62 292 Q 130 246 210 272 Q 274 234 342 252 Q 282 298 198 312 Q 118 326 62 292 Z" fill="#6b5b44" fill-opacity="0.24"/>
          <path d="M 608 214 Q 644 178 686 206 Q 664 246 620 244 Z" fill="#5a6552" fill-opacity="0.24"/>
          <rect width="800" height="500" fill="url(#sgReliefShade)"/>
        </g>

        <!-- 省界内部虚线 -->
        <g id="sgProvBorders" fill="none" stroke="#666e7a" stroke-opacity="0.34" stroke-width="1" stroke-dasharray="4 4">
          <path d="M 244 -6 C 238 56, 254 114, 232 180"/>
          <path d="M 284 190 C 296 244, 272 294, 256 346"/>
          <path d="M 142 356 C 148 408, 134 454, 118 506"/>
        </g>

        <!-- 矢量分级河网与内陆湖泊 -->
        <g id="sgRivers" fill="none" stroke="#4e90c2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M 36 124 C 102 138, 158 120, 218 146 C 282 174, 344 154, 412 182 C 446 196, 474 206, 514 220" stroke-width="3.2"/>
          <path d="M 164 62 C 184 94, 196 118, 218 146" stroke-width="1.8"/>
          <path d="M 294 98 C 316 122, 336 144, 356 164" stroke-width="1.5"/>
          <path d="M 42 284 C 118 292, 174 322, 244 306 C 308 292, 366 322, 424 316" stroke-width="2.8"/>
          <path d="M 88 418 C 148 406, 214 428, 276 446" stroke-width="2.1"/>
          <path d="M 618 202 C 646 218, 668 238, 690 264" stroke-width="1.7"/>
        </g>
        <ellipse id="sgLake" cx="322" cy="242" rx="18" ry="10" transform="rotate(-14 322 242)" fill="#4e90c2" fill-opacity="0.72"/>
      </g>

      <!-- 7. 海岸轮廓线 -->
      <g id="sgCoast" fill="none" stroke="#5490be" stroke-width="1.45" stroke-linejoin="round">
        <path d="${landOutline}"/>
        <path d="${islandMain}"/>
        <path d="${islandSouth}"/>
        <path d="${islandTiny}"/>
      </g>

      <!-- 8. 共享拓扑国界线（实线 / 暖金发光 / 双线夹心 / 双点划线） -->
      <g id="sgCountryBorderOuter" fill="none" stroke="#404a56" stroke-width="4.4" stroke-opacity="0" stroke-linecap="round">
        <path d="${sharedBorder1}"/>
        <path d="${sharedBorder2}"/>
      </g>
      <g id="sgCountryBorder" fill="none" stroke="#404a56" stroke-width="2.1" stroke-linecap="round">
        <path d="${sharedBorder1}"/>
        <path d="${sharedBorder2}"/>
      </g>

      <!-- 9. 弯曲国名注记（架空舆图地名） -->
      <g id="sgLabels" font-family='"Noto Serif SC", "Source Han Serif SC", "STZhongsong", "Songti SC", Georgia, serif' font-weight="600" letter-spacing="10" paint-order="stroke" stroke-linejoin="round" stroke-width="3.2">
        <text font-size="22"><textPath href="#sgLabelNorth"  startOffset="50%" text-anchor="middle">苍 原</textPath></text>
        <text font-size="23"><textPath href="#sgLabelCenter" startOffset="50%" text-anchor="middle">青 崖</textPath></text>
        <text font-size="19"><textPath href="#sgLabelSouth"  startOffset="50%" text-anchor="middle">南 陵</textPath></text>
        <text font-size="16" letter-spacing="6"><textPath href="#sgLabelIsland" startOffset="50%" text-anchor="middle">东 溟</textPath></text>
      </g>

      <!-- 10. 宣纸 / 羊皮纸纤维肌理 -->
      <rect id="sgPaperOverlay" width="800" height="500" filter="url(#sgPaperNoise)" opacity="0.05" style="mix-blend-mode: overlay; pointer-events: none;"/>
    </svg>
  `;
}

export function initStyleShowcase() {
  const listEl = document.getElementById('styleList');
  const svgWrap = document.getElementById('styleSvgWrap');
  const imgWrap = document.getElementById('styleImgWrap');
  const imgEl = document.getElementById('styleShowcaseImg');
  const rippleEl = document.getElementById('showcaseRipple');
  const hudTitle = document.getElementById('showcaseHudTitle');
  const hudTag = document.getElementById('showcaseHudTag');
  const hudModeBtn = document.getElementById('showcaseModeBtn');
  const descEl = document.getElementById('showcaseDesc');
  const chipsEl = document.getElementById('showcaseChips');

  if (!listEl || !svgWrap) return;

  svgWrap.innerHTML = buildAtlasSvgMarkup();

  let activeIndex = 0;
  let preferRealImage = true;

  // 渲染左侧 7 套风格按钮
  listEl.innerHTML = JADE_THEMES.map((t, idx) => `
    <button
      type="button"
      class="style-btn${idx === 0 ? ' is-active' : ''}"
      role="option"
      aria-selected="${idx === 0 ? 'true' : 'false'}"
      data-theme-index="${idx}"
    >
      <span class="style-btn-main">
        <span class="style-btn-name">
          <span>${t.label}</span>
          <span class="style-tier${t.featured ? ' is-featured' : ''}">${t.tierLabel}</span>
        </span>
        <span class="style-btn-sub">${t.id}</span>
      </span>
      <span class="style-swatches" aria-hidden="true">
        <span class="style-swatch" style="background:${t.waterNorth}"></span>
        <span class="style-swatch" style="background:${t.shelf}"></span>
        <span class="style-swatch" style="background:${t.river}"></span>
        <span class="style-swatch" style="background:${t.border}"></span>
      </span>
    </button>
  `).join('');

  const buttons = Array.from(listEl.querySelectorAll('.style-btn'));

  function triggerRipple() {
    if (!rippleEl) return;
    rippleEl.classList.remove('is-animating');
    // 强制重排以重新触发动画
    void rippleEl.offsetWidth;
    rippleEl.classList.add('is-animating');
  }

  function applyThemeToSvg(t) {
    const setAttr = (id, attr, val) => {
      const node = document.getElementById(id);
      if (node) node.setAttribute(attr, val);
    };

    setAttr('sgSeaStop0', 'stop-color', t.waterNorth);
    setAttr('sgSeaStop1', 'stop-color', t.waterMid);
    setAttr('sgSeaStop2', 'stop-color', t.waterSouth);

    setAttr('sgBathySteps', 'opacity', t.bathySteps ? '1' : '0');
    setAttr('sgRhumbLines', 'opacity', t.showRhumb ? '1' : '0');
    setAttr('sgGraticule', 'stroke', t.gridColor);
    setAttr('sgShelfOuter', 'stroke', t.shelf);
    setAttr('sgShelfInner', 'stroke', t.shelf);
    setAttr('sgWaterlines', 'stroke', t.coast);
    setAttr('sgWaterlines', 'opacity', t.showWaterlines ? '1' : '0');

    const landGroup = document.getElementById('sgLandBase');
    if (landGroup) {
      landGroup.querySelectorAll('path').forEach((p) => p.setAttribute('fill', t.landBase));
    }

    const regIds = ['sgReg0', 'sgReg1', 'sgReg2', 'sgReg3', 'sgReg3b'];
    const regColorIdx = [0, 1, 2, 3, 3];
    regIds.forEach((rid, i) => {
      const el = document.getElementById(rid);
      if (!el) return;
      const col = t.regions[regColorIdx[i]];
      if (t.hollowRegions) {
        // 谭图古韵风格：空心彩边政区
        el.setAttribute('fill', col);
        el.setAttribute('fill-opacity', '0.14');
        el.setAttribute('stroke', col);
        el.setAttribute('stroke-width', '8');
        el.setAttribute('stroke-opacity', '0.46');
      } else {
        el.setAttribute('fill', col);
        el.setAttribute('fill-opacity', t.id === 'minimal_white' ? '0.88' : '0.72');
        el.setAttribute('stroke', 'none');
      }
    });

    setAttr('sgRivers', 'stroke', t.river);
    setAttr('sgLake', 'fill', t.river);
    setAttr('sgCoast', 'stroke', t.coast);

    // 边界样式差异表达（实线 / 暖金发光 / 双线夹心 / 双点划线）
    const borderMain = document.getElementById('sgCountryBorder');
    const borderOuter = document.getElementById('sgCountryBorderOuter');
    if (borderMain && borderOuter) {
      borderMain.setAttribute('stroke', t.border);
      borderMain.removeAttribute('stroke-dasharray');
      borderMain.removeAttribute('filter');
      borderOuter.setAttribute('stroke-opacity', '0');

      if (t.borderStyle === 'glow') {
        borderOuter.setAttribute('stroke', '#ffbe44');
        borderOuter.setAttribute('stroke-opacity', '0.48');
        borderOuter.setAttribute('stroke-width', '5.5');
        borderMain.setAttribute('stroke', '#fff4cc');
        borderMain.setAttribute('stroke-width', '2.1');
        borderMain.setAttribute('filter', 'url(#sgBorderGlow)');
      } else if (t.borderStyle === 'double') {
        borderOuter.setAttribute('stroke', t.border);
        borderOuter.setAttribute('stroke-opacity', '0.72');
        borderOuter.setAttribute('stroke-width', '4.8');
        borderMain.setAttribute('stroke', t.id === 'tactical_dark' ? '#1c293a' : '#f4efe6');
        borderMain.setAttribute('stroke-width', '1.6');
      } else if (t.borderStyle === 'dashdot') {
        borderMain.setAttribute('stroke-width', '2.0');
        borderMain.setAttribute('stroke-dasharray', '10 4 2 4');
      } else {
        borderMain.setAttribute('stroke-width', '2.0');
      }
    }

    const labels = document.getElementById('sgLabels');
    if (labels) {
      labels.setAttribute('fill', t.textFill);
      labels.setAttribute('stroke', t.textStroke);
    }

    setAttr('sgPaperOverlay', 'opacity', String(t.paperOpacity));
  }

  function syncShowcaseMedia(t) {
    const imgSrc = PORTAL_CONFIG.showcaseImages[t.id];
    const hasImg = Boolean(imgSrc && imgWrap && imgEl);

    if (hasImg && preferRealImage) {
      imgEl.src = imgSrc;
      imgEl.alt = `${t.label} 实机渲染样张`;
      imgWrap.classList.add('is-visible');
      if (hudModeBtn) {
        hudModeBtn.textContent = '实机渲染样张 · 切回矢量';
        hudModeBtn.disabled = false;
      }
    } else {
      if (imgWrap) imgWrap.classList.remove('is-visible');
      if (hudModeBtn) {
        hudModeBtn.textContent = hasImg ? '实时矢量预览 · 查看实机' : '实时矢量预览';
        hudModeBtn.disabled = !hasImg;
      }
    }
  }

  function selectTheme(index, animate = true) {
    const nextIdx = (index + JADE_THEMES.length) % JADE_THEMES.length;
    activeIndex = nextIdx;
    const t = JADE_THEMES[nextIdx];

    buttons.forEach((btn, idx) => {
      const active = idx === nextIdx;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    if (animate) triggerRipple();
    applyThemeToSvg(t);
    syncShowcaseMedia(t);

    if (hudTitle) hudTitle.textContent = t.label;
    if (hudTag) hudTag.textContent = t.tag;
    if (descEl) descEl.textContent = t.desc;

    if (chipsEl) {
      const chips = [
        ['深海', t.waterNorth],
        ['浅海', t.shelf],
        ['水系', t.river],
        ['国界', t.border],
      ];
      chipsEl.innerHTML = chips.map(([name, hex]) => `
        <span class="color-chip">
          <span class="color-chip-dot" style="background:${hex}"></span>
          <span>${name} ${hex}</span>
        </span>
      `).join('');
    }
  }

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-theme-index'));
      if (idx !== activeIndex) selectTheme(idx, true);
    });
  });

  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      selectTheme(activeIndex + 1, true);
      buttons[activeIndex].focus();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      selectTheme(activeIndex - 1, true);
      buttons[activeIndex].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectTheme(0, true);
      buttons[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      selectTheme(JADE_THEMES.length - 1, true);
      buttons[JADE_THEMES.length - 1].focus();
    }
  });

  if (hudModeBtn) {
    hudModeBtn.addEventListener('click', () => {
      const t = JADE_THEMES[activeIndex];
      if (!PORTAL_CONFIG.showcaseImages[t.id]) return;
      preferRealImage = !preferRealImage;
      triggerRipple();
      syncShowcaseMedia(t);
    });
  }

  selectTheme(0, false);
}
