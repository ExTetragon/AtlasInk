'use strict';

// 独立历史 GIS 地图编辑器 · WebGL2 多级金字塔瓦片流式引擎 (Tile Atlas + Page Table + LRU)
// 支持 8K / 16K / 32K / 40K+ 超清光追山影 (mode='relief') 与彩色精细底图 (mode='basemap') 双形态
// 显存恒定极低 (R8 仅 16MB / RGBA8 仅 64MB)，支持全球 wrapX 360° 无缝循环与常驻 overview 零黑屏兜底

function decodePresentHex(hexStr, total) {
  const arr = new Uint8Array(total);
  if (!hexStr) {
    arr.fill(1);
    return arr;
  }
  let idx = 0;
  for (let i = 0; i < hexStr.length && idx < total; i++) {
    const v = parseInt(hexStr[i], 16) || 0;
    for (let b = 3; b >= 0 && idx < total; b--) {
      arr[idx++] = (v >> b) & 1;
    }
  }
  return arr;
}

export class TilePyramidLayer {
  constructor(gl, { atlasGrid = 8, maxConcurrent = 8, onUpdate = () => {} } = {}) {
    this.gl = gl;
    this.atlasGrid = atlasGrid;        // 8x8 = 64 个 512x512 槽位 (4096x4096 图集)
    this.maxSlots = atlasGrid * atlasGrid;
    this.maxConcurrent = maxConcurrent;
    this.onUpdate = onUpdate;

    this.meta = null;
    this.baseUrl = '';
    this.ready = false;
    this.mode = 'relief';
    this.tileSize = 512;
    this.innerSize = 508;
    this.pad = 2;
    this.atlasSize = atlasGrid * 512;

    this.atlasTex = null;
    this.overviewTex = null;
    this.pageTableTex = null;
    this.ptWidth = 1;
    this.ptHeight = 1;
    this.ptData = null;

    this.presentByZ = [];
    this.slots = [];             // [{key, x, y, lastFrame}]
    this.keyToSlot = new Map();  // "z/x/y" -> slotIndex
    this.inFlight = new Set();   // 正在下载中的 key
    this.pendingQueue = [];      // 待下载队列
    this.activeCount = 0;
    this.frameSeq = 0;
    this.loadToken = 0;

    // 当前帧状态
    this.activeZ = 0;
    this.useOverviewOnly = true;
    this.lastPtSig = '';
    this.lastUploadedZ = -1;
  }

  dispose() {
    this.loadToken++;
    const gl = this.gl;
    if (this.atlasTex) { gl.deleteTexture(this.atlasTex); this.atlasTex = null; }
    if (this.overviewTex) { gl.deleteTexture(this.overviewTex); this.overviewTex = null; }
    if (this.pageTableTex) { gl.deleteTexture(this.pageTableTex); this.pageTableTex = null; }
    this.meta = null;
    this.ready = false;
    this.slots = [];
    this.keyToSlot.clear();
    this.inFlight.clear();
    this.pendingQueue.length = 0;
    this.activeCount = 0;
    this.lastPtSig = '';
  }

  async load(layerBaseUrl, manifestUrl) {
    this.dispose();
    const myToken = ++this.loadToken;
    const resp = await fetch(manifestUrl);
    if (!resp.ok) throw new Error(`瓦片清单加载失败: ${manifestUrl}`);
    const meta = await resp.json();
    if (myToken !== this.loadToken) return null;

    this.meta = meta;
    this.baseUrl = layerBaseUrl.replace(/\/+$/, '');
    this.mode = meta.mode || 'relief';
    this.tileSize = meta.tileSize || 512;
    this.innerSize = meta.innerSize || 508;
    this.pad = meta.pad ?? 2;
    this.atlasSize = this.atlasGrid * this.tileSize;

    // 解码每层存在性位图（跳过纯海空块，避免无意义的 404 请求）
    this.presentByZ = meta.levels.map((lv) => decodePresentHex(lv.presentHex, lv.cols * lv.rows));

    const gl = this.gl;
    const isRelief = this.mode === 'relief';
    const ifmt = isRelief ? gl.R8 : gl.RGBA8;
    const fmt = isRelief ? gl.RED : gl.RGBA;

    // 1. 若不使用外部常驻 overview（如 water_sdf 直接复用 16K water_mask），则预加载常驻全局 overview 兜底图
    if (!meta.externalOverview && meta.overview) {
      const ovResp = await fetch(`${this.baseUrl}/${meta.overview}`);
      if (!ovResp.ok) throw new Error(`兜底总览图加载失败: ${meta.overview}`);
      const ovBlob = await ovResp.blob();
      const ovBmp = await createImageBitmap(ovBlob, {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      });
      if (myToken !== this.loadToken) {
        ovBmp.close();
        return null;
      }
      this.overviewTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.overviewTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, meta.wrapX ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, fmt, gl.UNSIGNED_BYTE, ovBmp);
      gl.generateMipmap(gl.TEXTURE_2D);
      ovBmp.close();
    } else {
      this.overviewTex = null;
    }

    // 2. 创建固定尺寸 GPU 瓦片图集 (8x8 槽位，R8=16MB / RGBA8=64MB)
    this.atlasTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, this.atlasSize, this.atlasSize, 0, fmt, gl.UNSIGNED_BYTE, null);

    // 3. 创建页表纹理（按顶层网格最大行列创建，40K 仅 81x38 ≈ 12 KB）
    const topLv = meta.levels[meta.maxLevel];
    this.ptWidth = Math.max(1, topLv.cols);
    this.ptHeight = Math.max(1, topLv.rows);
    this.ptData = new Uint8Array(this.ptWidth * this.ptHeight * 4);
    this.pageTableTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.pageTableTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.ptWidth, this.ptHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.ptData);

    // 初始化槽位池
    this.slots = new Array(this.maxSlots);
    for (let i = 0; i < this.maxSlots; i++) {
      this.slots[i] = {
        key: null,
        x: i % this.atlasGrid,
        y: Math.floor(i / this.atlasGrid),
        lastFrame: -1,
      };
    }
    this.keyToSlot.clear();
    this.ready = true;
    this.onUpdate();
    return meta;
  }

  // 根据当前相机视野选择最匹配层级，更新页表并按需异步流式调度可见瓦片
  prepareFrame(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX) {
    if (!this.ready || !this.meta) return;
    this.frameSeq++;
    const meta = this.meta;

    // 当前整个世界宽度在屏幕物理像素上的跨度
    const screenWorldW = mapW * zoom;
    const ovW = (meta.overviewSize && meta.overviewSize[0]) || 1024;
    const ovRatio = this.mode === 'water_sdf' ? 0.90 : 1.06;
    if (screenWorldW <= ovW * ovRatio) {
      // 远景模式：常驻 overview 纹理（如 16K water_mask）分辨率已够用，零瓦片请求直接绘制！
      this.useOverviewOnly = true;
      this.activeZ = 0;
      this.pendingQueue.length = 0;
      return;
    }

    // 选取满足 width >= screenWorldW * 0.90 的最低金字塔层级（既锋利又不浪费带宽）
    const minActiveZ = meta.minActiveLevel ?? 0;
    let targetZ = meta.maxLevel;
    for (let z = minActiveZ; z <= meta.maxLevel; z++) {
      if (meta.levels[z].width >= screenWorldW * 0.90) {
        targetZ = z;
        break;
      }
    }
    this.useOverviewOnly = false;
    this.activeZ = targetZ;

    const lv = meta.levels[targetZ];
    const pres = this.presentByZ[targetZ];
    const halfWMap = (viewW * 0.5) / Math.max(zoom, 1e-4);
    const halfHMap = (viewH * 0.5) / Math.max(zoom, 1e-4);

    // 计算当前视口在目标层级上的像素范围（加半块瓦片预读边距，拖动丝滑）
    const u0 = (camX - halfWMap) / mapW;
    const u1 = (camX + halfWMap) / mapW;
    const v0 = Math.max(0, (camY - halfHMap) / mapH);
    const v1 = Math.min(1, (camY + halfHMap) / mapH);

    const tyMin = Math.max(0, Math.floor((v0 * lv.height) / this.innerSize) - 1);
    const tyMax = Math.min(lv.rows - 1, Math.floor((v1 * lv.height) / this.innerSize) + 1);

    // 收集 X 方向可见列（加 ±1 预读环，支持 wrapX 跨 ±180° 边界，杜绝拖动/缩放边缘漏帧）
    const txRawMin = Math.floor((u0 * lv.width) / this.innerSize) - 1;
    const txRawMax = Math.floor((u1 * lv.width) / this.innerSize) + 1;
    const txSet = new Set();
    if (wrapX) {
      if (txRawMax - txRawMin + 1 >= lv.cols) {
        for (let tx = 0; tx < lv.cols; tx++) txSet.add(tx);
      } else {
        for (let raw = txRawMin; raw <= txRawMax; raw++) {
          txSet.add(((raw % lv.cols) + lv.cols) % lv.cols);
        }
      }
    } else {
      for (let raw = Math.max(0, txRawMin); raw <= Math.min(lv.cols - 1, txRawMax); raw++) {
        txSet.add(raw);
      }
    }

    const centerU = wrapX ? (((camX / mapW) % 1) + 1) % 1 : Math.max(0, Math.min(1, camX / mapW));
    const centerV = Math.max(0, Math.min(1, camY / mapH));
    const cxTile = (centerU * lv.width) / this.innerSize;
    const cyTile = (centerV * lv.height) / this.innerSize;

    // 刷新页表：一旦层级切换，先把整张页表清为 254 (overview 兜底)，彻底杜绝旧层级槽位残留错位！
    const pt = this.ptData;
    if (this.lastUploadedZ !== targetZ) {
      for (let i = 0; i < pt.length; i += 4) {
        pt[i] = 254;
        pt[i + 1] = 0;
        pt[i + 2] = targetZ;
        pt[i + 3] = 255;
      }
      this.lastPtSig = '';
      this.lastUploadedZ = targetZ;
    }
    const needed = [];
    let sigParts = `${targetZ}:`;

    for (let ty = tyMin; ty <= tyMax; ty++) {
      for (const tx of txSet) {
        const idx = ty * lv.cols + tx;
        const pOff = (ty * this.ptWidth + tx) * 4;
        if (!pres[idx]) {
          // water_sdf 模式下纯海/纯陆跳过块标 254 无缝回落常驻 16K water_mask；relief 模式标 255 直接返平地常量
          pt[pOff] = this.mode === 'water_sdf' ? 254 : 255;
          pt[pOff + 1] = 0;
          pt[pOff + 2] = targetZ;
          pt[pOff + 3] = 255;
          continue;
        }
        const key = `${targetZ}/${tx}/${ty}`;
        const slotIdx = this.keyToSlot.get(key);
        if (slotIdx !== undefined) {
          const sl = this.slots[slotIdx];
          sl.lastFrame = this.frameSeq;
          pt[pOff] = sl.x;
          pt[pOff + 1] = sl.y;
          pt[pOff + 2] = targetZ;
          pt[pOff + 3] = 255;
          sigParts += `${tx},${ty}=${slotIdx};`;
        } else {
          // 254 = 下载中，无缝使用常驻 overview 兜底
          pt[pOff] = 254;
          pt[pOff + 1] = 0;
          pt[pOff + 2] = targetZ;
          pt[pOff + 3] = 255;
          let dx = Math.abs(tx + 0.5 - cxTile);
          if (wrapX) dx = Math.min(dx, lv.cols - dx);
          const dy = Math.abs(ty + 0.5 - cyTile);
          needed.push({ z: targetZ, tx, ty, key, dist2: dx * dx + dy * dy });
          sigParts += `${tx},${ty}=-;`;
        }
      }
    }

    // 仅当页表变化时才上传（先显式切到 TEXTURE0 再绑定，绝不污染高位槽位！）
    if (sigParts !== this.lastPtSig) {
      this.lastPtSig = sigParts;
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.pageTableTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.ptWidth, this.ptHeight, gl.RGBA, gl.UNSIGNED_BYTE, pt);
    }

    // 覆盖待加载队列：只加载当前视口真正需要的瓦片，按距屏幕中心近到远优先出图
    needed.sort((a, b) => a.dist2 - b.dist2);
    this.pendingQueue = needed.filter((it) => !this.inFlight.has(it.key));
    this._pumpQueue();
  }

  _pumpQueue() {
    while (this.activeCount < this.maxConcurrent && this.pendingQueue.length > 0) {
      const job = this.pendingQueue.shift();
      if (!job || this.keyToSlot.has(job.key) || this.inFlight.has(job.key)) continue;
      this.inFlight.add(job.key);
      this.activeCount++;
      this._fetchTile(job);
    }
  }

  async _fetchTile(job) {
    const myToken = this.loadToken;
    const ext = this.meta?.format || 'png';
    const tag = this.meta?.buildTag ? `?v=${encodeURIComponent(this.meta.buildTag)}` : '';
    const url = `${this.baseUrl}/${job.z}/${job.tx}_${job.ty}.${ext}${tag}`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const bmp = await createImageBitmap(blob, {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      });
      if (myToken !== this.loadToken || !this.atlasTex) {
        bmp.close();
        return;
      }
      this._uploadTileToAtlas(job.key, bmp);
      bmp.close();
      this.lastPtSig = ''; // 强制下帧刷新页表指向新槽位
      this.onUpdate();
    } catch {
      // 忽略瞬时取消/越界异常，保持 overview 兜底不断流
    } finally {
      this.inFlight.delete(job.key);
      this.activeCount--;
      this._pumpQueue();
    }
  }

  _allocLruSlot() {
    let bestIdx = 0;
    let oldest = Infinity;
    for (let i = 0; i < this.maxSlots; i++) {
      const sl = this.slots[i];
      if (sl.key === null) return i;
      if (sl.lastFrame < oldest) {
        oldest = sl.lastFrame;
        bestIdx = i;
      }
    }
    const victim = this.slots[bestIdx];
    if (victim.key !== null) {
      this.keyToSlot.delete(victim.key);
      victim.key = null;
    }
    return bestIdx;
  }

  _uploadTileToAtlas(key, bmp) {
    const slotIdx = this._allocLruSlot();
    const sl = this.slots[slotIdx];
    sl.key = key;
    sl.lastFrame = this.frameSeq;
    this.keyToSlot.set(key, slotIdx);

    const gl = this.gl;
    const isRelief = this.mode === 'relief';
    const fmt = isRelief ? gl.RED : gl.RGBA;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      sl.x * this.tileSize,
      sl.y * this.tileSize,
      fmt,
      gl.UNSIGNED_BYTE,
      bmp
    );
  }

  // 计算当前视口/目标区域在激活层级下的实际瓦片加载状态（供高清导出严格核验，绝不静默出糊图）
  inspectFrameCoverage(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX) {
    if (!this.ready || !this.meta) {
      return { ready: true, useOverviewOnly: true, total: 0, loaded: 0, missing: 0, activeZ: 0 };
    }
    this.prepareFrame(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX);
    if (this.useOverviewOnly) {
      return { ready: true, useOverviewOnly: true, total: 0, loaded: 0, missing: 0, activeZ: 0 };
    }
    const lv = this.meta.levels[this.activeZ];
    const pres = this.presentByZ[this.activeZ];
    const halfWMap = (viewW * 0.5) / Math.max(zoom, 1e-4);
    const halfHMap = (viewH * 0.5) / Math.max(zoom, 1e-4);
    const u0 = (camX - halfWMap) / mapW;
    const u1 = (camX + halfWMap) / mapW;
    const v0 = Math.max(0, (camY - halfHMap) / mapH);
    const v1 = Math.min(1, (camY + halfHMap) / mapH);
    // 严格校验真正落在导出框内的瓦片（不含框外预读环）
    const tyMin = Math.max(0, Math.floor((v0 * lv.height) / this.innerSize));
    const tyMax = Math.min(lv.rows - 1, Math.floor((v1 * lv.height) / this.innerSize));
    const txRawMin = Math.floor((u0 * lv.width) / this.innerSize);
    const txRawMax = Math.floor((u1 * lv.width) / this.innerSize);
    const txSet = new Set();
    if (wrapX) {
      if (txRawMax - txRawMin + 1 >= lv.cols) {
        for (let tx = 0; tx < lv.cols; tx++) txSet.add(tx);
      } else {
        for (let raw = txRawMin; raw <= txRawMax; raw++) {
          txSet.add(((raw % lv.cols) + lv.cols) % lv.cols);
        }
      }
    } else {
      for (let raw = Math.max(0, txRawMin); raw <= Math.min(lv.cols - 1, txRawMax); raw++) {
        txSet.add(raw);
      }
    }
    let total = 0;
    let loaded = 0;
    for (let ty = tyMin; ty <= tyMax; ty++) {
      for (const tx of txSet) {
        if (!pres[ty * lv.cols + tx]) continue;
        total++;
        const key = `${this.activeZ}/${tx}/${ty}`;
        if (this.keyToSlot.has(key)) loaded++;
      }
    }
    const missing = Math.max(0, total - loaded);
    return {
      ready: missing === 0,
      useOverviewOnly: false,
      total,
      loaded,
      missing,
      activeZ: this.activeZ,
      exceedsAtlasCapacity: total > this.maxSlots,
      maxSlots: this.maxSlots,
    };
  }

  // 供离线全图/框选导出前等待目标层级所有可见瓦片就绪，并返回真实核验结果
  async ensureReadyForFrame(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX, timeoutMs = 8000) {
    let status = this.inspectFrameCoverage(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX);
    if (status.ready || status.exceedsAtlasCapacity) {
      return { ...status, timedOut: false };
    }
    const t0 = performance.now();
    while (!status.ready && performance.now() - t0 < timeoutMs) {
      await new Promise((r) => setTimeout(r, 40));
      status = this.inspectFrameCoverage(camX, camY, zoom, viewW, viewH, mapW, mapH, wrapX);
      if (status.ready) break;
    }
    return { ...status, timedOut: !status.ready };
  }

  getActiveLevelInfo() {
    if (!this.ready || !this.meta) return null;
    const lv = this.meta.levels[this.activeZ] || this.meta.levels[0];
    return {
      active: true,
      useOverviewOnly: this.useOverviewOnly,
      width: lv.width,
      height: lv.height,
      cols: lv.cols,
      rows: lv.rows,
      tileSize: this.tileSize,
      innerSize: this.innerSize,
      pad: this.pad,
      atlasSize: this.atlasSize,
      flatValue: this.meta.flatValue ?? 0.6,
      minRel: this.meta.minRel ?? 0.4,
      maxRel: this.meta.maxRel ?? 1.4,
      nearSpanPackPx: this.meta.nearSpanPackPx ?? 9.6,
      activeZ: this.activeZ,
      resolution: [this.meta.width || this.meta.fullWidth, this.meta.height || this.meta.fullHeight],
    };
  }
}
