'use strict';

// AtlasInk Portal — 首屏程序化地形等高线与经纬网舞台（hero_canvas.js）
// 采用 Marching Squares 算法在连续标量地形场上实时抽取平滑等高线：
//   - 西侧山系计曲线微融峡谷金（Ravine 意向），东侧海湾与岛弧微融玉翠绿（Jade 意向）；
//   - 叠加模拟 Albers 等积圆锥投影的极细弧形经纬网；
//   - 支持鼠标阻尼视差与经纬度 HUD 读数，离屏与静止态自动休眠零开销。

const GRID_COLS = 104;
const GRID_ROWS = 62;

// 确定性复合地形标量场：西侧主山脊 + 鞍部 + 东侧海盆与岛弧
function sampleElevation(u, v) {
  const g = (cx, cy, sx, sy, amp) => {
    const dx = (u - cx) / sx;
    const dy = (v - cy) / sy;
    return amp * Math.exp(-0.5 * (dx * dx + dy * dy));
  };

  let h = 0;
  // 西侧高原与连绵主峰（对应 Ravine 高程场）
  h += g(0.21, 0.36, 0.16, 0.20, 1.08);
  h += g(0.32, 0.56, 0.14, 0.16, 0.72);
  h += g(0.11, 0.68, 0.13, 0.15, 0.54);
  // 中部狭长山脉鞍部
  h += g(0.47, 0.30, 0.15, 0.12, 0.44);
  // 东侧海盆凹陷与外海岛弧（对应 Jade 海陆交界）
  h -= g(0.67, 0.62, 0.18, 0.22, 0.58);
  h += g(0.81, 0.36, 0.14, 0.19, 0.86);
  h += g(0.88, 0.72, 0.11, 0.14, 0.46);
  // 有机细波纹，消除纯高斯对称僵硬感
  h += 0.065 * Math.sin(u * 13.5 + v * 5.2) * Math.cos(v * 9.8 - u * 4.1);
  h += 0.035 * Math.cos(u * 21.0 - v * 14.0);
  return h;
}

// Marching Squares 16 种单元拓扑查表（边索引：0=上, 1=右, 2=下, 3=左）
const MS_TABLE = [
  [],
  [[3, 2]],
  [[2, 1]],
  [[3, 1]],
  [[0, 1]],
  [[3, 0], [2, 1]],
  [[0, 2]],
  [[3, 0]],
  [[0, 3]],
  [[0, 2]],
  [[0, 1], [3, 2]],
  [[0, 1]],
  [[3, 1]],
  [[2, 1]],
  [[3, 2]],
  [],
];

function buildContourGeometry() {
  const field = new Float32Array((GRID_COLS + 1) * (GRID_ROWS + 1));
  for (let r = 0; r <= GRID_ROWS; r++) {
    const v = r / GRID_ROWS;
    for (let c = 0; c <= GRID_COLS; c++) {
      const u = c / GRID_COLS;
      field[r * (GRID_COLS + 1) + c] = sampleElevation(u, v);
    }
  }

  const levels = [];
  const count = 15;
  const minH = -0.46;
  const maxH = 1.02;

  for (let i = 0; i < count; i++) {
    const threshold = minH + ((maxH - minH) * (i + 0.5)) / count;
    const isIndexLine = i % 4 === 2;
    const segments = [];

    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const idx0 = r * (GRID_COLS + 1) + c;
        const v0 = field[idx0];
        const v1 = field[idx0 + 1];
        const v2 = field[idx0 + GRID_COLS + 2];
        const v3 = field[idx0 + GRID_COLS + 1];

        let mask = 0;
        if (v0 >= threshold) mask |= 8;
        if (v1 >= threshold) mask |= 4;
        if (v2 >= threshold) mask |= 2;
        if (v3 >= threshold) mask |= 1;

        const pairs = MS_TABLE[mask];
        if (!pairs.length) continue;

        const interp = (a, b) => {
          const d = b - a;
          if (Math.abs(d) < 1e-6) return 0.5;
          return Math.max(0, Math.min(1, (threshold - a) / d));
        };

        const edgePoint = (edge) => {
          if (edge === 0) return [(c + interp(v0, v1)) / GRID_COLS, r / GRID_ROWS];
          if (edge === 1) return [(c + 1) / GRID_COLS, (r + interp(v1, v2)) / GRID_ROWS];
          if (edge === 2) return [(c + interp(v3, v2)) / GRID_COLS, (r + 1) / GRID_ROWS];
          return [c / GRID_COLS, (r + interp(v0, v3)) / GRID_ROWS];
        };

        for (let p = 0; p < pairs.length; p++) {
          const [eA, eB] = pairs[p];
          const ptA = edgePoint(eA);
          const ptB = edgePoint(eB);
          segments.push(ptA[0], ptA[1], ptB[0], ptB[1]);
        }
      }
    }

    levels.push({
      threshold,
      isIndexLine,
      segments: new Float32Array(segments),
    });
  }

  return levels;
}

const ELEV_MARKERS = [
  { u: 0.21, v: 0.36, label: '+3120m', color: 'rgba(212, 163, 90, 0.42)' },
  { u: 0.81, v: 0.36, label: '+1840m', color: 'rgba(76, 183, 130, 0.42)' },
  { u: 0.67, v: 0.62, label: '-640m',  color: 'rgba(96, 165, 250, 0.36)' },
];

export function initHeroCanvas() {
  const canvas = document.getElementById('heroCanvas');
  const hero = document.getElementById('heroSection');
  if (!canvas || !hero) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cursorHud = document.getElementById('heroCursorHud');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const levels = buildContourGeometry();

  let width = 0;
  let height = 0;
  let dpr = 1;
  let isVisible = true;
  let rafId = 0;

  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;

  function resize() {
    const rect = hero.getBoundingClientRect();
    width = Math.max(320, Math.round(rect.width));
    height = Math.max(420, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    drawFrame();
  }

  function drawGraticule(ox, oy) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
    ctx.lineWidth = 1;

    // 模拟 Albers 圆锥投影的微弧纬线与缓收经线
    const latCount = 6;
    for (let i = 1; i < latCount; i++) {
      const yBase = (height * i) / latCount + oy * 0.35;
      const arch = Math.min(height * 0.045, 34);
      ctx.beginPath();
      ctx.moveTo(-24, yBase + arch);
      ctx.quadraticCurveTo(width * 0.5 + ox * 0.35, yBase - arch, width + 24, yBase + arch);
      ctx.stroke();
    }

    const lonCount = 8;
    for (let i = 1; i < lonCount; i++) {
      const ratio = i / lonCount - 0.5;
      const topX = width * (0.5 + ratio * 0.86) + ox * 0.35;
      const botX = width * (0.5 + ratio * 1.12) + ox * 0.35;
      ctx.beginPath();
      ctx.moveTo(topX, -12);
      ctx.lineTo(botX, height + 12);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawFrame() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const ox = currentX;
    const oy = currentY;

    drawGraticule(ox, oy);

    // 绘制等高线（首曲线淡灰，计曲线分左右暖金/玉翠渐变）
    const padX = width * 0.04;
    const padY = height * 0.04;
    const drawW = width + padX * 2;
    const drawH = height + padY * 2;

    const indexGrad = ctx.createLinearGradient(0, 0, width, 0);
    indexGrad.addColorStop(0.0, 'rgba(212, 163, 90, 0.22)');
    indexGrad.addColorStop(0.46, 'rgba(237, 237, 239, 0.14)');
    indexGrad.addColorStop(0.62, 'rgba(96, 165, 250, 0.16)');
    indexGrad.addColorStop(1.0, 'rgba(76, 183, 130, 0.22)');

    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      const seg = lv.segments;
      ctx.beginPath();
      for (let j = 0; j < seg.length; j += 4) {
        const x1 = seg[j] * drawW - padX + ox;
        const y1 = seg[j + 1] * drawH - padY + oy;
        const x2 = seg[j + 2] * drawW - padX + ox;
        const y2 = seg[j + 3] * drawH - padY + oy;
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }

      if (lv.isIndexLine) {
        ctx.strokeStyle = indexGrad;
        ctx.lineWidth = 1.2;
      } else {
        ctx.strokeStyle = 'rgba(237, 237, 239, 0.068)';
        ctx.lineWidth = 0.9;
      }
      ctx.stroke();
    }

    // 极低调的高程测点标注（仅宽屏渲染，避免小屏杂乱）
    if (width >= 760) {
      ctx.save();
      ctx.font = '10px "JetBrains Mono", Consolas, monospace';
      for (const mk of ELEV_MARKERS) {
        const mx = mk.u * drawW - padX + ox;
        const my = mk.v * drawH - padY + oy;
        ctx.fillStyle = mk.color;
        ctx.beginPath();
        ctx.arc(mx, my, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText(mk.label, mx + 7, my + 3);
      }
      ctx.restore();
    }
  }

  function tick() {
    rafId = 0;
    if (!isVisible) return;

    const dx = targetX - currentX;
    const dy = targetY - currentY;
    if (Math.abs(dx) < 0.06 && Math.abs(dy) < 0.06) {
      currentX = targetX;
      currentY = targetY;
      drawFrame();
      return;
    }

    currentX += dx * 0.1;
    currentY += dy * 0.1;
    drawFrame();
    rafId = requestAnimationFrame(tick);
  }

  function scheduleTick() {
    if (reduceMotion || !isVisible || rafId) return;
    rafId = requestAnimationFrame(tick);
  }

  if (!reduceMotion) {
    hero.addEventListener('pointermove', (e) => {
      const rect = hero.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

      targetX = (0.5 - nx) * 18;
      targetY = (0.5 - ny) * 12;
      scheduleTick();

      if (cursorHud) {
        const lon = (73 + nx * 62).toFixed(2);
        const lat = (54 - ny * 36).toFixed(2);
        cursorHud.textContent = `CURSOR ${lon}°E · ${lat}°N`;
      }
    }, { passive: true });

    hero.addEventListener('pointerleave', () => {
      targetX = 0;
      targetY = 0;
      scheduleTick();
      if (cursorHud) {
        cursorHud.textContent = 'CURSOR 105.00°E · 35.00°N';
      }
    });
  }

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      isVisible = Boolean(entries[0] && entries[0].isIntersecting);
      if (isVisible) scheduleTick();
    }, { threshold: 0.02 });
    io.observe(hero);
  }

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 120);
  });

  resize();
}
