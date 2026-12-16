'use strict';

// 高质量矢量丝带构建器
// 支持两种模式：
// 1) nonOverlapping = false（用于发光国界/普通界线）：逐段矩形 + 正半圆端帽 + 折点圆盘，适合发光辉光零断口
// 2) nonOverlapping = true（用于河流）：零像素重叠「中心剖分 + 真圆弧 Round Join」连续渐粗三角带，
//    外弯全真圆弧细分、内弯限幅无缝衔接，彻底消灭折角尖刺与半透明串珠，匹配 ArcGIS Round Join 手感！
// 顶点格式 (stride = 7 floats = 28 bytes): [px, py, nx, ny, uvx, uvy, weight]

// 远景小比例尺河流制图综合：保形拉普拉斯柔化 -> Douglas-Peucker 抽稀 -> 自适应二次贝塞尔弯道圆化
// 严格锁死首尾端点（入海口、汇口、源头零偏移），彻底消除全幅视角下 40K 高频顶点混叠导致的锯齿粗糙感
export function generalizeRiverPolylines(polylines, options = {}) {
  const tol = Math.max(0.15, options.tol ?? 1.5);
  const smoothPasses = Math.max(0, Math.min(5, options.smoothPasses ?? 2));
  const roundAngleDeg = options.roundAngleDeg ?? 16;
  const cosThr = Math.cos((roundAngleDeg * Math.PI) / 180);
  const tol2 = tol * tol;
  const out = new Array(polylines.length);

  for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
    const item = polylines[pIdx];
    const pts = item.pts;
    const ws = item.weights;
    const n = pts.length >> 1;
    if (n <= 3) {
      out[pIdx] = item;
      continue;
    }

    // 1. 保形拉普拉斯柔化（锁死首尾端点）
    let ax = new Float32Array(n);
    let ay = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ax[i] = pts[i * 2];
      ay[i] = pts[i * 2 + 1];
    }
    if (smoothPasses > 0) {
      let bx = new Float32Array(n);
      let by = new Float32Array(n);
      for (let pass = 0; pass < smoothPasses; pass++) {
        bx[0] = ax[0];
        by[0] = ay[0];
        bx[n - 1] = ax[n - 1];
        by[n - 1] = ay[n - 1];
        for (let i = 1; i < n - 1; i++) {
          bx[i] = 0.25 * ax[i - 1] + 0.50 * ax[i] + 0.25 * ax[i + 1];
          by[i] = 0.25 * ay[i - 1] + 0.50 * ay[i] + 0.25 * ay[i + 1];
        }
        const tx = ax; ax = bx; bx = tx;
        const ty = ay; ay = by; by = ty;
      }
    }

    // 2. 迭代式 Douglas-Peucker 抽稀（消除亚像素微折齿）
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [0, n - 1];
    while (stack.length) {
      const i1 = stack.pop();
      const i0 = stack.pop();
      if (i1 - i0 <= 1) continue;
      const x0 = ax[i0], y0 = ay[i0];
      const dx = ax[i1] - x0, dy = ay[i1] - y0;
      const seg2 = dx * dx + dy * dy;
      let maxD2 = -1;
      let bestIdx = -1;
      if (seg2 < 1e-10) {
        for (let i = i0 + 1; i < i1; i++) {
          const ex = ax[i] - x0, ey = ay[i] - y0;
          const d2 = ex * ex + ey * ey;
          if (d2 > maxD2) { maxD2 = d2; bestIdx = i; }
        }
      } else {
        const invSeg2 = 1.0 / seg2;
        for (let i = i0 + 1; i < i1; i++) {
          let t = ((ax[i] - x0) * dx + (ay[i] - y0) * dy) * invSeg2;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const ex = ax[i] - (x0 + t * dx);
          const ey = ay[i] - (y0 + t * dy);
          const d2 = ex * ex + ey * ey;
          if (d2 > maxD2) { maxD2 = d2; bestIdx = i; }
        }
      }
      if (maxD2 > tol2 && bestIdx >= 0) {
        keep[bestIdx] = 1;
        stack.push(i0, bestIdx, bestIdx, i1);
      }
    }

    const sx = [];
    const sy = [];
    const sw = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) {
        sx.push(ax[i]);
        sy.push(ay[i]);
        sw.push(ws ? ws[i] : (item.weight ?? 1.0));
      }
    }
    const m = sx.length;
    if (m <= 2) {
      out[pIdx] = {
        pts: new Float32Array([sx[0], sy[0], sx[m - 1], sy[m - 1]]),
        weights: ws ? new Float32Array([sw[0], sw[m - 1]]) : null,
        weight: item.weight,
      };
      continue;
    }

    // 3. 自适应二次贝塞尔弯道圆化（锁死首尾，柔化折角成印刷地图集曲线）
    const ox = [sx[0]];
    const oy = [sy[0]];
    const ow = [sw[0]];
    const cornerCap = tol * 1.45;
    for (let i = 1; i < m - 1; i++) {
      const x0 = sx[i - 1], y0 = sy[i - 1], w0 = sw[i - 1];
      const x1 = sx[i],     y1 = sy[i],     w1 = sw[i];
      const x2 = sx[i + 1], y2 = sy[i + 1], w2 = sw[i + 1];
      const dx1 = x1 - x0, dy1 = y1 - y0;
      const dx2 = x2 - x1, dy2 = y2 - y1;
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 < 1e-4 || l2 < 1e-4) continue;
      const cosA = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
      if (cosA < cosThr) {
        const t1 = Math.min(0.32, cornerCap / l1);
        const t2 = Math.min(0.32, cornerCap / l2);
        const qx0 = x1 - dx1 * t1, qy0 = y1 - dy1 * t1, qw0 = w1 - (w1 - w0) * t1;
        const qx2 = x1 + dx2 * t2, qy2 = y1 + dy2 * t2, qw2 = w1 + (w2 - w1) * t2;
        const qxm = 0.25 * qx0 + 0.50 * x1 + 0.25 * qx2;
        const qym = 0.25 * qy0 + 0.50 * y1 + 0.25 * qy2;
        const qwm = 0.25 * qw0 + 0.50 * w1 + 0.25 * qw2;
        ox.push(qx0, qxm, qx2);
        oy.push(qy0, qym, qy2);
        ow.push(qw0, qwm, qw2);
      } else {
        ox.push(x1);
        oy.push(y1);
        ow.push(w1);
      }
    }
    ox.push(sx[m - 1]);
    oy.push(sy[m - 1]);
    ow.push(sw[m - 1]);

    const outPts = new Float32Array(ox.length * 2);
    const outW = ws ? new Float32Array(ow.length) : null;
    for (let i = 0; i < ox.length; i++) {
      outPts[i * 2] = ox[i];
      outPts[i * 2 + 1] = oy[i];
      if (outW) outW[i] = ow[i];
    }
    out[pIdx] = { pts: outPts, weights: outW, weight: item.weight };
  }
  return out;
}

export function buildRibbonGeometry(polylines, options = {}) {
  const withCaps = options.caps !== false;
  const withJoins = options.joins !== false;
  const nonOverlapping = Boolean(options.nonOverlapping);
  const innerLimit = options.innerLimit ?? 1.25;

  if (nonOverlapping) {
    return _buildSmoothRoundRibbon(polylines, withCaps, innerLimit);
  }
  return _buildSegmentedRibbon(polylines, withCaps, withJoins);
}

function _buildSegmentedRibbon(polylines, withCaps, withJoins) {
  let estVerts = 0;
  for (let i = 0; i < polylines.length; i++) {
    const pts = polylines[i].pts;
    const n = pts.length >> 1;
    if (n < 2) continue;
    estVerts += (n - 1) * 6;
    if (withCaps) estVerts += 12;
    if (withJoins && n > 2) estVerts += (n - 2) * 6;
  }

  const out = new Float32Array(estVerts * 7);
  let ptr = 0;

  function pushVert(px, py, nx, ny, ux, uy, w) {
    out[ptr++] = px;
    out[ptr++] = py;
    out[ptr++] = nx;
    out[ptr++] = ny;
    out[ptr++] = ux;
    out[ptr++] = uy;
    out[ptr++] = w;
  }

  function pushRoundDisc(px, py, tx, ty, w) {
    const nx = -ty, ny = tx;
    pushVert(px, py, nx, ny, 0.0, 1.0, w);
    pushVert(px, py, -nx, -ny, 0.0, -1.0, w);
    pushVert(px, py, nx + tx, ny + ty, -1.0, 1.0, w);
    pushVert(px, py, -nx, -ny, 0.0, -1.0, w);
    pushVert(px, py, -nx + tx, -ny + ty, -1.0, -1.0, w);
    pushVert(px, py, nx + tx, ny + ty, -1.0, 1.0, w);
  }

  for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
    const item = polylines[pIdx];
    const pts = item.pts;
    const ws = item.weights || null;
    const constW = item.weight ?? 1.0;
    const n = pts.length >> 1;
    if (n < 2) continue;

    let accDist = 0.0;
    for (let i = 0; i < n - 1; i++) {
      const x0 = pts[i * 2],     y0 = pts[i * 2 + 1];
      const x1 = pts[i * 2 + 2], y1 = pts[i * 2 + 3];
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const tx = dx / len, ty = dy / len;
      const nx = -ty, ny = tx;
      // 当未显式传入逐点 weights（即国界/省界/府界/县界/经纬网）时，将沿折线累计长度写入 weight 通道供虚线/点划线着色器平滑采样
      const d0 = accDist;
      const d1 = accDist + len;
      accDist = d1;
      const w0 = ws ? ws[i] : d0;
      const w1 = ws ? ws[i + 1] : d1;

      pushVert(x0, y0,  nx,  ny, 0.0,  1.0, w0);
      pushVert(x0, y0, -nx, -ny, 0.0, -1.0, w0);
      pushVert(x1, y1,  nx,  ny, 0.0,  1.0, w1);

      pushVert(x0, y0, -nx, -ny, 0.0, -1.0, w0);
      pushVert(x1, y1, -nx, -ny, 0.0, -1.0, w1);
      pushVert(x1, y1,  nx,  ny, 0.0,  1.0, w1);

      if (withCaps && i === 0) {
        pushRoundDisc(x0, y0, -tx, -ty, w0);
      }
      if (i === n - 2) {
        if (withCaps) pushRoundDisc(x1, y1, tx, ty, w1);
      } else if (withJoins) {
        pushRoundDisc(x1, y1, tx, ty, w1);
      }
    }
  }

  return {
    data: out.subarray(0, ptr),
    vertexCount: ptr / 7,
  };
}

function _buildSmoothRoundRibbon(polylines, withCaps, innerLimit) {
  // 估算初始缓冲区：每段按中心线左右剖分为 4 三角形 (12 顶点)，拐角圆弧按需动态扩容
  let estVerts = 0;
  for (let i = 0; i < polylines.length; i++) {
    const n = polylines[i].pts.length >> 1;
    if (n < 2) continue;
    estVerts += (n - 1) * 12 + Math.max(0, n - 2) * 9 + (withCaps ? 12 : 0);
  }

  let out = new Float32Array(Math.max(512, estVerts) * 7);
  let ptr = 0;

  function ensureCap(extraVerts) {
    const need = ptr + extraVerts * 7;
    if (need <= out.length) return;
    const grown = new Float32Array(Math.max(out.length * 2, need + 8192));
    grown.set(out);
    out = grown;
  }

  function pushVert(px, py, nx, ny, ux, uy, w) {
    out[ptr++] = px;
    out[ptr++] = py;
    out[ptr++] = nx;
    out[ptr++] = ny;
    out[ptr++] = ux;
    out[ptr++] = uy;
    out[ptr++] = w;
  }

  function pushHalfCap(px, py, tx, ty, w) {
    const nx = -ty, ny = tx;
    pushVert(px, py,  nx,  ny,  0.0,  1.0, w);
    pushVert(px, py, -nx, -ny,  0.0, -1.0, w);
    pushVert(px, py,  nx + tx,  ny + ty, -1.0,  1.0, w);
    pushVert(px, py, -nx, -ny,  0.0, -1.0, w);
    pushVert(px, py, -nx + tx, -ny + ty, -1.0, -1.0, w);
    pushVert(px, py,  nx + tx,  ny + ty, -1.0,  1.0, w);
  }

  // 外弯真圆弧扇面：以中心点 (px, py) 为圆心，从法向 (n0x, n0y) 顺圆弧平滑扫到 (n1x, n1y)
  // 与前后段严格共半径边，100% 零像素重叠、外缘完全圆润！
  function pushArcFan(px, py, n0x, n0y, n1x, n1y, uvSign, w) {
    const a0 = Math.atan2(n0y, n0x);
    let a1 = Math.atan2(n1y, n1x);
    let da = a1 - a0;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    const absA = Math.abs(da);
    if (absA < 1e-3) return;
    // 每 ~18° 一段圆弧，最少 2 段，最多 10 段，拐角丝般顺滑
    const steps = Math.max(2, Math.min(10, Math.ceil(absA / 0.32)));
    ensureCap(steps * 3);
    let prevX = n0x, prevY = n0y;
    for (let s = 1; s <= steps; s++) {
      const ang = a0 + (da * s) / steps;
      const curX = (s === steps) ? n1x : Math.cos(ang);
      const curY = (s === steps) ? n1y : Math.sin(ang);
      pushVert(px, py, 0.0, 0.0, 0.0, 0.0, w);
      pushVert(px, py, prevX, prevY, 0.0, uvSign, w);
      pushVert(px, py, curX, curY, 0.0, uvSign, w);
      prevX = curX;
      prevY = curY;
    }
  }

  const cx = [], cy = [], cw = [];
  const segTx = [], segTy = [], segNx = [], segNy = [];

  for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
    const item = polylines[pIdx];
    const pts = item.pts;
    const ws = item.weights || null;
    const constW = item.weight ?? 1.0;
    const rawN = pts.length >> 1;
    if (rawN < 2) continue;

    // 1. 过滤极近重合邻点
    cx.length = 0; cy.length = 0; cw.length = 0;
    cx.push(pts[0]); cy.push(pts[1]); cw.push(ws ? ws[0] : constW);
    for (let i = 1; i < rawN; i++) {
      const x = pts[i * 2], y = pts[i * 2 + 1];
      const lx = cx[cx.length - 1], ly = cy[cy.length - 1];
      if (Math.hypot(x - lx, y - ly) < 1e-4) continue;
      cx.push(x); cy.push(y); cw.push(ws ? ws[i] : constW);
    }
    const m = cx.length;
    if (m < 2) continue;

    // 2. 预计算每段切向与法向
    segTx.length = m - 1; segTy.length = m - 1;
    segNx.length = m - 1; segNy.length = m - 1;
    for (let e = 0; e < m - 1; e++) {
      const dx = cx[e + 1] - cx[e], dy = cy[e + 1] - cy[e];
      const inv = 1.0 / Math.hypot(dx, dy);
      const tx = dx * inv, ty = dy * inv;
      segTx[e] = tx; segTy[e] = ty;
      segNx[e] = -ty; segNy[e] = tx;
    }

    ensureCap((m - 1) * 12 + (withCaps ? 12 : 0));

    if (withCaps) {
      pushHalfCap(cx[0], cy[0], -segTx[0], -segTy[0], cw[0]);
    }

    let pLx = segNx[0], pLy = segNy[0];
    let pRx = -segNx[0], pRy = -segNy[0];

    for (let e = 0; e < m - 1; e++) {
      const x0 = cx[e], y0 = cy[e], w0 = cw[e];
      const x1 = cx[e + 1], y1 = cy[e + 1], w1 = cw[e + 1];

      let eLx = segNx[e], eLy = segNy[e];
      let eRx = -segNx[e], eRy = -segNy[e];
      let nextPLx = eLx, nextPLy = eLy;
      let nextPRx = eRx, nextPRy = eRy;
      let arcMode = 0; // 0=平滑共点, 1=右侧(-N)外弯圆弧, 2=左侧(+N)外弯圆弧

      if (e < m - 2) {
        const n0x = segNx[e], n0y = segNy[e];
        const n1x = segNx[e + 1], n1y = segNy[e + 1];
        const dotN = Math.max(-1.0, Math.min(1.0, n0x * n1x + n0y * n1y));
        const mx = n0x + n1x, my = n0y + n1y;
        const mLen = Math.hypot(mx, my);

        if (dotN > 0.996 && mLen > 1e-4) {
          // 极平缓转角 (< 5°)：直接共享中线法向，零额外顶点
          const umx = mx / mLen, umy = my / mLen;
          eLx = umx; eLy = umy;
          eRx = -umx; eRy = -umy;
          nextPLx = eLx; nextPLy = eLy;
          nextPRx = eRx; nextPRy = eRy;
        } else if (mLen > 1e-4) {
          // 任何可见转角：外弯严格走真圆弧 Round Join，绝不产生任何 Miter 尖角！
          const umx = mx / mLen, umy = my / mLen;
          const dotNM = Math.max(0.2, umx * n0x + umy * n0y);
          const inScale = Math.min(1.0 / dotNM, innerLimit);
          const cross = segTx[e] * segTy[e + 1] - segTy[e] * segTx[e + 1];

          if (cross > 0) {
            // 弯向 +N：左侧(+N)为内弯共享限幅点，右侧(-N)为外弯真圆弧
            eLx = umx * inScale; eLy = umy * inScale;
            eRx = -n0x;          eRy = -n0y;
            nextPLx = eLx;       nextPLy = eLy;
            nextPRx = -n1x;      nextPRy = -n1y;
            arcMode = 1;
          } else {
            // 弯向 -N：右侧(-N)为内弯共享限幅点，左侧(+N)为外弯真圆弧
            eRx = -umx * inScale; eRy = -umy * inScale;
            eLx = n0x;            eLy = n0y;
            nextPRx = eRx;        nextPRy = eRy;
            nextPLx = n1x;        nextPLy = n1y;
            arcMode = 2;
          }
        } else {
          // 180° 极端折返：用半圆扇面平滑兜底
          nextPLx = n1x;  nextPLy = n1y;
          nextPRx = -n1x; nextPRy = -n1y;
          arcMode = 1;
        }
      }

      // 沿河道中轴线左右剖分输出 4 个三角形（严格共享中轴边，与外弯圆弧扇面严丝合缝、零重叠！）
      ensureCap(12);
      // 左半带 (pL, center0, eL, center1)
      pushVert(x0, y0, pLx, pLy, 0.0, 1.0, w0);
      pushVert(x0, y0, 0.0, 0.0, 0.0, 0.0, w0);
      pushVert(x1, y1, eLx, eLy, 0.0, 1.0, w1);

      pushVert(x0, y0, 0.0, 0.0, 0.0, 0.0, w0);
      pushVert(x1, y1, 0.0, 0.0, 0.0, 0.0, w1);
      pushVert(x1, y1, eLx, eLy, 0.0, 1.0, w1);

      // 右半带 (center0, pR, center1, eR)
      pushVert(x0, y0, 0.0, 0.0, 0.0,  0.0, w0);
      pushVert(x0, y0, pRx, pRy, 0.0, -1.0, w0);
      pushVert(x1, y1, 0.0, 0.0, 0.0,  0.0, w1);

      pushVert(x0, y0, pRx, pRy, 0.0, -1.0, w0);
      pushVert(x1, y1, eRx, eRy, 0.0, -1.0, w1);
      pushVert(x1, y1, 0.0, 0.0, 0.0,  0.0, w1);

      // 输出外弯真圆弧 Round Join 扇面
      if (arcMode === 1) {
        pushArcFan(x1, y1, eRx, eRy, nextPRx, nextPRy, -1.0, w1);
      } else if (arcMode === 2) {
        pushArcFan(x1, y1, eLx, eLy, nextPLx, nextPLy, 1.0, w1);
      }

      pLx = nextPLx; pLy = nextPLy;
      pRx = nextPRx; pRy = nextPRy;
    }

    if (withCaps) {
      pushHalfCap(cx[m - 1], cy[m - 1], segTx[m - 2], segTy[m - 2], cw[m - 1]);
    }
  }

  return {
    data: out.subarray(0, ptr),
    vertexCount: ptr / 7,
  };
}
