'use strict';

import { FULLSCREEN_VS, TERRAIN_FS, RIBBON_VS, RIBBON_FS } from './shaders.js?v=25';
import { DEFAULT_THEME_ID, getTheme, LOOK_DEFAULTS, SHORE_EFFECT_PRESETS } from './themes.js?v=24';
import { buildRibbonGeometry, generalizeRiverPolylines } from './ribbon.js?v=8';
import { TilePyramidLayer } from './tile_pyramid.js?v=4';
import { createBaselineStyle, hexToRgb01, resolveFontFamily } from './style_manager.js?v=13';
import {
  ensureLabelFontLoaded,
  getFontPresetMeta,
  getLabelGlyphSprite,
  kickLabelFontLoad,
  onLabelFontReady,
} from './label_font.js?v=6';

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`Shader 编译失败:\n${info}`);
  }
  return s;
}

function createProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error(`Program 链接失败:\n${info}`);
  }
  return p;
}

function boxBlurSep(src, dst, w, h, rad, wrapX = false) {
  const k = 2 * rad + 1;
  for (let y = 0; y < h; y++) {
    const r = y * w;
    let sum = 0;
    if (wrapX) {
      for (let x = -rad; x <= rad; x++) sum += src[r + ((x % w) + w) % w];
      for (let x = 0; x < w; x++) {
        dst[r + x] = sum / k;
        sum += src[r + ((x + rad + 1) % w)] - src[r + ((x - rad + w) % w)];
      }
    } else {
      for (let x = -rad; x <= rad; x++) sum += src[r + Math.max(0, Math.min(w - 1, x))];
      for (let x = 0; x < w; x++) {
        dst[r + x] = sum / k;
        sum += src[r + Math.min(w - 1, x + rad + 1)] - src[r + Math.max(0, x - rad)];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -rad; y <= rad; y++) sum += dst[Math.max(0, Math.min(h - 1, y)) * w + x];
    for (let y = 0; y < h; y++) {
      src[y * w + x] = sum / k;
      sum += dst[Math.min(h - 1, y + rad + 1) * w + x] - dst[Math.max(0, y - rad) * w + x];
    }
  }
}

export class HistoricalMapRenderer {
  constructor(glCanvas, overlayCanvas) {
    this.glCanvas = glCanvas;
    this.overlayCanvas = overlayCanvas;
    this.ctx2d = overlayCanvas.getContext('2d');

    const gl = glCanvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('浏览器不支持 WebGL2，请使用最新版 Edge / Chrome');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 8192;
    this.maxRenderbufferSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192;
    this.maxViewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [8192, 8192];

    // 相机状态（底图像素坐标）
    this.mapW = 4096;
    this.mapH = 3072;
    this.wrapX = false;
    this.waterMaskSdf = false;
    this.camX = 2048;
    this.camY = 1536;
    this.zoom = 0.35;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._isPanning = false;
    this._springActive = false;
    this._lastOverscrollKey = '';
    this.onOverscrollChange = null;
    this.viewportInsets = { top: 0, right: 0, bottom: 0, left: 0 }; // 顶栏/贴边侧栏安全区（CSS 像素），避免地图北界被顶栏遮挡

    // 主题与三层解耦风格状态 (StyleSpec)
    this.styleSpec = createBaselineStyle(DEFAULT_THEME_ID);
    this.compareStyleSpec = null; // 按住「对比预设原效」按钮时的临时预览风格
    this._exportTempOverrides = null; // 导出时临时勾选的内容覆盖（绝不改主界面状态）
    this._activeTileNdcRect = [-1.0, -1.0, 2.0, 2.0]; // 分块导出时全局暗角映射
    this._exportOverlayCtx = null; // 分块导出时预先算好的全图 2D 标注布局
    this.themeId = DEFAULT_THEME_ID;
    this.tweaks = {};
    this.look = { ...getTheme(this.themeId).look };
    this.textTone = 'auto';
    this.showRivers = true;
    this.riverDetail = 'auto'; // 'auto' | 'major' | 'medium' | 'all'
    this.showLakes = true;
    this.showGraticule = true;
    this.showCities = true;
    this.cityLevel = 'prov'; // 'capital' | 'prov' | 'pref'
    this.showLabels = true;
    this.hideCountries = false; // true = 无国家纯自然地理底图模式（全局开关，独立于风格）
    this.labelFontPreset = getTheme(DEFAULT_THEME_ID).defaults?.fontPreset || 'kangxi';
    this.labelFont = resolveFontFamily(this.labelFontPreset);
    this.hoverRegionId = 0;
    this.defaultReliefEngine = 'cycles';

    // 预热默认康熙内府简等内置字库，就绪后自动无闪烁刷新画布
    this._unsubFontReady = onLabelFontReady(() => this.requestRender());
    kickLabelFontLoad(this.labelFontPreset);

    // 底图包数据引用
    this.pack = null;
    this.regionIdData = null; // Uint16Array/Uint32Array(regionW*regionH) 用于 O(1) 像素拾取与距离场计算
    this.regionW = 0;
    this.regionH = 0;
    this._labelRidGrid = null; // 轻量降采样政区网格 (1024xH)，用于毫秒级领土骨架弯曲国名采样
    this.regions = [];
    this.regionById = new Map();
    this.arcs = [];           // [{rL, rR, pts: Float32Array}]
    this.cities = [];
    this.hasBathy = false;
    this.hasBathyRelief = false;
    this.bathyReliefRange = [0.40, 1.40];
    this.texBathyRelief = null;
    this.hasInnerField = false;
    this.hasCyclesRelief = false;
    this.reliefEngine = 'cycles'; // 'tile:<layerId>' | 'cycles' | 'webgl'
    this.basemapLayerId = '';     // '' (关闭) | '<basemapLayerId>'
    this.baseImgMix = 0.85;       // 40K 彩色精细底图陆地显露融合度
    this.cyclesRange = [0.40, 1.40];
    this.texReliefCycles = null;
    this.packBaseUrl = '';
    this.tileLayersMeta = [];     // pack.json 中声明的全部瓦片层列表
    this.reliefPyramid = null;
    this.basemapPyramid = null;
    this.waterPyramid = null;
    this.activeReliefTileId = '';
    this.activeBasemapTileId = '';

    // 当前世界状态
    this.world = null;
    this.countryIdMap = new Map(); // tag -> numericId (1..N)
    this.regionOwnerLut = new Uint8Array(256 * 256 * 4);
    this.countryColorLut = new Uint8Array(256 * 16 * 4);
    this.computedLabels = [];

    // WebGL 资源
    this._initGL();
    this._dirty = true;
    this._raf = 0;
  }

  _initGL() {
    const gl = this.gl;
    this.terrainProg = createProgram(gl, FULLSCREEN_VS, TERRAIN_FS);
    this.ribbonProg = createProgram(gl, RIBBON_VS, RIBBON_FS);
    this.emptyVao = gl.createVertexArray();

    // 缓存 Terrain uniforms
    this.tu = {};
    const tNames = [
      'uRegionId','uRegionOwner','uCountryLut','uHeight','uWaterMask','uBathymetry','uInnerField','uReliefCycles',
      'uRelPyrAtlas','uRelPyrPageTable','uUseRelPyr','uRelPyrOvOnly','uRelPyrDims','uRelPyrTileInfo','uRelPyrFlat',
      'uWaterPyrAtlas','uWaterPyrPageTable','uUseWaterPyr','uWaterPyrOvOnly','uWaterPyrDims','uWaterPyrTileInfo','uWaterPyrNear6k',
      'uBasePyrAtlas','uBasePyrOverview','uBasePyrPageTable','uUseBasePyr','uBasePyrOvOnly','uBasePyrDims','uBasePyrTileInfo','uBaseImgMix',
      'uBathyRelief','uHasBathyRelief','uBathyReliefRange','uOceanRelief',
      'uMap','uView','uCam','uZoom','uPx','uHasBathy','uHasInnerField','uUseCyclesRelief','uCyclesRange','uWrapX','uWaterMaskSdf','uShowWideRivers','uWideRiverStyle','uHideCountries','uHoverRegion','uShowLakes',
      'uWaterColNorth','uWaterCol','uWaterColMid','uWaterColSouth','uShelfCol','uWaterRimCol','uLakeCol','uRiverCore','uCoastCol','uMouthTint','uOccCustomCol',
      'uWaterRimK','uWaterRimSpread','uSeaShelf','uBathyMix','uSeaGrad','uSeaGradShift',
      'uWaterlines','uWaterlineDark','uWaterNoise','uCoastOutDark','uCoastMode','uMouthMode','uRiverAlpha',
      'uOceanMode','uCaspianAsLake','uFlatTerrain','uSeaLandShadow','uOccMode','uOccDensity','uOccAlpha',
      'uLandLift','uLandPaper','uInnerTint','uInnerWide','uReliefWarm','uWarmGuard','uSeaBright',
      'uLandPalette','uFillPattern','uSeaPattern','uTerrainStyle',
      'uHalftone','uMisregister','uInkLine','uCelLitCol','uCelShdCol',
      'uFill','uReliefK','uBaseDim','uCountrySat','uCountryBri',
      'uBright','uBlackLvl','uGamma','uSat','uBump','uCoastSeam','uBalance',
      'uWarmth','uVintage','uVignette','uClarity','uTileNdcRect',
    ];
    for (const n of tNames) this.tu[n] = gl.getUniformLocation(this.terrainProg, n);

    // 缓存 Ribbon uniforms
    this.ru = {};
    for (const n of [
      'uView','uCam','uZoom','uPx','uHalfWidth','uShiftX','uColor','uCoreColor','uHaloColor','uMouthSeaCol','uMouthLakeCol','uAlpha','uMode',
      'uWaterMask','uWaterPyrAtlas','uWaterPyrPageTable','uUseWaterPyr','uWaterPyrOvOnly','uWaterPyrDims','uWaterPyrTileInfo',
      'uMap','uWrapX','uWaterMaskSdf','uMaskRivers','uClipToLand','uShowLakes','uHideInWideRiver','uCaspianAsLake','uDashMode'
    ]) {
      this.ru[n] = gl.getUniformLocation(this.ribbonProg, n);
    }

    // 创建动态 LUT 纹理与 40K 双形态金字塔流式图层
    this.texRegionOwner = this._createLutTex(256, 256, this.regionOwnerLut);
    this.texCountryLut  = this._createLutTex(256, 16,  this.countryColorLut);
    this.texInnerField  = null;
    this.reliefPyramid  = new TilePyramidLayer(gl, { atlasGrid: 8, maxConcurrent: 8, onUpdate: () => this.requestRender() });
    this.basemapPyramid = new TilePyramidLayer(gl, { atlasGrid: 8, maxConcurrent: 8, onUpdate: () => this.requestRender() });
    this.waterPyramid   = new TilePyramidLayer(gl, { atlasGrid: 8, maxConcurrent: 10, onUpdate: () => this.requestRender() });

    // 矢量丝带缓冲集合（5级河流分层 + 远近双几何 LOD：远景制图综合柔化曲线，近景 40K 贴谷原精度）
    this.ribbons = {
      graticuleMajor: null,
      graticuleMinor: null,
      riversL0Far: null,
      riversL0Near: null,
      riversL1aFar: null,
      riversL1aNear: null,
      riversL1b: null,
      riversL2: null,
      riversL3: null,
      borderCountry: null,
      borderProv: null,
      borderPref: null,
      borderCnty: null,
    };
  }

  _createLutTex(w, h, data) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return tex;
  }

  _uploadImageTex(img, { linear = true, mipmap = false, wrapX = false, internalFormat = null, format = null } = {}) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapX ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      linear ? (mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR) : gl.NEAREST
    );
    const ifmt = internalFormat || gl.RGBA8;
    const fmt = format || gl.RGBA;
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, fmt, gl.UNSIGNED_BYTE, img);
    if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
    return tex;
  }

  _uploadRibbonBuffer(geom) {
    const gl = this.gl;
    if (!geom || !geom.vertexCount) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.data, gl.STATIC_DRAW);
    const stride = 7 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 24);
    gl.bindVertexArray(null);
    return { vao, vbo, count: geom.vertexCount };
  }

  _disposeRibbon(buf) {
    if (!buf) return;
    const gl = this.gl;
    gl.deleteVertexArray(buf.vao);
    gl.deleteBuffer(buf.vbo);
  }

  async loadPack(packBaseUrl, onProgress = () => {}) {
    onProgress('读取底图包元信息...');
    const pack = await (await fetch(`${packBaseUrl}/pack.json`)).json();
    this.pack = pack;
    this.packBaseUrl = packBaseUrl;
    this.tileLayersMeta = Array.isArray(pack.tileLayers) ? pack.tileLayers : [];
    if (this.reliefPyramid) this.reliefPyramid.dispose();
    if (this.basemapPyramid) this.basemapPyramid.dispose();
    if (this.waterPyramid) this.waterPyramid.dispose();
    this.activeReliefTileId = '';
    this.activeBasemapTileId = '';
    this.basemapLayerId = '';
    this.mapW = pack.width;
    this.mapH = pack.height;
    this.wrapX = Boolean(pack.wrapX);
    this.waterMaskSdf = Boolean(pack.waterMaskSdf);
    this.hasWideRiverChannel = Boolean(pack.waterMaskWideRiver);
    this._ifCache = null;
    if (this.texInnerField) {
      this.gl.deleteTexture(this.texInnerField);
      this.texInnerField = null;
    }
    this.hasInnerField = false;

    const loadBitmap = async (rel) => {
      const resp = await fetch(`${packBaseUrl}/${rel}`);
      if (!resp.ok) throw new Error(`加载失败: ${rel}`);
      const blob = await resp.blob();
      return await createImageBitmap(blob, {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      });
    };

    onProgress('并行加载地形、光追山影、水深与海底浮雕、政区栅格与矢量河网...');
    const hasCycFile = Boolean(pack.files && pack.files.reliefCycles);
    const hasBathyRelFile = Boolean(pack.files && pack.files.bathymetryRelief);
    const hydroVer = pack.hydroVersion ? `?v=${encodeURIComponent(pack.hydroVersion)}` : '';
    const borderVer = pack.borderVersion ? `?v=${encodeURIComponent(pack.borderVersion)}` : '';
    const [
      bmpRegion, bmpWater, bmpHeight, bmpBathy, bmpCycles, bmpBathyRel,
      regions, cities, borderBuf, riverBuf, gratBuf,
    ] = await Promise.all([
      loadBitmap(`${pack.files.regionId}${borderVer}`),
      loadBitmap(`${pack.files.waterMask}${hydroVer}`),
      loadBitmap(pack.files.height),
      pack.hasBathymetry ? loadBitmap(pack.files.bathymetry) : Promise.resolve(null),
      hasCycFile ? loadBitmap(pack.files.reliefCycles).catch(() => null) : Promise.resolve(null),
      hasBathyRelFile ? loadBitmap(pack.files.bathymetryRelief).catch(() => null) : Promise.resolve(null),
      fetch(`${packBaseUrl}/${pack.files.regions}${borderVer}`).then(r => r.json()),
      fetch(`${packBaseUrl}/${pack.files.cities}`).then(r => r.json()),
      fetch(`${packBaseUrl}/${pack.files.borders}${borderVer}`).then(r => r.arrayBuffer()),
      fetch(`${packBaseUrl}/${pack.files.rivers}${hydroVer}`).then(r => r.arrayBuffer()),
      fetch(`${packBaseUrl}/${pack.files.graticule}`).then(r => r.arrayBuffer()),
    ]);

    onProgress('解码高精度政区 ID 索引...');
    const gl = this.gl;
    const wx = this.wrapX;
    if (this.texRegionId) gl.deleteTexture(this.texRegionId);
    if (this.texWaterMask) gl.deleteTexture(this.texWaterMask);
    if (this.texHeight) gl.deleteTexture(this.texHeight);
    if (this.texBathymetry && this.texBathymetry !== this.texWaterMask) gl.deleteTexture(this.texBathymetry);
    if (this.texReliefCycles && this.texReliefCycles !== this.texHeight) gl.deleteTexture(this.texReliefCycles);
    if (this.texBathyRelief && this.texBathyRelief !== this.texWaterMask) gl.deleteTexture(this.texBathyRelief);
    this.texRegionId = this._uploadImageTex(bmpRegion, { linear: false, wrapX: wx });
    this.texWaterMask = this._uploadImageTex(bmpWater, { linear: true, mipmap: this.waterMaskSdf, wrapX: wx });
    this.texHeight = this._uploadImageTex(bmpHeight, { linear: true, mipmap: true, wrapX: wx });
    this.hasBathy = Boolean(bmpBathy);
    this.texBathymetry = bmpBathy ? this._uploadImageTex(bmpBathy, { linear: true, wrapX: wx }) : this.texWaterMask;
    this.hasCyclesRelief = Boolean(bmpCycles);
    this.texReliefCycles = bmpCycles
      ? this._uploadImageTex(bmpCycles, { linear: true, mipmap: true, wrapX: wx, internalFormat: gl.R8, format: gl.RED })
      : this.texHeight;
    this.hasBathyRelief = Boolean(bmpBathyRel);
    this.texBathyRelief = bmpBathyRel
      ? this._uploadImageTex(bmpBathyRel, { linear: true, mipmap: true, wrapX: wx, internalFormat: gl.R8, format: gl.RED })
      : this.texWaterMask;
    const brm = pack.bathymetryReliefMeta || {};
    this.bathyReliefRange = [brm.minRel ?? 0.40, brm.maxRel ?? 1.40];
    const cm = pack.reliefCyclesMeta || {};
    this.cyclesRange = [cm.minRel ?? 0.40, cm.maxRel ?? 1.40];

    // 分条带读回独立分辨率 regionId 整数数组（支持 16K 无痛解码，避开大 Canvas 面积上限与内存峰值）
    const regW = bmpRegion.width || this.mapW;
    const regH = bmpRegion.height || this.mapH;
    this.regionW = regW;
    this.regionH = regH;
    const total = regW * regH;
    const ridArr = regions.length < 65535 ? new Uint16Array(total) : new Uint32Array(total);
    const STRIP_H = Math.min(regH, 1024);
    const tmpCv = document.createElement('canvas');
    tmpCv.width = regW;
    tmpCv.height = STRIP_H;
    const tctx = tmpCv.getContext('2d', { willReadFrequently: true });
    for (let y0 = 0; y0 < regH; y0 += STRIP_H) {
      const sh = Math.min(STRIP_H, regH - y0);
      tctx.clearRect(0, 0, regW, sh);
      tctx.drawImage(bmpRegion, 0, y0, regW, sh, 0, 0, regW, sh);
      const rgba = tctx.getImageData(0, 0, regW, sh).data;
      const baseOff = y0 * regW;
      const nPx = regW * sh;
      for (let i = 0; i < nPx; i++) {
        const p = i << 2;
        ridArr[baseOff + i] = rgba[p] | (rgba[p + 1] << 8) | (rgba[p + 2] << 16);
      }
    }
    tmpCv.width = 0;
    tmpCv.height = 0;
    this.regionIdData = ridArr;

    // 一次性构建轻量降采样政区网格（~1024px 宽），供弯曲国名领土骨架与最长内切弦毫秒级采样
    {
      const gw = Math.min(1024, regW);
      const gh = Math.max(128, Math.round(gw * (this.mapH / Math.max(1, this.mapW))));
      const gArr = regions.length < 65535 ? new Uint16Array(gw * gh) : new Uint32Array(gw * gh);
      const sxStep = regW / gw;
      const syStep = regH / gh;
      for (let gy = 0; gy < gh; gy++) {
        const sy = Math.min(regH - 1, Math.floor((gy + 0.5) * syStep));
        const srcRow = sy * regW;
        const dstRow = gy * gw;
        for (let gx = 0; gx < gw; gx++) {
          const sx = Math.min(regW - 1, Math.floor((gx + 0.5) * sxStep));
          gArr[dstRow + gx] = ridArr[srcRow + sx];
        }
      }
      this._labelRidGrid = { w: gw, h: gh, data: gArr, cellW: this.mapW / gw, cellH: this.mapH / gh };
    }

    bmpRegion.close(); bmpWater.close(); bmpHeight.close();
    if (bmpBathy) bmpBathy.close();
    if (bmpCycles) bmpCycles.close();
    if (bmpBathyRel) bmpBathyRel.close();

    // 政区元信息与索引
    this.regions = regions;
    this.regionById = new Map(regions.map(r => [r.id, r]));
    this.cities = cities;

    onProgress('解析共享拓扑边界、矢量河网与投影经纬网...');
    this._parseBorders(borderBuf);
    this._parseAndUploadRivers(riverBuf);
    this._parseAndUploadGraticule(gratBuf);

    // 若底图包配置了 40K 流式海岸与历史湖泊 SDF 金字塔，自动挂载清单（远景走 16K 常驻，推近无缝流式切 40K）
    if (pack.waterTileLayer && pack.waterTileLayer.manifest) {
      onProgress('初始化 40K 流式海岸与湖泊瓦片引擎...');
      try {
        await this.waterPyramid.load(
          `${packBaseUrl}/${pack.waterTileLayer.path}`,
          `${packBaseUrl}/${pack.waterTileLayer.manifest}${hydroVer}`
        );
      } catch (e) {
        console.warn('40K 海岸瓦片清单加载失败，回落 16K 常驻掩膜:', e);
      }
    }

    // 若底图包配置了默认多级金字塔光追山影瓦片层（如 40K / 8K 瓦片），自动加载其常驻兜底图
    const defRelTile = pack.defaultReliefTileLayer
      || (this.tileLayersMeta.find((t) => t.mode === 'relief')?.id || '');
    if (defRelTile) {
      onProgress('初始化多级光追瓦片流式引擎...');
      await this.setReliefTileLayer(defRelTile);
      this.reliefEngine = `tile:${defRelTile}`;
    } else if (this.hasCyclesRelief) {
      this.reliefEngine = 'cycles';
    } else {
      this.reliefEngine = 'webgl';
    }
    this.defaultReliefEngine = this.reliefEngine;
    if (this.styleSpec) {
      this.applyStyleSpec(this.styleSpec);
    }

    // 居中相机（默认聚焦中国与东亚核心视野）
    this.resetCamera();
    onProgress('底图包就绪');
    return pack;
  }

  async setReliefTileLayer(layerId) {
    if (!layerId) {
      this.activeReliefTileId = '';
      if (this.reliefPyramid) this.reliefPyramid.dispose();
      this.requestRender();
      return null;
    }
    const entry = this.tileLayersMeta.find((t) => t.id === layerId && t.mode === 'relief');
    if (!entry) return null;
    const meta = await this.reliefPyramid.load(
      `${this.packBaseUrl}/${entry.path}`,
      `${this.packBaseUrl}/${entry.manifest}`
    );
    if (meta) {
      this.activeReliefTileId = layerId;
      this.cyclesRange = [meta.minRel ?? 0.40, meta.maxRel ?? 1.40];
      this.requestRender();
    }
    return meta;
  }

  async setBasemapTileLayer(layerId) {
    this.basemapLayerId = layerId || '';
    if (!layerId) {
      this.activeBasemapTileId = '';
      if (this.basemapPyramid) this.basemapPyramid.dispose();
      this.requestRender();
      return null;
    }
    const entry = this.tileLayersMeta.find((t) => t.id === layerId && t.mode === 'basemap');
    if (!entry) return null;
    const meta = await this.basemapPyramid.load(
      `${this.packBaseUrl}/${entry.path}`,
      `${this.packBaseUrl}/${entry.manifest}`
    );
    if (meta) {
      this.activeBasemapTileId = layerId;
      this.requestRender();
    }
    return meta;
  }

  _parseBorders(buf) {
    const dv = new DataView(buf);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x42524431) throw new Error('borders.bin 格式校验失败');
    const arcCount = dv.getUint32(4, true);
    const arcs = new Array(arcCount);
    let off = 8;
    for (let i = 0; i < arcCount; i++) {
      const rL = dv.getUint32(off, true);
      const rR = dv.getUint32(off + 4, true);
      const n = dv.getUint16(off + 8, true);
      off += 10;
      const pts = new Float32Array(n * 2);
      for (let k = 0; k < n * 2; k++) {
        pts[k] = dv.getFloat32(off, true);
        off += 4;
      }
      arcs[i] = { rL, rR, pts };
    }
    this.arcs = arcs;
  }

  _parseAndUploadRivers(buf) {
    const dv = new DataView(buf);
    const magic = dv.getUint32(0, true);
    const count = dv.getUint32(4, true);

    const riverKeys = [
      'riversL0Far', 'riversL0Near',
      'riversL1aFar', 'riversL1aNear',
      'riversL1b', 'riversL2', 'riversL3',
    ];
    for (const k of riverKeys) {
      this._disposeRibbon(this.ribbons[k]);
      this.ribbons[k] = null;
    }

    if (magic === 0x52495632) {
      // 新版 RIV2：自动按纬度校正真实长度 × 流量权重细分为 5 级河流，并为世界/洲际干流构建远景制图综合柔化 LOD
      const byTier = { 1: [], 2: [], 3: [] };
      const halfH = Math.max(1, this.mapH * 0.5);
      let off = 8;
      for (let i = 0; i < count; i++) {
        const tier = dv.getUint8(off);
        const flags = dv.getUint8(off + 1);
        const n = dv.getUint16(off + 2, true);
        off += 4;
        const pts = new Float32Array(n * 2);
        const weights = new Float32Array(n);
        let geoLen = 0;
        let maxW = 0;
        let sumY = 0;
        let px = 0;
        let py = 0;
        for (let k = 0; k < n; k++) {
          const x = dv.getFloat32(off, true);
          const y = dv.getFloat32(off + 4, true);
          const w = dv.getFloat32(off + 8, true);
          pts[k * 2] = x;
          pts[k * 2 + 1] = y;
          weights[k] = w;
          off += 12;
          if (tier === 1) {
            if (k > 0) {
              const seg = Math.hypot(x - px, y - py);
              const midLat = Math.max(-85, Math.min(85, ((halfH - (y + py) * 0.5) / halfH) * 82.0));
              const latScale = Math.pow(Math.max(0.22, Math.cos((midLat * Math.PI) / 180)), 0.78);
              geoLen += seg * latScale;
            }
            px = x;
            py = y;
            if (w > maxW) maxW = w;
            sumY += y;
          }
        }
        const item = { pts, weights };
        if (tier === 1) {
          const meanLat = Math.max(-85, Math.min(85, ((halfH - sumY / Math.max(1, n)) / halfH) * 82.0));
          const isEnd = flags & 1;
          const highLatPen = Math.abs(meanLat) > 58 ? 0.78 : 1.0;
          const endPen = isEnd ? 0.84 : 1.0;
          item._score = geoLen * Math.pow(Math.max(0.4, maxW), 1.35) * highLatPen * endPen;
          item._geoLen = geoLen;
          byTier[1].push(item);
        } else if (tier === 2) {
          byTier[2].push(item);
        } else {
          byTier[3].push(item);
        }
      }

      const opts = { caps: true, nonOverlapping: true, innerLimit: 1.25 };
      const t1 = byTier[1];
      if (this.wrapX && t1.length > 260) {
        // 全球底图：将原 Tier 1 精拆为 L0（世界大江 175 条）+ L1a（洲际主干 315 条）+ L1b（区域干流）
        t1.sort((a, b) => (b._score || 0) - (a._score || 0));
        const l0List = t1.slice(0, 175);
        const l1aList = t1.slice(175, 490);
        const l1bList = t1.slice(490);

        const l0Far = generalizeRiverPolylines(l0List, { tol: 1.65, smoothPasses: 3, roundAngleDeg: 15 });
        const l1aFar = generalizeRiverPolylines(l1aList, { tol: 0.90, smoothPasses: 2, roundAngleDeg: 16 });
        if (l0Far.length) this.ribbons.riversL0Far = this._uploadRibbonBuffer(buildRibbonGeometry(l0Far, opts));
        if (l0List.length) this.ribbons.riversL0Near = this._uploadRibbonBuffer(buildRibbonGeometry(l0List, opts));
        if (l1aFar.length) this.ribbons.riversL1aFar = this._uploadRibbonBuffer(buildRibbonGeometry(l1aFar, opts));
        if (l1aList.length) this.ribbons.riversL1aNear = this._uploadRibbonBuffer(buildRibbonGeometry(l1aList, opts));
        if (l1bList.length) this.ribbons.riversL1b = this._uploadRibbonBuffer(buildRibbonGeometry(l1bList, opts));
      } else if (t1.length) {
        // 局部区域底图：全量入 L0 并同时构建远景柔化与近景原精度双几何
        const l0Far = generalizeRiverPolylines(t1, { tol: 1.15, smoothPasses: 2, roundAngleDeg: 16 });
        this.ribbons.riversL0Far = this._uploadRibbonBuffer(buildRibbonGeometry(l0Far, opts));
        this.ribbons.riversL0Near = this._uploadRibbonBuffer(buildRibbonGeometry(t1, opts));
      }
      if (byTier[2].length) this.ribbons.riversL2 = this._uploadRibbonBuffer(buildRibbonGeometry(byTier[2], opts));
      if (byTier[3].length) this.ribbons.riversL3 = this._uploadRibbonBuffer(buildRibbonGeometry(byTier[3], opts));
    } else if (magic === 0x52495631) {
      // 向后兼容旧版 RIV1
      const lines = [];
      const weightByOrder = { 1: 2.35, 2: 1.75, 3: 1.25, 4: 0.88, 5: 0.56, 6: 0.42 };
      let off = 8;
      for (let i = 0; i < count; i++) {
        const ord = dv.getUint8(off);
        const n = dv.getUint16(off + 2, true);
        off += 4;
        const pts = new Float32Array(n * 2);
        for (let k = 0; k < n * 2; k++) {
          pts[k] = dv.getFloat32(off, true);
          off += 4;
        }
        lines.push({ pts, weight: weightByOrder[ord] || 0.65 });
      }
      const opts = { caps: true, nonOverlapping: true };
      const farLines = generalizeRiverPolylines(lines, { tol: 1.2, smoothPasses: 2, roundAngleDeg: 16 });
      this.ribbons.riversL0Far = this._uploadRibbonBuffer(buildRibbonGeometry(farLines, opts));
      this.ribbons.riversL0Near = this._uploadRibbonBuffer(buildRibbonGeometry(lines, opts));
    } else {
      throw new Error('rivers.bin 格式校验失败');
    }
  }

  _parseAndUploadGraticule(buf) {
    const dv = new DataView(buf);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x47525431) throw new Error('graticule.bin 格式校验失败');
    const count = dv.getUint32(4, true);
    const major = [], minor = [];
    let off = 8;
    for (let i = 0; i < count; i++) {
      const isMaj = dv.getUint8(off);
      const n = dv.getUint16(off + 2, true);
      off += 4;
      const pts = new Float32Array(n * 2);
      for (let k = 0; k < n * 2; k++) {
        pts[k] = dv.getFloat32(off, true);
        off += 4;
      }
      if (isMaj) major.push({ pts, weight: 1.0 });
      else minor.push({ pts, weight: 0.6 });
    }
    this._disposeRibbon(this.ribbons.graticuleMajor);
    this._disposeRibbon(this.ribbons.graticuleMinor);
    this.ribbons.graticuleMajor = this._uploadRibbonBuffer(buildRibbonGeometry(major, { caps: false, joins: false }));
    this.ribbons.graticuleMinor = this._uploadRibbonBuffer(buildRibbonGeometry(minor, { caps: false, joins: false }));
  }

  // 当势力归属或配色变更时，全量同步 LUT、动态拓扑边界分层、双层真高斯内描边与弯曲国名布局
  syncWorld(world, { rebuildInnerField = true, rebuildBorders = true, rebuildLabels = true } = {}) {
    this.world = world;
    if (!world || !this.regions.length) return;

    // 1. 构建国家 ID 映射并上传 countryColorLut
    this.countryIdMap.clear();
    this.countryColorLut.fill(0);
    let nextCid = 1;
    for (const [tag, info] of Object.entries(world.countries || {})) {
      const cid = nextCid++;
      if (cid >= 4096) break;
      this.countryIdMap.set(tag, cid);
      const [r, g, b] = hexToRgb01(info.color) || [0.6, 0.6, 0.6];
      const a = info.nofill ? 0 : 255;
      const idx = cid * 4;
      this.countryColorLut[idx]     = Math.round(r * 255);
      this.countryColorLut[idx + 1] = Math.round(g * 255);
      this.countryColorLut[idx + 2] = Math.round(b * 255);
      this.countryColorLut[idx + 3] = a;
    }

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texCountryLut);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 16, gl.RGBA, gl.UNSIGNED_BYTE, this.countryColorLut);

    // 2. 更新每个 regionId -> (ownerCid, occCid) LUT
    this.regionOwnerLut.fill(0);
    const owners = world.owners || {};
    const occs = world.occupations || {};
    const maxRid = this.regions.length;
    const effOwnerArr = new Uint16Array(maxRid + 1);

    for (let i = 0; i < this.regions.length; i++) {
      const rid = this.regions[i].id;
      const ownTag = owners[rid] || '';
      const occTag = occs[rid] || '';
      const ownCid = ownTag ? (this.countryIdMap.get(ownTag) || 0) : 0;
      const occCid = occTag ? (this.countryIdMap.get(occTag) || 0) : 0;
      const p = rid * 4;
      this.regionOwnerLut[p]     = ownCid & 255;
      this.regionOwnerLut[p + 1] = (ownCid >> 8) & 255;
      this.regionOwnerLut[p + 2] = occCid & 255;
      this.regionOwnerLut[p + 3] = (occCid >> 8) & 255;
      // 有效归属（若被占领则内描边与国界按实际控制者计算，100% 适配占领线！）
      const effCid = occCid > 0 ? occCid : ownCid;
      const effTag = occCid > 0 ? occTag : ownTag;
      const cInfo = effTag ? world.countries[effTag] : null;
      effOwnerArr[rid] = (cInfo && !cInfo.nofill) ? effCid : 0;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.texRegionOwner);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, this.regionOwnerLut);

    // 3. 动态分级拓扑边界（国界 / 省界 / 府界 / 县界）
    if (rebuildBorders) {
      this._rebuildDynamicBorders(effOwnerArr);
    }

    // 4. 半分辨率双通道真高斯内描边距离场 (R=精确窄距离, G=丝滑高斯宽晕)
    if (rebuildInnerField) {
      this._updateInnerBorderField(effOwnerArr);
    }

    // 5. 自动计算各国主领土质心、主轴倾角与字号
    if (rebuildLabels) {
      this._computeCountryLabels(world);
    }

    this.requestRender();
  }

  _rebuildDynamicBorders(effOwnerArr) {
    const cLines = [], pLines = [], fLines = [], xLines = [];
    for (let i = 0; i < this.arcs.length; i++) {
      const arc = this.arcs[i];
      const oL = effOwnerArr[arc.rL] || 0;
      const oR = effOwnerArr[arc.rR] || 0;
      if (oL !== oR) {
        cLines.push({ pts: arc.pts, weight: 1.0 });
      } else {
        const regL = this.regionById.get(arc.rL);
        const regR = this.regionById.get(arc.rR);
        if (!regL || !regR) continue;
        if (regL.prov !== regR.prov) pLines.push({ pts: arc.pts, weight: 1.0 });
        else if (regL.pref !== regR.pref) fLines.push({ pts: arc.pts, weight: 1.0 });
        else xLines.push({ pts: arc.pts, weight: 1.0 });
      }
    }

    const rebuild = (key, arr, capsJoins) => {
      this._disposeRibbon(this.ribbons[key]);
      this.ribbons[key] = arr.length
        ? this._uploadRibbonBuffer(buildRibbonGeometry(arr, { caps: capsJoins, joins: capsJoins }))
        : null;
    };
    rebuild('borderCountry', cLines, true);
    rebuild('borderProv', pLines, false);
    rebuild('borderPref', fLines, false);
    rebuild('borderCnty', xLines, false);
  }

  _updateInnerBorderField(effOwnerArr) {
    if (!this.regionIdData) return;
    const gl = this.gl;
    const regW = this.regionW || this.mapW;
    const regH = this.regionH || this.mapH;
    // 若 region_id.png 为高清独立分辨率（如 16K），内晕距离场自动升级至 2x（即逻辑 6K 全分辨率），
    // 同时步长按比例减半，保持与着色器 dPx = ifv.r * 51.0 物理宽度 100% 等价！
    const hiRes = regW > this.mapW * 1.5;
    const HW = hiRes ? this.mapW : (this.mapW >> 1);
    const HH = hiRes ? this.mapH : (this.mapH >> 1);
    const QW = HW >> 1, QH = HH >> 1;
    const stepOrtho = hiRes ? 5 : 10;
    const stepDiag  = hiRes ? 7 : 14;
    const blurRad   = hiRes ? 6 : 3;
    const ridArr = this.regionIdData;

    if (this._ifCache && (this._ifCache.w !== HW || this._ifCache.h !== HH)) {
      this._ifCache = null;
      if (this.texInnerField) {
        gl.deleteTexture(this.texInnerField);
        this.texInnerField = null;
      }
    }
    const cache = this._ifCache || (this._ifCache = {
      w: HW,
      h: HH,
      dist: new Uint8Array(HW * HH),
      qA: new Float32Array(QW * QH),
      qB: new Float32Array(QW * QH),
      rg: new Uint8Array(HW * HH * 2),
    });
    const dist = cache.dist;
    dist.fill(255);

    // 1) 检查每个距离场单元对应的高清政区子块及四邻域归属跳变（支持全球 360° 水平无缝环绕）
    const wx = this.wrapX;
    if (!hiRes) {
      const W = regW;
      for (let y = 1; y < HH - 1; y++) {
        const sy = y << 1;
        const dy = y * HW;
        const r0 = sy * W, r1 = r0 + W, rU = r0 - W, rD = r1 + W;
        const xStart = wx ? 0 : 1, xEnd = wx ? HW : HW - 1;
        for (let x = xStart; x < xEnd; x++) {
          const sx = x << 1;
          const sxL = sx === 0 ? W - 1 : sx - 1;
          const sxR = sx + 2 >= W ? 0 : sx + 2;
          const o00 = effOwnerArr[ridArr[r0 + sx]] || 0;
          const o10 = effOwnerArr[ridArr[r0 + sx + 1]] || 0;
          const o01 = effOwnerArr[ridArr[r1 + sx]] || 0;
          const o11 = effOwnerArr[ridArr[r1 + sx + 1]] || 0;
          if (!o00 && !o10 && !o01 && !o11) {
            dist[dy + x] = 0;
            continue;
          }
          if (o00 !== o10 || o00 !== o01 || o00 !== o11) {
            dist[dy + x] = 2;
            continue;
          }
          if (
            (effOwnerArr[ridArr[r0 + sxL]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r1 + sxL]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r0 + sxR]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r1 + sxR]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rU + sx]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rU + sx + 1]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rD + sx]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rD + sx + 1]] || 0) !== o00
          ) {
            dist[dy + x] = 5;
          }
        }
      }
    } else {
      // 16K 独立政区映射到 6K 距离场：预计算 X/Y 索引表，零浮点开销
      const xStart = wx ? 0 : 1, xEnd = wx ? HW : HW - 1;
      const sx0LUT = new Int32Array(HW);
      const sx1LUT = new Int32Array(HW);
      const sxLLUT = new Int32Array(HW);
      const sxRLUT = new Int32Array(HW);
      const scaleX = regW / HW;
      const scaleY = regH / HH;
      for (let x = 0; x < HW; x++) {
        const a = Math.min(regW - 1, Math.floor(x * scaleX));
        const b = Math.min(regW - 1, Math.max(a, Math.floor((x + 1) * scaleX) - 1));
        sx0LUT[x] = a;
        sx1LUT[x] = b;
        sxLLUT[x] = a === 0 ? (wx ? regW - 1 : 0) : a - 1;
        sxRLUT[x] = b + 1 >= regW ? (wx ? 0 : regW - 1) : b + 1;
      }
      for (let y = 1; y < HH - 1; y++) {
        const sy0 = Math.min(regH - 1, Math.floor(y * scaleY));
        const sy1 = Math.min(regH - 1, Math.max(sy0, Math.floor((y + 1) * scaleY) - 1));
        const syU = Math.max(0, sy0 - 1);
        const syD = Math.min(regH - 1, sy1 + 1);
        const r0 = sy0 * regW, r1 = sy1 * regW, rU = syU * regW, rD = syD * regW;
        const dy = y * HW;
        for (let x = xStart; x < xEnd; x++) {
          const sx0 = sx0LUT[x], sx1 = sx1LUT[x];
          const o00 = effOwnerArr[ridArr[r0 + sx0]] || 0;
          const o10 = effOwnerArr[ridArr[r0 + sx1]] || 0;
          const o01 = effOwnerArr[ridArr[r1 + sx0]] || 0;
          const o11 = effOwnerArr[ridArr[r1 + sx1]] || 0;
          if (!o00 && !o10 && !o01 && !o11) {
            dist[dy + x] = 0;
            continue;
          }
          if (o00 !== o10 || o00 !== o01 || o00 !== o11) {
            dist[dy + x] = 2;
            continue;
          }
          const sxL = sxLLUT[x], sxR = sxRLUT[x];
          if (
            (effOwnerArr[ridArr[r0 + sxL]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r1 + sxL]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r0 + sxR]] || 0) !== o00 ||
            (effOwnerArr[ridArr[r1 + sxR]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rU + sx0]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rU + sx1]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rD + sx0]] || 0) !== o00 ||
            (effOwnerArr[ridArr[rD + sx1]] || 0) !== o00
          ) {
            dist[dy + x] = 4;
          }
        }
      }
    }

    // 2) 2-Pass Chamfer 欧氏距离变换 (单位 0.2 逻辑像素，含水平环绕)
    for (let y = 1; y < HH - 1; y++) {
      const r = y * HW, rU = r - HW;
      const xStart = wx ? 0 : 1, xEnd = wx ? HW : HW - 1;
      for (let x = xStart; x < xEnd; x++) {
        const i = r + x;
        let d = dist[i];
        if (d <= 5) continue;
        const xL = x === 0 ? HW - 1 : x - 1;
        const xR = x === HW - 1 ? 0 : x + 1;
        const a = dist[r + xL] + stepOrtho;
        const b = dist[rU + x] + stepOrtho;
        const c = dist[rU + xL] + stepDiag;
        const e = dist[rU + xR] + stepDiag;
        if (a < d) d = a;
        if (b < d) d = b;
        if (c < d) d = c;
        if (e < d) d = e;
        dist[i] = d > 255 ? 255 : d;
      }
    }
    for (let y = HH - 2; y >= 1; y--) {
      const r = y * HW, rD = r + HW;
      const xStart = wx ? HW - 1 : HW - 2, xEnd = wx ? 0 : 1;
      for (let x = xStart; x >= xEnd; x--) {
        const i = r + x;
        let d = dist[i];
        if (d <= 5) continue;
        const xL = x === 0 ? HW - 1 : x - 1;
        const xR = x === HW - 1 ? 0 : x + 1;
        const a = dist[r + xR] + stepOrtho;
        const b = dist[rD + x] + stepOrtho;
        const c = dist[rD + xR] + stepDiag;
        const e = dist[rD + xL] + stepDiag;
        if (a < d) d = a;
        if (b < d) d = b;
        if (c < d) d = c;
        if (e < d) d = e;
        dist[i] = d > 255 ? 255 : d;
      }
    }

    // 3) 1/4 分辨率两轮可分离盒滤近似真高斯宽内晕
    const qA = cache.qA, qB = cache.qB;
    for (let y = 0; y < QH; y++) {
      const r0 = (y << 1) * HW, r1 = r0 + HW, dr = y * QW;
      for (let x = 0; x < QW; x++) {
        const sx = x << 1;
        const dAvg = (dist[r0 + sx] + dist[r0 + sx + 1] + dist[r1 + sx] + dist[r1 + sx + 1]) * 0.25;
        const dPx = dAvg * 0.2;
        const t = dPx < 36.0 ? (1.0 - dPx / 36.0) : 0.0;
        qA[dr + x] = t * t * (3.0 - 2.0 * t) * 255.0;
      }
    }
    boxBlurSep(qA, qB, QW, QH, blurRad, wx);
    boxBlurSep(qA, qB, QW, QH, blurRad, wx);

    // 4) 打包 RG8 (R=精准窄距离, G=丝滑双线性宽羽化内晕)
    const rg = cache.rg;
    for (let y = 0; y < HH; y++) {
      const fy = (y + 0.5) * 0.5 - 0.5;
      const iy0 = Math.max(0, Math.min(QH - 1, Math.floor(fy)));
      const iy1 = Math.min(QH - 1, iy0 + 1);
      const ty = Math.max(0, Math.min(1, fy - iy0));
      const qr0 = iy0 * QW, qr1 = iy1 * QW, dr = y * HW;
      for (let x = 0; x < HW; x++) {
        const fx = (x + 0.5) * 0.5 - 0.5;
        const ix0 = wx ? (((Math.floor(fx) % QW) + QW) % QW) : Math.max(0, Math.min(QW - 1, Math.floor(fx)));
        const ix1 = wx ? ((ix0 + 1) % QW) : Math.min(QW - 1, ix0 + 1);
        const tx = wx ? (fx - Math.floor(fx)) : Math.max(0, Math.min(1, fx - ix0));
        const w0 = qA[qr0 + ix0] * (1 - tx) + qA[qr0 + ix1] * tx;
        const w1 = qA[qr1 + ix0] * (1 - tx) + qA[qr1 + ix1] * tx;
        const wv = w0 * (1 - ty) + w1 * ty;
        const p = (dr + x) << 1;
        rg[p] = dist[dr + x];
        rg[p + 1] = wv < 0 ? 0 : (wv > 255 ? 255 : (wv + 0.5) | 0);
      }
    }

    if (!this.texInnerField) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wx ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, HW, HH, 0, gl.RG, gl.UNSIGNED_BYTE, rg);
      this.texInnerField = tex;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.texInnerField);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HW, HH, gl.RG, gl.UNSIGNED_BYTE, rg);
    }
    this.hasInnerField = true;
  }

  _computeCountryLabels(world) {
    // 参照 TNO 地图编辑器思路：按连通分量在降采样真实领土栅格上做像素 PCA + 5 截面最长内切弦脊线采样，
    // 拟合自然贴合国土腹地曲度的二次贝塞尔弧线，并根据领土净厚与弧长自动匹配科学字号与舒展字距。
    const owners = world.owners || {};
    const countries = world.countries || {};
    const overrides = world.labelOverrides || {};
    const W = this.mapW;
    const H = this.mapH;
    const wx = this.wrapX;
    const gridInfo = this._labelRidGrid;

    const unwrapX = (x, anchor) => {
      if (!wx) return x;
      let d = x - anchor;
      if (d > W * 0.5) d -= W;
      else if (d < -W * 0.5) d += W;
      return anchor + d;
    };
    const normX = (x) => (wx ? (((x % W) + W) % W) : Math.max(0, Math.min(W, x)));

    // 预建 1024px 网格的 regionId -> 连通块编号临时查找表，加速 5 截面骨架扫描
    const maxRid = this.regions.length;
    const ridToComp = new Int32Array(maxRid + 1);
    let nextCompUid = 1;

    // 按国家归组 region 列表
    const byTag = new Map();
    for (const r of this.regions) {
      const tag = owners[r.id];
      if (!tag || !countries[tag] || countries[tag].nofill) continue;
      let arr = byTag.get(tag);
      if (!arr) { arr = []; byTag.set(tag, arr); }
      arr.push(r);
    }

    const labels = [];
    for (const [tag, list] of byTag.entries()) {
      const info = countries[tag];
      const name = info.name || tag;
      const charCount = Math.max(1, Array.from(name).length);

      // 连通块拆分（跨洲帝国各大主要领土均生成贴合国名，过滤零碎孤岛）
      const idSet = new Set(list.map(r => r.id));
      const visited = new Set();
      const comps = [];
      for (const r of list) {
        if (visited.has(r.id)) continue;
        const comp = [];
        let areaSum = 0;
        const q = [r];
        visited.add(r.id);
        while (q.length) {
          const cur = q.pop();
          comp.push(cur);
          areaSum += cur.areaPx || 1;
          for (const nbId of (cur.neighbors || [])) {
            if (idSet.has(nbId) && !visited.has(nbId)) {
              visited.add(nbId);
              const nb = this.regionById.get(nbId);
              if (nb) q.push(nb);
            }
          }
        }
        comps.push({ comp, area: areaSum });
      }
      comps.sort((a, b) => b.area - a.area);
      if (!comps.length || comps[0].area < 90) continue;

      const maxArea = comps[0].area;
      const selectedComps = [comps[0]];
      if (wx) {
        for (let ci = 1; ci < Math.min(comps.length, 8); ci++) {
          if (comps[ci].area >= 1650 || (comps[ci].area >= maxArea * 0.085 && comps[ci].area >= 720)) {
            selectedComps.push(comps[ci]);
          }
        }
      }

      for (let ci = 0; ci < selectedComps.length; ci++) {
        const bestComp = selectedComps[ci].comp;
        const bestArea = selectedComps[ci].area;
        const compUid = nextCompUid++;

        // 先用连通块 region 算出锚点与粗略包围盒
        let anchorR = bestComp[0];
        for (let i = 1; i < bestComp.length; i++) {
          if ((bestComp[i].areaPx || 0) > (anchorR.areaPx || 0)) anchorR = bestComp[i];
        }
        const anchorX = anchorR.cx;
        let sx = 0, sy = 0, sw = 0;
        let minRx = Infinity, maxRx = -Infinity, minRy = Infinity, maxRy = -Infinity;
        for (const r of bestComp) {
          ridToComp[r.id] = compUid;
          const w = r.areaPx || 1;
          const rx = unwrapX(r.cx, anchorX);
          sx += rx * w;
          sy += r.cy * w;
          sw += w;
          const rad = Math.sqrt(w) * 1.45 + 14;
          if (rx - rad < minRx) minRx = rx - rad;
          if (rx + rad > maxRx) maxRx = rx + rad;
          if (r.cy - rad < minRy) minRy = r.cy - rad;
          if (r.cy + rad > maxRy) maxRy = r.cy + rad;
        }
        let cx = sx / sw;
        let cy = sy / sw;

        // 在降采样真实像素网格上做精确像素 PCA 与 5 截面最长内切弦采样
        let ux = 1, uy = 0;
        let chordLen = Math.sqrt(bestArea) * 1.35;
        let safeThick = Math.sqrt(bestArea) * 0.72;
        let p0x = cx - chordLen * 0.45, p0y = cy;
        let p2x = cx + chordLen * 0.45, p2y = cy;
        let naturalArch = 0;
        let aspect = 1.2;

        if (gridInfo && bestArea >= 140) {
          const { w: gw, h: gh, data: gData, cellW, cellH } = gridInfo;
          const gy0 = Math.max(0, Math.floor(minRy / cellH) - 1);
          const gy1 = Math.min(gh - 1, Math.ceil(maxRy / cellH) + 1);
          const gxSpan0 = Math.floor(minRx / cellW) - 1;
          const gxSpan1 = Math.ceil(maxRx / cellW) + 1;
          const clampedSpan = Math.min(gw, gxSpan1 - gxSpan0 + 1);

          // 1) 像素级一阶质心与二阶矩（消除单个大省质心不代表实际形状的问题）
          let pxCnt = 0, psx = 0, psy = 0;
          for (let gy = gy0; gy <= gy1; gy++) {
            const row = gy * gw;
            const my = (gy + 0.5) * cellH;
            for (let k = 0; k < clampedSpan; k++) {
              const rawGx = gxSpan0 + k;
              const gx = wx ? (((rawGx % gw) + gw) % gw) : rawGx;
              if (gx < 0 || gx >= gw) continue;
              if (ridToComp[gData[row + gx]] === compUid) {
                const mx = (rawGx + 0.5) * cellW;
                psx += mx;
                psy += my;
                pxCnt++;
              }
            }
          }

          if (pxCnt >= 6) {
            cx = psx / pxCnt;
            cy = psy / pxCnt;
            let mxx = 0, myy = 0, mxy = 0;
            for (let gy = gy0; gy <= gy1; gy++) {
              const row = gy * gw;
              const dy = (gy + 0.5) * cellH - cy;
              for (let k = 0; k < clampedSpan; k++) {
                const rawGx = gxSpan0 + k;
                const gx = wx ? (((rawGx % gw) + gw) % gw) : rawGx;
                if (gx < 0 || gx >= gw) continue;
                if (ridToComp[gData[row + gx]] === compUid) {
                  const dx = (rawGx + 0.5) * cellW - cx;
                  mxx += dx * dx;
                  myy += dy * dy;
                  mxy += dx * dy;
                }
              }
            }
            mxx /= pxCnt; myy /= pxCnt; mxy /= pxCnt;

            const disc = Math.hypot(mxx - myy, 2 * mxy);
            const eig1 = Math.max(4, 0.5 * (mxx + myy + disc));
            const eig2 = Math.max(2, 0.5 * (mxx + myy - disc));
            aspect = Math.sqrt(eig1 / eig2);

            let ang = 0.5 * Math.atan2(2 * mxy, mxx - myy);
            if (ang > Math.PI * 0.5) ang -= Math.PI;
            if (ang < -Math.PI * 0.5) ang += Math.PI;
            // 近似圆润/方形的大国保持端庄平缓；狭长国（如意大利/日本/埃及/智利/台湾）顺应自然走向
            if (aspect < 1.56) {
              const blend = Math.max(0, (aspect - 1.12) / 0.44);
              ang = Math.max(-0.28, Math.min(0.28, ang * (0.25 + 0.50 * blend)));
            } else {
              // 限制最大倾角 ±58°，保证中文从左向右舒展易读而不倒立或过陡
              ang = Math.max(-1.02, Math.min(1.02, ang));
            }
            ux = Math.cos(ang);
            uy = Math.sin(ang);
            const vx = -uy, vy = ux;

            // 2) 沿主轴收集投影分位，排除细长半岛触角对起止点的拉偏
            const sVals = [];
            let tMinAll = Infinity, tMaxAll = -Infinity;
            for (let gy = gy0; gy <= gy1; gy++) {
              const row = gy * gw;
              const dy = (gy + 0.5) * cellH - cy;
              for (let k = 0; k < clampedSpan; k++) {
                const rawGx = gxSpan0 + k;
                const gx = wx ? (((rawGx % gw) + gw) % gw) : rawGx;
                if (gx < 0 || gx >= gw) continue;
                if (ridToComp[gData[row + gx]] === compUid) {
                  const dx = (rawGx + 0.5) * cellW - cx;
                  const sv = dx * ux + dy * uy;
                  const tv = dx * vx + dy * vy;
                  sVals.push(sv);
                  if (tv < tMinAll) tMinAll = tv;
                  if (tv > tMaxAll) tMaxAll = tv;
                }
              }
            }
            sVals.sort((a, b) => a - b);
            const sLo = sVals[Math.floor(sVals.length * 0.04)] ?? sVals[0];
            const sHi = sVals[Math.min(sVals.length - 1, Math.floor(sVals.length * 0.96))] ?? sVals[sVals.length - 1];
            const sLen = Math.max(16, sHi - sLo);
            const tHalfScan = Math.max(24, (tMaxAll - tMinAll) * 0.62);
            const stepT = Math.min(cellW, cellH) * 0.78;
            const nScan = Math.max(12, Math.min(220, Math.ceil((tHalfScan * 2) / stepT)));

            // 3) 5 截面垂直扫描：取每个截面落在领土内的最长连续弦中点与净宽（允许跨 2 格微海湾）
            const fracs = sLen > 75 ? [0.13, 0.31, 0.50, 0.69, 0.87] : [0.18, 0.50, 0.82];
            const spinePts = [];
            const chordHs = [];
            for (let fi = 0; fi < fracs.length; fi++) {
              const sv = sLo + sLen * fracs[fi];
              const bx = cx + sv * ux;
              const by = cy + sv * uy;
              let bestRun = 0, bestStart = 0, bestEnd = 0;
              let curRun = 0, curStart = 0, gapCnt = 0;
              let lastOwn = -1;
              for (let si = 0; si <= nScan; si++) {
                const tv = -tHalfScan + (si / nScan) * (tHalfScan * 2);
                const mx = bx + tv * vx;
                const my = by + tv * vy;
                const gy = Math.floor(my / cellH);
                let isOwn = false;
                if (gy >= 0 && gy < gh) {
                  let gx = Math.floor(mx / cellW);
                  if (wx) gx = ((gx % gw) + gw) % gw;
                  if (gx >= 0 && gx < gw && ridToComp[gData[gy * gw + gx]] === compUid) {
                    isOwn = true;
                  }
                }
                if (isOwn) {
                  if (curRun === 0) curStart = si;
                  curRun = si - curStart + 1;
                  lastOwn = si;
                  gapCnt = 0;
                } else if (curRun > 0) {
                  gapCnt++;
                  if (gapCnt > 2) {
                    const effLen = lastOwn - curStart + 1;
                    if (effLen > bestRun) {
                      bestRun = effLen; bestStart = curStart; bestEnd = lastOwn;
                    }
                    curRun = 0; gapCnt = 0;
                  }
                }
              }
              if (curRun > 0) {
                const effLen = lastOwn - curStart + 1;
                if (effLen > bestRun) {
                  bestRun = effLen; bestStart = curStart; bestEnd = lastOwn;
                }
              }
              if (bestRun >= 1) {
                const tA = -tHalfScan + (bestStart / nScan) * (tHalfScan * 2);
                const tB = -tHalfScan + (bestEnd / nScan) * (tHalfScan * 2);
                const tMid = (tA + tB) * 0.5;
                const hPx = Math.max(cellH, (tB - tA) + stepT);
                spinePts.push({ x: bx + tMid * vx, y: by + tMid * vy, h: hPx });
                chordHs.push(hPx);
              }
            }

            if (spinePts.length >= 3) {
              const first = spinePts[0];
              const last = spinePts[spinePts.length - 1];
              p0x = first.x; p0y = first.y;
              p2x = last.x;  p2y = last.y;
              // 保证永远从左到右阅读
              if (p0x > p2x) {
                const tx = p0x, ty = p0y;
                p0x = p2x; p0y = p2y; p2x = tx; p2y = ty;
              }
              const dxC = p2x - p0x, dyC = p2y - p0y;
              chordLen = Math.max(14, Math.hypot(dxC, dyC));
              // 对最终基弦角度再做一次安全收敛（防止极端小国截出怪斜角）
              let baseAng = Math.atan2(dyC, dxC);
              if (Math.abs(baseAng) > 1.12) {
                const clampedA = Math.sign(baseAng) * 1.06;
                const mx0 = (p0x + p2x) * 0.5, my0 = (p0y + p2y) * 0.5;
                p0x = mx0 - Math.cos(clampedA) * chordLen * 0.5;
                p0y = my0 - Math.sin(clampedA) * chordLen * 0.5;
                p2x = mx0 + Math.cos(clampedA) * chordLen * 0.5;
                p2y = my0 + Math.sin(clampedA) * chordLen * 0.5;
                baseAng = clampedA;
              }
              const nx = -Math.sin(baseAng), ny = Math.cos(baseAng);
              const midChordX = (p0x + p2x) * 0.5;
              const midChordY = (p0y + p2y) * 0.5;

              // 取中间脊线加权平均算真实领土弧顶拱高（克制阻尼避免 U 型急弯翘尾）
              let midSumX = 0, midSumY = 0, midW = 0;
              for (let i = 1; i < spinePts.length - 1; i++) {
                const wt = (i === Math.floor(spinePts.length / 2)) ? 2.0 : 1.0;
                midSumX += spinePts[i].x * wt;
                midSumY += spinePts[i].y * wt;
                midW += wt;
              }
              const mxSpine = midSumX / midW;
              const mySpine = midSumY / midW;
              const rawArch = (mxSpine - midChordX) * nx + (mySpine - midChordY) * ny;
              const maxArch = chordLen * 0.145;
              // 对大型宽阔国家适当柔和下凹弧度，避免像「大清」「英属印度」那样尾字翘起过猛
              const damp = (rawArch > 0 && chordLen > 140) ? 0.52 : 0.68;
              naturalArch = Math.max(-maxArch, Math.min(maxArch, rawArch * damp));

              // 中大型较平直国家赋予古典舆图含蓄微拱（典雅大气，滑块调 0 可拉直）
              if (chordLen > 105 && Math.abs(naturalArch) < chordLen * 0.036 && Math.abs(baseAng) < 0.48) {
                const gentleDir = cy < H * 0.52 ? -1 : 1; // 北半球微上拱，南半球微下托
                naturalArch = gentleDir * chordLen * 0.048;
              }

              // 领土净厚取稳健中位值，保证字高不溢出国界
              const sortedH = [...chordHs].sort((a, b) => a - b);
              const medH = sortedH[Math.floor(sortedH.length * 0.5)] || safeThick;
              const minInnerH = spinePts.length >= 5
                ? Math.min(spinePts[1].h, spinePts[2].h, spinePts[3].h)
                : medH;
              safeThick = Math.max(10, medH * 0.62 + minInnerH * 0.38);

              // 更新质心为弧顶真实视觉中心，方便拖拽命中与镜头定位
              cx = midChordX + nx * naturalArch * 0.55;
              cy = midChordY + ny * naturalArch * 0.55;
            } else {
              // 极小或碎片连通块回退至 PCA 弦
              chordLen = Math.max(16, sLen * 0.78);
              safeThick = Math.max(10, (tMaxAll - tMinAll) * 0.65);
              p0x = cx - ux * chordLen * 0.5; p0y = cy - uy * chordLen * 0.5;
              p2x = cx + ux * chordLen * 0.5; p2y = cy + uy * chordLen * 0.5;
              if (p0x > p2x) {
                const tx = p0x, ty = p0y;
                p0x = p2x; p0y = p2y; p2x = tx; p2y = ty;
              }
            }
          }
        } else {
          // 极小岛国回退
          p0x = cx - chordLen * 0.45; p0y = cy;
          p2x = cx + chordLen * 0.45; p2y = cy;
        }

        // 4) 科学字号大小与 TNO 式舒展字距（Tracking）
        const archRatio = naturalArch / Math.max(1, chordLen);
        const estArcLen = chordLen * (1 + 2.4 * archRatio * archRatio);
        const areaSz = Math.pow(bestArea, 0.445) * (wx ? 0.235 : 0.175);
        const maxByThick = Math.max(9.0, safeThick * 0.49);
        const maxByArc = Math.max(9.0, (estArcLen * 0.88) / Math.max(1.5, charCount * 1.08));
        // 避免超短 2 字大国（如「中国」「英国」「法国」）字号过大或超长国名溢出疆界
        const baseSize = Math.max(8.8, Math.min(68, Math.min(areaSz, maxByThick, maxByArc)));

        // 计算舒展字距比例（单位：字号倍数，类似 TNO fitText 自动填满领土轴线）
        let trackRatio = 0.22;
        if (charCount >= 2) {
          const avail = estArcLen * 0.82;
          const idealGap = (avail - baseSize * charCount) / (charCount - 1);
          const rawRatio = idealGap / Math.max(1, baseSize);
          const maxTrack = charCount <= 2 ? 1.08 : (charCount <= 4 ? 0.82 : 0.56);
          trackRatio = Math.max(0.16, Math.min(maxTrack, rawRatio));
        }

        const autoX = normX(cx);
        const autoY = cy;
        const ov = (ci === 0 && overrides[tag]) ? overrides[tag] : {};
        const finalX = ov.x ?? autoX;
        const finalY = ov.y ?? autoY;
        const shiftX = (ov.x !== undefined) ? (unwrapX(ov.x, cx) - cx) : 0;
        const shiftY = (ov.y !== undefined) ? (ov.y - cy) : 0;

        // 归一化基弦端点的相对锚点，保留跨 wrapX 连续性
        const baseShift = finalX - cx;
        const b0x = p0x + shiftX + (ov.x !== undefined ? 0 : baseShift);
        const b0y = p0y + shiftY;
        const b2x = p2x + shiftX + (ov.x !== undefined ? 0 : baseShift);
        const b2y = p2y + shiftY;

        labels.push({
          tag,
          name,
          x: finalX,
          y: finalY,
          b0x,
          b0y,
          b2x,
          b2y,
          naturalArch: ov.curve !== undefined ? (ov.curve * chordLen * 0.6) : naturalArch,
          chordLen,
          trackRatio,
          angle: ov.angle ?? Math.atan2(b2y - b0y, b2x - b0x),
          size: ov.size ?? baseSize,
          span: estArcLen,
          area: bestArea,
        });
      }
    }

    labels.sort((a, b) => b.area - a.area);
    this.computedLabels = labels;
  }

  getEffectiveShader() {
    const active = this.compareStyleSpec || this.styleSpec;
    const base = getTheme(active ? active.baseThemeId : this.themeId).shader;
    return { ...base, ...(active ? active.shaderOverrides : this.tweaks) };
  }

  // 解析当前生效的完整三层视觉状态（支持「按住对比原效」无损切换）
  getResolvedVisual() {
    const spec = this.compareStyleSpec || this.styleSpec || createBaselineStyle(this.themeId);
    const th = getTheme(spec.baseThemeId);
    const cfg = spec.config || {};
    const sh = { ...th.shader, ...(spec.shaderOverrides || {}) };
    const lk = { ...LOOK_DEFAULTS, ...(th.look || {}), ...(spec.lookOverrides || {}) };
    const bmFlt = spec.filters?.basemap || { warmth: 0, clarity: 0, vintage: 0, vignette: 0, seaGradShift: 0 };
    const frFlt = spec.filters?.frame || { vintage: 0, vignette: 0, contrast: 1 };

    // 要素层快捷样式与开关覆盖对应表现（含导出时临时内容开关覆盖）
    const ov = this._exportTempOverrides || null;
    const oceanMode = ov?.transparentOcean ? 'transparent' : (cfg.oceanMode || 'full');
    const oceanModeNum = oceanMode === 'transparent' ? 2.0 : (oceanMode === 'white' ? 1.0 : 0.0);
    const seaGradMode = cfg.seaGradMode || ((sh.seaGrad ?? 0) > 0.5 ? 'gradient' : 'solid');
    const seaGrad = seaGradMode === 'gradient' ? 1.0 : 0.0;
    const seaPatternNum = seaGradMode === 'bathy_steps' ? 1.0
      : (seaGradMode === 'engraved_sea' ? 2.0
        : (seaGradMode === 'parchment_rhumb' ? 3.0 : 0.0));

    // GIS 近岸装饰样式预设联动
    const shoreKey = cfg.shoreEffect && SHORE_EFFECT_PRESETS[cfg.shoreEffect] ? cfg.shoreEffect : null;
    const shorePreset = shoreKey ? SHORE_EFFECT_PRESETS[shoreKey] : null;
    const allowShelf = shorePreset ? shorePreset.showSeaShelf : (cfg.showSeaShelf !== false);
    const allowRim = shorePreset ? shorePreset.showWaterRim : (cfg.showWaterRim !== false);
    const allowWaves = shorePreset ? shorePreset.showWaterlines : (cfg.showWaterlines !== false);

    let seaShelf = (allowShelf || seaPatternNum === 1.0)
      ? (spec.shaderOverrides?.seaShelf !== undefined ? sh.seaShelf : Math.max(seaPatternNum === 1.0 ? 0.72 : 0.55, sh.seaShelf ?? 0.78))
      : 0.0;
    let waterRimK = allowRim ? (sh.waterRimK ?? 0.56) : 0.0;
    let waterlines = allowWaves ? (spec.shaderOverrides?.waterlines !== undefined ? sh.waterlines : Math.max(0.50, sh.waterlines ?? 0.58)) : 0.0;
    if (shoreKey === 'glow' || shoreKey === 'glow_waves') {
      if (spec.shaderOverrides?.waterRimK === undefined) waterRimK = Math.max(0.68, waterRimK);
    } else if (shoreKey === 'shelf') {
      if (spec.shaderOverrides?.waterRimK === undefined) waterRimK = Math.min(0.45, waterRimK || 0.40);
    }

    const oceanRelief = cfg.showOceanRelief === false ? 0.0 : (sh.oceanRelief ?? 0.4);
    const seaLandShadow = cfg.showSeaLandShadow === false ? 0.0 : (sh.seaLandShadow ?? 0.85);
    const caspianAsLake = cfg.caspianMode === 'lake' ? 1.0 : 0.0;

    const coastModeNum = cfg.coastMode === 'ink_brush' ? 5.0
      : (cfg.coastMode === 'cel_wave' ? 4.0
        : (cfg.coastMode === 'emboss' ? 3.0
          : (cfg.coastMode === 'none' ? 2.0 : (cfg.coastMode === 'a2' ? 1.0 : 0.0))));
    const mouthModeNum = cfg.mouthMode === 'shallow' ? 2.0 : (cfg.mouthMode === 'coast' ? 1.0 : 0.0);

    // 陆地自然地貌基底色板（0=经典米黄, 1=分层设色·绿原褐山, 2=古羊皮纸旧底）
    const landPaletteKey = cfg.landPalette || th.defaults?.landPalette || 'classic';
    const landPaletteNum = landPaletteKey === 'hypsometric' ? 1.0
      : (landPaletteKey === 'parchment' ? 2.0 : 0.0);

    // 地形明暗风格（0=默认40K光追/DEM, 1=赛璐璐硬切卡通色块, 2=水墨淡晕+8邻域山脊皴线）
    const terrainStyleNum = cfg.reliefMode === 'cel' ? 1.0
      : (cfg.reliefMode === 'ink' ? 2.0 : 0.0);

    // 政区填色模式与内晕染（新增：空心彩边 / 铜版排线 / 羊皮纸旧彩 / 赛璐璐平涂 / 东方水墨矿彩 / 半调网点）
    const fillPatternNum = cfg.fillStyle === 'hollow_band' ? 1.0
      : (cfg.fillStyle === 'engraving' ? 2.0
        : (cfg.fillStyle === 'parchment_wash' ? 3.0
          : (cfg.fillStyle === 'cel_block' ? 4.0
            : (cfg.fillStyle === 'ink_mineral' ? 5.0
              : (cfg.fillStyle === 'halftone_dot' ? 6.0 : 0.0)))));

    let fillAlpha = lk.fill_alpha;
    let reliefK = lk.relief_strength;
    let innerTint = sh.innerTint ?? 0.6;
    let innerWide = sh.innerWide ?? 0.4;
    if (cfg.fillStyle === 'watercolor') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.68, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.58, innerWide);
    } else if (cfg.fillStyle === 'hollow_band') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.75, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.42, innerWide);
      if (spec.lookOverrides?.fill_alpha === undefined) fillAlpha = Math.max(0.84, fillAlpha);
    } else if (cfg.fillStyle === 'parchment_wash') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.66, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.46, innerWide);
    } else if (cfg.fillStyle === 'cel_block') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.42, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = 0.16;
      if (spec.lookOverrides?.fill_alpha === undefined) fillAlpha = Math.max(0.84, fillAlpha);
    } else if (cfg.fillStyle === 'ink_mineral') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.74, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.64, innerWide);
    } else if (cfg.fillStyle === 'halftone_dot') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.62, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.48, innerWide);
    } else if (cfg.innerGlowPreset === 'off') {
      innerTint = 0.0;
      innerWide = 0.0;
    } else if (cfg.innerGlowPreset === 'tight') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.52, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.min(0.24, innerWide);
    } else if (cfg.innerGlowPreset === 'wide') {
      if (spec.shaderOverrides?.innerTint === undefined) innerTint = Math.max(0.68, innerTint);
      if (spec.shaderOverrides?.innerWide === undefined) innerWide = Math.max(0.62, innerWide);
    }
    if (cfg.fillStyle === 'wireframe') {
      fillAlpha = 0.0;
      innerTint = 0.0;
    } else if (cfg.fillStyle === 'solid') {
      fillAlpha = Math.max(0.92, fillAlpha);
      reliefK = reliefK * 0.45;
    }

    const flatTerrain = cfg.reliefMode === 'flat' ? 1.0 : 0.0;
    const occCustomRgb = hexToRgb01(cfg.occCustomColor || '#1f1b24') || [0.12, 0.11, 0.14];

    // 国界线型与次级边界开关
    const countryBorderStyle = cfg.countryBorderStyle || ((sh.borderGlow ?? 0) > 0.5 ? 'glow' : 'solid');
    const subDashMap = { solid: 0.0, dashed: 1.0, dashdot: 2.0, dashdotdot: 3.0 };
    const subDashNum = subDashMap[cfg.subBorderDash] ?? 0.0;
    const hideCountriesEff = ov?.hideCountries !== undefined ? Boolean(ov.hideCountries) : this.hideCountries;
    const showLabelsEff = ov?.showLabels !== undefined ? Boolean(ov.showLabels) : (cfg.showLabels !== false);
    const showCitiesEff = ov?.showLabels !== undefined ? (Boolean(ov.showLabels) && !hideCountriesEff) : (cfg.showCities !== false && !hideCountriesEff);

    return {
      spec,
      theme: th,
      cfg,
      sh: {
        ...sh,
        waterColNorth: sh.waterColNorth || [
          Math.max(0, (sh.waterCol?.[0] ?? 80) * 0.78),
          Math.max(0, (sh.waterCol?.[1] ?? 100) * 0.80),
          Math.max(0, (sh.waterCol?.[2] ?? 150) * 0.90),
        ],
        seaGrad,
        seaShelf,
        waterRimK,
        waterlines,
        oceanRelief,
        seaLandShadow,
        innerTint,
        innerWide,
      },
      lk: {
        ...lk,
        fill_alpha: fillAlpha,
        relief_strength: reliefK,
        prov_border_alpha: cfg.showProvBorder === false ? 0.0 : lk.prov_border_alpha,
        pref_border_alpha: cfg.showPrefBorder === false ? 0.0 : lk.pref_border_alpha,
        cnty_border_alpha: cfg.showCntyBorder === false ? 0.0 : lk.cnty_border_alpha,
      },
      oceanMode,
      oceanModeNum,
      caspianAsLake,
      coastModeNum,
      mouthModeNum,
      landPaletteNum,
      fillPatternNum,
      seaPatternNum,
      terrainStyleNum,
      flatTerrain,
      celLitCol: sh.celLitCol || [255.0, 246.0, 218.0],
      celShdCol: sh.celShdCol || [174.0, 192.0, 224.0],
      hideCountries: hideCountriesEff,
      countryBorderStyle,
      subDashNum,
      occModeNum: cfg.occColorMode === 'custom' ? 1.0 : 0.0,
      occCustomRgb,
      occDensity: Number(cfg.occDensity ?? 0.55),
      occAlpha: Number(cfg.occAlpha ?? 0.78),
      showRivers: cfg.showRivers !== false,
      showWideRivers: cfg.showRivers !== false && cfg.showWideRivers !== false && this.hasWideRiverChannel,
      wideRiverStyleNum: (cfg.wideRiverStyle || th.defaults?.wideRiverStyle || 'solid') === 'lake_bank' ? 1.0 : 0.0,
      riverDetail: cfg.riverDetail || 'auto',
      showLakes: cfg.showLakes !== false,
      showGraticule: cfg.showGraticule !== false,
      showLabels: showLabelsEff,
      showCities: showCitiesEff,
      cityLevel: cfg.cityLevel || 'prov',
      textTone: cfg.textTone || 'auto',
      fontPreset: cfg.fontPreset || th.defaults?.fontPreset || 'kangxi',
      labelFont: resolveFontFamily(cfg.fontPreset || th.defaults?.fontPreset || 'kangxi'),
      labelScale: Number(cfg.labelScale ?? 1.0),
      labelCurve: Number(cfg.labelCurve ?? th.defaults?.labelCurve ?? 1.0),
      labelSpacing: Number(cfg.labelSpacing ?? th.defaults?.labelSpacing ?? 1.0),
      labelShadow: Number(cfg.labelShadow ?? th.defaults?.labelShadow ?? 1.0),
      labelStrokePreset: cfg.labelStrokePreset || th.defaults?.labelStrokePreset || (th.textTone === 'dark' ? 'thin' : 'normal'),
      labelStrokeMode: cfg.labelStrokeMode || 'auto',
      labelStrokeColor: cfg.labelStrokeColor || '#120c20',
      labelStrokeWidth: Number(cfg.labelStrokeWidth ?? 1.0),
      bmFlt,
      frFlt,
    };
  }

  applyStyleSpec(spec) {
    if (!spec) return;
    this.styleSpec = spec;
    this.themeId = spec.baseThemeId || 'cambridge_atlas';
    this.tweaks = { ...(spec.shaderOverrides || {}) };
    this.look = { ...LOOK_DEFAULTS, ...(getTheme(this.themeId).look || {}), ...(spec.lookOverrides || {}) };
    const cfg = spec.config || {};
    this.showRivers = cfg.showRivers !== false;
    this.riverDetail = cfg.riverDetail || 'auto';
    this.showLakes = cfg.showLakes !== false;
    this.showGraticule = cfg.showGraticule !== false;
    this.showLabels = cfg.showLabels !== false;
    this.showCities = cfg.showCities !== false;
    this.cityLevel = cfg.cityLevel || 'prov';
    this.textTone = cfg.textTone || 'auto';
    this.labelFontPreset = cfg.fontPreset || getTheme(this.themeId).defaults?.fontPreset || 'kangxi';
    this.labelFont = resolveFontFamily(this.labelFontPreset);
    kickLabelFontLoad(this.labelFontPreset);

    // 同步山影引擎选择（flat 模式下着色器直接走 uFlatTerrain，不卸载瓦片以便秒切回）
    if (cfg.reliefMode === 'cycles' && this.hasCyclesRelief) {
      this.reliefEngine = 'cycles';
    } else if (cfg.reliefMode === 'webgl') {
      this.reliefEngine = 'webgl';
    } else if (cfg.reliefMode === 'tile' || cfg.reliefMode === 'default') {
      this.reliefEngine = this.defaultReliefEngine || (this.hasCyclesRelief ? 'cycles' : 'webgl');
    }
    this._syncStageVisualDom();
    this.requestRender();
  }

  setCompareStyleSpec(specOrNull) {
    this.compareStyleSpec = specOrNull || null;
    this._syncStageVisualDom();
    this.requestRender();
  }

  // 将仅作用于底图的柔焦滤镜与透明海洋棋盘格预览同步到 DOM（绝不模糊 #overlayCanvas 文字）
  _syncStageVisualDom() {
    const vis = this.getResolvedVisual();
    const clarity = Number(vis.bmFlt?.clarity || 0);
    const blurPx = clarity < -0.01 ? (-clarity * 2.2) : 0;
    this.glCanvas.style.filter = blurPx > 0.02 ? `blur(${blurPx.toFixed(2)}px)` : '';
    const stageEl = this.glCanvas.parentElement;
    if (stageEl) {
      stageEl.classList.toggle('transparent-preview', vis.oceanMode === 'transparent');
    }
  }

  setTheme(id) {
    this.applyStyleSpec(createBaselineStyle(id));
  }

  setViewportInsets(insets = {}) {
    const next = {
      top: Math.max(0, Number(insets.top) || 0),
      right: Math.max(0, Number(insets.right) || 0),
      bottom: Math.max(0, Number(insets.bottom) || 0),
      left: Math.max(0, Number(insets.left) || 0),
    };
    const prev = this.viewportInsets || { top: 0, right: 0, bottom: 0, left: 0 };
    if (
      Math.abs(next.top - prev.top) < 0.5 &&
      Math.abs(next.right - prev.right) < 0.5 &&
      Math.abs(next.bottom - prev.bottom) < 0.5 &&
      Math.abs(next.left - prev.left) < 0.5
    ) {
      return;
    }
    this.viewportInsets = next;
    if (this.pack) {
      const minZ = this.getMinZoom();
      if (this.zoom < minZ) this.zoom = minZ;
      const b = this.getCameraBounds(this.zoom);
      if (
        this.camY < b.minY || this.camY > b.maxY ||
        (!this.wrapX && (this.camX < b.minX || this.camX > b.maxX))
      ) {
        this._springActive = true;
        this._lastStepTs = performance.now();
      }
      this.requestRender();
    }
  }

  getMinZoom() {
    const vw = this.glCanvas.width || Math.round((this.glCanvas.clientWidth || 1280) * this.dpr);
    const vh = this.glCanvas.height || Math.round((this.glCanvas.clientHeight || 800) * this.dpr);
    const ins = this.viewportInsets || { top: 0, right: 0, bottom: 0, left: 0 };
    const safeW = Math.max(120, vw - (ins.left + ins.right) * this.dpr);
    const safeH = Math.max(120, vh - (ins.top + ins.bottom) * this.dpr);
    const mw = Math.max(1, this.mapW);
    const mh = Math.max(1, this.mapH);
    if (this.wrapX) {
      // 全球 360° 环游底图：最低缩放到刚好南北极贴满「顶栏下沿到底部」的可视高度，北极绝不被顶栏挡住
      return Math.max(0.12 * this.dpr, safeH / mh);
    }
    // 局部非环游底图：允许缩放到刚好完整看全安全可视区内的整幅区域
    return Math.max(0.12 * this.dpr, Math.min(safeW / mw, safeH / mh) * 0.94);
  }

  getCameraBounds(zoom = this.zoom) {
    const vw = this.glCanvas.width || Math.round((this.glCanvas.clientWidth || 1280) * this.dpr);
    const vh = this.glCanvas.height || Math.round((this.glCanvas.clientHeight || 800) * this.dpr);
    const z = Math.max(0.01, zoom);
    const ins = this.viewportInsets || { top: 0, right: 0, bottom: 0, left: 0 };
    const topPx = ins.top * this.dpr;
    const bottomPx = ins.bottom * this.dpr;
    const leftPx = ins.left * this.dpr;
    const rightPx = ins.right * this.dpr;
    const safeH = Math.max(64, vh - topPx - bottomPx);
    const safeW = Math.max(64, vw - leftPx - rightPx);

    // 令地图上边界 mapY=0 对齐到安全区顶边 screenY=topPx（即顶栏下沿），下边界 mapY=mapH 对齐 screenY=vh-bottomPx
    let minY, maxY;
    if (this.mapH * z > safeH) {
      minY = (vh * 0.5 - topPx) / z;
      maxY = this.mapH - (vh * 0.5 - bottomPx) / z;
    } else {
      const centerY = this.mapH * 0.5 + (bottomPx - topPx) / (2 * z);
      minY = centerY;
      maxY = centerY;
    }

    let minX, maxX;
    if (this.wrapX) {
      minX = -Infinity;
      maxX = Infinity;
    } else if (this.mapW * z > safeW) {
      minX = (vw * 0.5 - leftPx) / z;
      maxX = this.mapW - (vw * 0.5 - rightPx) / z;
    } else {
      const centerX = this.mapW * 0.5 + (rightPx - leftPx) / (2 * z);
      minX = centerX;
      maxX = centerX;
    }
    return { minX, maxX, minY, maxY };
  }

  clampCameraTarget(x, y, zoom) {
    const minZ = this.getMinZoom();
    const maxZ = 14.0 * this.dpr;
    const z = Math.max(minZ, Math.min(maxZ, zoom));
    const b = this.getCameraBounds(z);
    let cx = x;
    if (this.wrapX) {
      cx = ((cx % this.mapW) + this.mapW) % this.mapW;
    } else {
      cx = Math.max(b.minX, Math.min(b.maxX, cx));
    }
    const cy = Math.max(b.minY, Math.min(b.maxY, y));
    return { x: cx, y: cy, zoom: z };
  }

  _getMaxOverscrollMap(zoom = this.zoom) {
    const maxPullCss = 64;
    return (maxPullCss * this.dpr) / Math.max(0.01, zoom);
  }

  _emitOverscroll() {
    if (typeof this.onOverscrollChange !== 'function') return;
    const b = this.getCameraBounds(this.zoom);
    const maxPull = Math.max(0.001, this._getMaxOverscrollMap(this.zoom));
    const top01 = this.camY < b.minY ? Math.min(1, (b.minY - this.camY) / maxPull) : 0;
    const bottom01 = this.camY > b.maxY ? Math.min(1, (this.camY - b.maxY) / maxPull) : 0;
    let left01 = 0;
    let right01 = 0;
    if (!this.wrapX) {
      if (this.camX < b.minX) left01 = Math.min(1, (b.minX - this.camX) / maxPull);
      else if (this.camX > b.maxX) right01 = Math.min(1, (this.camX - b.maxX) / maxPull);
    }
    const key = `${top01.toFixed(2)},${bottom01.toFixed(2)},${left01.toFixed(2)},${right01.toFixed(2)}`;
    if (key !== this._lastOverscrollKey) {
      this._lastOverscrollKey = key;
      this.onOverscrollChange(top01, bottom01, left01, right01);
    }
  }

  cancelCameraAnim() {
    this._camAnim = null;
    this._panVelX = 0;
    this._panVelY = 0;
    this._zoomTarget = null;
    this._springActive = false;
  }

  beginPan() {
    this.cancelCameraAnim();
    this._isPanning = true;
  }

  panByScreenDelta(dxCss, dyCss) {
    const z = Math.max(0.01, this.zoom);
    const rawDx = -(dxCss * this.dpr) / z;
    const rawDy = -(dyCss * this.dpr) / z;
    const b = this.getCameraBounds(z);
    const maxPull = this._getMaxOverscrollMap(z);

    // 橡皮筋越界阻力：合法区内 1:1 绝对跟手；越界外拉时渐进加紧阻力，往回推时立即释放
    const applyRubberAxis = (cur, delta, minV, maxV) => {
      if (delta === 0) return cur;
      let next = cur + delta;
      if (cur < minV && delta < 0) {
        const ratio = Math.min(1, (minV - cur) / Math.max(0.001, maxPull));
        const resist = Math.pow(1 - ratio, 1.65) * 0.48;
        next = cur + delta * resist;
      } else if (cur > maxV && delta > 0) {
        const ratio = Math.min(1, (cur - maxV) / Math.max(0.001, maxPull));
        const resist = Math.pow(1 - ratio, 1.65) * 0.48;
        next = cur + delta * resist;
      } else if (next < minV && cur >= minV) {
        const inside = minV - cur;
        const outside = delta - inside;
        next = minV + outside * 0.48;
      } else if (next > maxV && cur <= maxV) {
        const inside = maxV - cur;
        const outside = delta - inside;
        next = maxV + outside * 0.48;
      }
      return Math.max(minV - maxPull, Math.min(maxV + maxPull, next));
    };

    const prevX = this.camX;
    const prevY = this.camY;

    if (this.wrapX) {
      this.camX = ((this.camX + rawDx) % this.mapW + this.mapW) % this.mapW;
    } else {
      this.camX = applyRubberAxis(this.camX, rawDx, b.minX, b.maxX);
    }
    this.camY = applyRubberAxis(this.camY, rawDy, b.minY, b.maxY);

    let appliedDx = this.camX - prevX;
    if (this.wrapX) {
      if (appliedDx > this.mapW * 0.5) appliedDx -= this.mapW;
      else if (appliedDx < -this.mapW * 0.5) appliedDx += this.mapW;
    }
    const appliedDy = this.camY - prevY;

    this._emitOverscroll();
    this.requestRender();
    return { dmx: appliedDx, dmy: appliedDy };
  }

  endPanWithInertia(vxMapPerSec = 0, vyMapPerSec = 0) {
    this._isPanning = false;
    const b = this.getCameraBounds(this.zoom);
    const overY = this.camY < b.minY ? (this.camY - b.minY) : (this.camY > b.maxY ? (this.camY - b.maxY) : 0);
    const overX = !this.wrapX
      ? (this.camX < b.minX ? (this.camX - b.minX) : (this.camX > b.maxX ? (this.camX - b.maxX) : 0))
      : 0;

    let vx = Math.abs(vxMapPerSec) >= 18 ? vxMapPerSec : 0;
    let vy = Math.abs(vyMapPerSec) >= 18 ? vyMapPerSec : 0;
    // 若松手时已在越界区且仍向外甩动，温柔刹住外冲速度，顺滑转入弹簧回弹
    if ((overY < 0 && vy < 0) || (overY > 0 && vy > 0)) vy *= 0.22;
    if ((overX < 0 && vx < 0) || (overX > 0 && vx > 0)) vx *= 0.22;

    if (vx || vy || overX !== 0 || overY !== 0) {
      this._camAnim = null;
      this._panVelX = vx;
      this._panVelY = vy;
      this._springActive = (overX !== 0 || overY !== 0);
      this._lastStepTs = performance.now();
      this.requestRender();
    } else {
      this._panVelX = 0;
      this._panVelY = 0;
      this._springActive = false;
      this._emitOverscroll();
    }
  }

  animateTo(targetX, targetY, targetZoom, durationMs = 460) {
    this._panVelX = 0;
    this._panVelY = 0;
    this._zoomTarget = null;
    this._springActive = false;
    const clamped = this.clampCameraTarget(targetX, targetY, targetZoom);
    let dx = clamped.x - this.camX;
    if (this.wrapX) {
      const W = this.mapW || 6144;
      if (dx > W * 0.5) dx -= W;
      else if (dx < -W * 0.5) dx += W;
    }
    this._camAnim = {
      t0: performance.now(),
      dur: Math.max(120, durationMs),
      sx: this.camX,
      sy: this.camY,
      sz: this.zoom,
      dx,
      dy: clamped.y - this.camY,
      dz: clamped.zoom - this.zoom,
    };
    this.requestRender();
  }

  applyWheelZoom(clientX, clientY, deltaY) {
    this._camAnim = null;
    this._panVelX = 0;
    this._panVelY = 0;
    const minZ = this.getMinZoom();
    const maxZ = 14.0 * this.dpr;
    const baseZ = this._zoomTarget ? this._zoomTarget.zoom : this.zoom;
    const factor = Math.exp(-deltaY * 0.00145);
    const nextZ = Math.max(minZ, Math.min(maxZ, baseZ * factor));
    this._zoomTarget = {
      zoom: nextZ,
      clientX,
      clientY,
    };
    this.requestRender();
  }

  setPanInertia(vxMapPerSec, vyMapPerSec) {
    this.endPanWithInertia(vxMapPerSec, vyMapPerSec);
  }

  _stepCameraPhysics(now) {
    let needMore = false;
    const dt = Math.min(0.05, Math.max(0.001, (now - (this._lastStepTs || now)) / 1000));
    this._lastStepTs = now;

    // 1. 视角飞行缓动动画 (easeOutExpo)
    if (this._camAnim) {
      const a = this._camAnim;
      const u = Math.min(1, (now - a.t0) / a.dur);
      const ease = u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
      this.camX = a.sx + a.dx * ease;
      this.camY = a.sy + a.dy * ease;
      this.zoom = a.sz + a.dz * ease;
      if (this.wrapX) this.camX = ((this.camX % this.mapW) + this.mapW) % this.mapW;
      if (u >= 1) this._camAnim = null;
      else needMore = true;
    }

    // 2. 光标锚定平滑阻尼滚轮缩放（缩小时实时柔顺贴回极地边界，杜绝露出大片空白）
    if (this._zoomTarget) {
      const zt = this._zoomTarget;
      const alpha = 1 - Math.exp(-dt * 20.0);
      const before = this.screenToMap(zt.clientX, zt.clientY);
      const nextZ = this.zoom + (zt.zoom - this.zoom) * alpha;
      const done = Math.abs(zt.zoom - nextZ) / Math.max(0.001, zt.zoom) < 0.0025;
      this.zoom = done ? zt.zoom : nextZ;
      const after = this.screenToMap(zt.clientX, zt.clientY);
      this.camX += (before.x - after.x);
      this.camY += (before.y - after.y);

      const b = this.getCameraBounds(this.zoom);
      const snapA = 1 - Math.exp(-dt * 26.0);
      const maxZoomPull = this._getMaxOverscrollMap(this.zoom) * 0.28;
      if (this.wrapX) {
        this.camX = ((this.camX % this.mapW) + this.mapW) % this.mapW;
      } else {
        const cx = Math.max(b.minX, Math.min(b.maxX, this.camX));
        if (this.camX !== cx) {
          this.camX += (cx - this.camX) * snapA;
          this.camX = Math.max(b.minX - maxZoomPull, Math.min(b.maxX + maxZoomPull, this.camX));
        }
      }
      const cy = Math.max(b.minY, Math.min(b.maxY, this.camY));
      if (this.camY !== cy) {
        this.camY += (cy - this.camY) * snapA;
        this.camY = Math.max(b.minY - maxZoomPull, Math.min(b.maxY + maxZoomPull, this.camY));
      }

      if (done) {
        this._zoomTarget = null;
        const bEnd = this.getCameraBounds(this.zoom);
        const needSpring =
          this.camY < bEnd.minY || this.camY > bEnd.maxY
          || (!this.wrapX && (this.camX < bEnd.minX || this.camX > bEnd.maxX));
        if (needSpring) {
          this._springActive = true;
          needMore = true;
        }
      } else {
        needMore = true;
      }
    }

    // 3. 松手惯性滑行 + 越界二阶欠阻尼灵动弹簧回弹（X / Y 轴完全独立解算）
    if (!this._isPanning && (this._panVelX || this._panVelY || this._springActive)) {
      const b = this.getCameraBounds(this.zoom);
      const maxPull = this._getMaxOverscrollMap(this.zoom);
      const posEps = 0.22 / Math.max(0.01, this.zoom);
      const velEps = 8.0 / Math.max(0.01, this.zoom);
      const friction = Math.exp(-dt * 9.0);
      const stiffness = 285.0; // 灵动轻快的回弹刚度
      const damping = 24.0;    // 阻尼比 ζ ≈ 0.71：恰到好处的微弹感，迅速收束不晕眩

      const stepBoundedAxis = (pos, vel, minV, maxV) => {
        let p = pos;
        let v = vel;
        const over0 = p < minV ? (p - minV) : (p > maxV ? (p - maxV) : 0);

        if (over0 === 0) {
          // 合法区内正常惯性滑行
          p += v * dt;
          v *= friction;
          // 惯性撞边：温柔进入橡皮筋软垫，随后由弹簧丝滑弹回
          if (p < minV) {
            p = Math.max(minV - maxPull, minV + (p - minV) * 0.45);
            v *= 0.42;
            return { pos: p, vel: v, active: true };
          }
          if (p > maxV) {
            p = Math.min(maxV + maxPull, maxV + (p - maxV) * 0.45);
            v *= 0.42;
            return { pos: p, vel: v, active: true };
          }
          if (Math.abs(v) < velEps) {
            return { pos: p, vel: 0, active: false };
          }
          return { pos: p, vel: v, active: true };
        }

        // 越界区：二阶弹簧分两子步稳定积分，呈现灵动自然的物理回弹
        const target = over0 < 0 ? minV : maxV;
        const subDt = dt * 0.5;
        for (let s = 0; s < 2; s++) {
          const disp = p - target;
          const acc = -stiffness * disp - damping * v;
          v += acc * subDt;
          p += v * subDt;
          p = Math.max(minV - maxPull, Math.min(maxV + maxPull, p));
        }

        // 若已经弹回合法内部且趋于平稳，精准贴齐边界并收束
        const remOver = p < minV ? (p - minV) : (p > maxV ? (p - maxV) : 0);
        if (Math.abs(p - target) < posEps && Math.abs(v) < velEps) {
          return { pos: target, vel: 0, active: false };
        }
        if (remOver === 0 && Math.abs(v) < velEps * 1.5) {
          return { pos: p, vel: 0, active: false };
        }
        return { pos: p, vel: v, active: true };
      };

      let xActive = false;
      if (this.wrapX) {
        if (this._panVelX) {
          this.camX = ((this.camX + this._panVelX * dt) % this.mapW + this.mapW) % this.mapW;
          this._panVelX *= friction;
          if (Math.abs(this._panVelX) < velEps) {
            this._panVelX = 0;
          } else {
            xActive = true;
          }
        }
      } else {
        const rx = stepBoundedAxis(this.camX, this._panVelX, b.minX, b.maxX);
        this.camX = rx.pos;
        this._panVelX = rx.vel;
        xActive = rx.active;
      }

      const ry = stepBoundedAxis(this.camY, this._panVelY, b.minY, b.maxY);
      this.camY = ry.pos;
      this._panVelY = ry.vel;
      const yActive = ry.active;

      if (xActive || yActive) {
        this._springActive = true;
        needMore = true;
      } else {
        this._panVelX = 0;
        this._panVelY = 0;
        this._springActive = false;
      }
    }

    this._emitOverscroll();
    return needMore;
  }

  resetCamera(animate = false) {
    const cw = this.glCanvas.clientWidth || 1280;
    const ch = this.glCanvas.clientHeight || 800;
    let tx, ty, tz;
    if (this.pack && this.pack.defaultView) {
      const dv = this.pack.defaultView;
      tx = this.mapW * (dv.cx ?? 0.55);
      ty = this.mapH * (dv.cy ?? 0.45);
      tz = Math.min(cw / this.mapW, ch / this.mapH) * (dv.zoomMul ?? 1.05) * this.dpr;
    } else if (this.wrapX) {
      tx = this.mapW * 0.64;
      ty = this.mapH * 0.44;
      tz = Math.min(cw / this.mapW, ch / this.mapH) * 1.45 * this.dpr;
    } else {
      tx = this.mapW * 0.52;
      ty = this.mapH * 0.50;
      tz = Math.min(cw / this.mapW, ch / this.mapH) * 1.18 * this.dpr;
    }
    const clamped = this.clampCameraTarget(tx, ty, tz);
    if (animate) {
      this.animateTo(clamped.x, clamped.y, clamped.zoom, 480);
    } else {
      this.cancelCameraAnim();
      this.camX = clamped.x;
      this.camY = clamped.y;
      this.zoom = clamped.zoom;
      this._emitOverscroll();
      this.requestRender();
    }
  }

  flyTo(cxFrac, cyFrac, zoomMul, animate = true) {
    const cw = this.glCanvas.clientWidth || 1280;
    const ch = this.glCanvas.clientHeight || 800;
    const tx = this.mapW * cxFrac;
    const ty = this.mapH * cyFrac;
    const tz = Math.min(cw / this.mapW, ch / this.mapH) * zoomMul * this.dpr;
    const clamped = this.clampCameraTarget(tx, ty, tz);
    if (animate) {
      this.animateTo(clamped.x, clamped.y, clamped.zoom, 520);
    } else {
      this.cancelCameraAnim();
      this.camX = clamped.x;
      this.camY = clamped.y;
      this.zoom = clamped.zoom;
      this._emitOverscroll();
      this.requestRender();
    }
  }

  screenToMap(clientX, clientY) {
    const rect = this.glCanvas.getBoundingClientRect();
    const scaleX = this.glCanvas.width / Math.max(1, rect.width);
    const scaleY = this.glCanvas.height / Math.max(1, rect.height);
    const sx = (clientX - rect.left) * scaleX - this.glCanvas.width * 0.5;
    const sy = (clientY - rect.top) * scaleY - this.glCanvas.height * 0.5;
    return {
      x: this.camX + sx / this.zoom,
      y: this.camY + sy / this.zoom,
    };
  }

  mapToScreenCss(mx, my) {
    const cw = this.glCanvas.width / this.dpr;
    const ch = this.glCanvas.height / this.dpr;
    return {
      x: cw * 0.5 + (mx - this.camX) * (this.zoom / this.dpr),
      y: ch * 0.5 + (my - this.camY) * (this.zoom / this.dpr),
    };
  }

  pickRegionAt(mx, my) {
    if (!this.regionIdData) return 0;
    if (my < 0 || my >= this.mapH) return 0;
    let fx = mx;
    if (this.wrapX) {
      fx = ((fx % this.mapW) + this.mapW) % this.mapW;
    } else if (fx < 0 || fx >= this.mapW) {
      return 0;
    }
    const regW = this.regionW || this.mapW;
    const regH = this.regionH || this.mapH;
    const ix = Math.min(regW - 1, Math.max(0, Math.floor((fx / this.mapW) * regW)));
    const iy = Math.min(regH - 1, Math.max(0, Math.floor((my / this.mapH) * regH)));
    return this.regionIdData[iy * regW + ix] || 0;
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.glCanvas.clientWidth * this.dpr));
    const h = Math.max(1, Math.floor(this.glCanvas.clientHeight * this.dpr));
    if (this.glCanvas.width !== w || this.glCanvas.height !== h) {
      this.glCanvas.width = w;
      this.glCanvas.height = h;
      this.overlayCanvas.width = w;
      this.overlayCanvas.height = h;
      if (this.pack) {
        const minZ = this.getMinZoom();
        if (this.zoom < minZ) this.zoom = minZ;
        const b = this.getCameraBounds(this.zoom);
        if (this.camY < b.minY || this.camY > b.maxY || (!this.wrapX && (this.camX < b.minX || this.camX > b.maxX))) {
          this._springActive = true;
          this._lastStepTs = performance.now();
        }
      }
      this.requestRender();
    }
  }

  requestRender() {
    this._dirty = true;
    if (!this._raf) {
      this._raf = requestAnimationFrame((now) => {
        this._raf = 0;
        const animating = this._stepCameraPhysics(now);
        if (this._dirty || animating) {
          this._dirty = false;
          this.renderFrame();
          if (typeof this.onCameraChange === 'function') {
            this.onCameraChange(this.zoom / Math.max(0.5, this.dpr), this.camX, this.camY);
          }
        }
        if (animating) {
          this.requestRender();
        }
      });
    }
  }

  renderFrame() {
    const gl = this.gl;
    if (!this.texRegionId) return;
    const vw = this.glCanvas.width;
    const vh = this.glCanvas.height;
    gl.viewport(0, 0, vw, vh);

    const vis = this.getResolvedVisual();
    const s = vis.sh;
    const lk = vis.lk;
    if (vis.oceanMode === 'transparent') {
      gl.clearColor(0.0, 0.0, 0.0, 0.0);
    } else if (vis.oceanMode === 'white') {
      gl.clearColor(1.0, 1.0, 1.0, 1.0);
    } else {
      const cc = s.clearColor || [0.05, 0.08, 0.14];
      gl.clearColor(cc[0], cc[1], cc[2], 1.0);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    // 0. 集中完成全部金字塔瓦片层的 prepareFrame (页表更新与调度)，再统一 bindTex(0..15)
    const wantRelTile = vis.flatTerrain < 0.5 && this.reliefEngine.startsWith('tile:') && this.reliefPyramid && this.reliefPyramid.ready;
    if (wantRelTile) {
      this.reliefPyramid.prepareFrame(this.camX, this.camY, this.zoom, vw, vh, this.mapW, this.mapH, this.wrapX);
    }
    const relPyrInfo = wantRelTile ? this.reliefPyramid.getActiveLevelInfo() : null;

    const wantWaterTile = Boolean(this.waterPyramid && this.waterPyramid.ready);
    if (wantWaterTile) {
      this.waterPyramid.prepareFrame(this.camX, this.camY, this.zoom, vw, vh, this.mapW, this.mapH, this.wrapX);
    }
    const waterPyrInfo = wantWaterTile ? this.waterPyramid.getActiveLevelInfo() : null;

    const wantBaseTile = Boolean(this.activeBasemapTileId) && this.basemapPyramid && this.basemapPyramid.ready;
    if (wantBaseTile) {
      this.basemapPyramid.prepareFrame(this.camX, this.camY, this.zoom, vw, vh, this.mapW, this.mapH, this.wrapX);
    }
    const basePyrInfo = wantBaseTile ? this.basemapPyramid.getActiveLevelInfo() : null;

    // 1. 全屏地形/海洋/政区填色/底图滤镜 Pass
    gl.useProgram(this.terrainProg);
    const bindTex = (unit, tex, loc) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, unit);
    };
    const u = this.tu;
    bindTex(0, this.texRegionId, u.uRegionId);
    bindTex(1, this.texRegionOwner, u.uRegionOwner);
    bindTex(2, this.texCountryLut, u.uCountryLut);
    bindTex(3, this.texHeight, u.uHeight);
    bindTex(4, this.texWaterMask, u.uWaterMask);
    bindTex(5, this.texBathymetry, u.uBathymetry);
    bindTex(6, this.texInnerField || this.texWaterMask, u.uInnerField);
    bindTex(7, relPyrInfo ? this.reliefPyramid.overviewTex : (this.texReliefCycles || this.texHeight), u.uReliefCycles);
    bindTex(8,  relPyrInfo ? this.reliefPyramid.atlasTex     : this.texHeight, u.uRelPyrAtlas);
    bindTex(10, relPyrInfo ? this.reliefPyramid.pageTableTex : this.texWaterMask, u.uRelPyrPageTable);
    gl.uniform1f(u.uUseRelPyr, relPyrInfo ? 1.0 : 0.0);
    gl.uniform1f(u.uRelPyrOvOnly, (relPyrInfo && relPyrInfo.useOverviewOnly) ? 1.0 : 0.0);
    gl.uniform4f(u.uRelPyrDims,
      relPyrInfo ? relPyrInfo.width : 1, relPyrInfo ? relPyrInfo.height : 1,
      relPyrInfo ? relPyrInfo.cols : 1,  relPyrInfo ? relPyrInfo.rows : 1
    );
    gl.uniform4f(u.uRelPyrTileInfo,
      relPyrInfo ? relPyrInfo.tileSize : 512, relPyrInfo ? relPyrInfo.innerSize : 508,
      relPyrInfo ? relPyrInfo.pad : 2,        relPyrInfo ? relPyrInfo.atlasSize : 4096
    );
    gl.uniform1f(u.uRelPyrFlat, relPyrInfo ? relPyrInfo.flatValue : 0.6);

    bindTex(9,  waterPyrInfo ? this.waterPyramid.atlasTex     : this.texWaterMask, u.uWaterPyrAtlas);
    bindTex(15, waterPyrInfo ? this.waterPyramid.pageTableTex : this.texWaterMask, u.uWaterPyrPageTable);
    gl.uniform1f(u.uUseWaterPyr, waterPyrInfo ? 1.0 : 0.0);
    gl.uniform1f(u.uWaterPyrOvOnly, (waterPyrInfo && waterPyrInfo.useOverviewOnly) ? 1.0 : 0.0);
    gl.uniform4f(u.uWaterPyrDims,
      waterPyrInfo ? waterPyrInfo.width : 1, waterPyrInfo ? waterPyrInfo.height : 1,
      waterPyrInfo ? waterPyrInfo.cols : 1,  waterPyrInfo ? waterPyrInfo.rows : 1
    );
    gl.uniform4f(u.uWaterPyrTileInfo,
      waterPyrInfo ? waterPyrInfo.tileSize : 512, waterPyrInfo ? waterPyrInfo.innerSize : 508,
      waterPyrInfo ? waterPyrInfo.pad : 2,        waterPyrInfo ? waterPyrInfo.atlasSize : 4096
    );
    gl.uniform1f(u.uWaterPyrNear6k, waterPyrInfo ? waterPyrInfo.nearSpanPackPx : 9.6);

    bindTex(11, basePyrInfo ? this.basemapPyramid.atlasTex     : this.texWaterMask, u.uBasePyrAtlas);
    bindTex(12, basePyrInfo ? this.basemapPyramid.overviewTex  : this.texWaterMask, u.uBasePyrOverview);
    bindTex(13, basePyrInfo ? this.basemapPyramid.pageTableTex : this.texWaterMask, u.uBasePyrPageTable);
    gl.uniform1f(u.uUseBasePyr, basePyrInfo ? 1.0 : 0.0);
    gl.uniform1f(u.uBasePyrOvOnly, (basePyrInfo && basePyrInfo.useOverviewOnly) ? 1.0 : 0.0);
    gl.uniform4f(u.uBasePyrDims,
      basePyrInfo ? basePyrInfo.width : 1, basePyrInfo ? basePyrInfo.height : 1,
      basePyrInfo ? basePyrInfo.cols : 1,  basePyrInfo ? basePyrInfo.rows : 1
    );
    gl.uniform4f(u.uBasePyrTileInfo,
      basePyrInfo ? basePyrInfo.tileSize : 512, basePyrInfo ? basePyrInfo.innerSize : 508,
      basePyrInfo ? basePyrInfo.pad : 2,        basePyrInfo ? basePyrInfo.atlasSize : 4096
    );
    gl.uniform1f(u.uBaseImgMix, this.baseImgMix ?? 0.85);
    bindTex(14, this.texBathyRelief || this.texWaterMask, u.uBathyRelief);
    gl.uniform1f(u.uHasBathyRelief, this.hasBathyRelief ? 1.0 : 0.0);
    gl.uniform2f(u.uBathyReliefRange, this.bathyReliefRange[0], this.bathyReliefRange[1]);

    gl.uniform2f(u.uMap, this.mapW, this.mapH);
    gl.uniform2f(u.uView, vw, vh);
    gl.uniform2f(u.uCam, this.camX, this.camY);
    gl.uniform1f(u.uZoom, this.zoom);
    gl.uniform1f(u.uPx, this.dpr);
    gl.uniform1f(u.uHasBathy, this.hasBathy ? 1.0 : 0.0);
    gl.uniform1f(u.uHasInnerField, this.hasInnerField ? 1.0 : 0.0);
    const useCycles = (relPyrInfo || (this.hasCyclesRelief && this.reliefEngine === 'cycles')) ? 1.0 : 0.0;
    gl.uniform1f(u.uUseCyclesRelief, useCycles);
    gl.uniform2f(u.uCyclesRange,
      relPyrInfo ? relPyrInfo.minRel : this.cyclesRange[0],
      relPyrInfo ? relPyrInfo.maxRel : this.cyclesRange[1]
    );
    gl.uniform1f(u.uWrapX, this.wrapX ? 1.0 : 0.0);
    gl.uniform1f(u.uWaterMaskSdf, this.waterMaskSdf ? 1.0 : 0.0);
    gl.uniform1f(u.uShowWideRivers, vis.showWideRivers ? 1.0 : 0.0);
    gl.uniform1f(u.uWideRiverStyle, vis.wideRiverStyleNum);
    gl.uniform1f(u.uHideCountries, vis.hideCountries ? 1.0 : 0.0);
    gl.uniform1f(u.uHoverRegion, this.hoverRegionId || 0);
    gl.uniform1f(u.uShowLakes, vis.showLakes ? 1.0 : 0.0);

    gl.uniform3fv(u.uWaterColNorth, s.waterColNorth);
    gl.uniform3fv(u.uWaterCol, s.waterCol);
    gl.uniform3fv(u.uWaterColMid, s.waterColMid || s.waterCol);
    gl.uniform3fv(u.uWaterColSouth, s.waterColSouth || s.waterCol);
    gl.uniform3fv(u.uShelfCol, s.shelfCol);
    gl.uniform3fv(u.uWaterRimCol, s.waterRimCol);
    gl.uniform3fv(u.uLakeCol, s.lakeCol || s.shelfCol);
    gl.uniform3fv(u.uRiverCore, s.riverCore || [76.0, 128.0, 184.0]);
    gl.uniform3fv(u.uCoastCol, s.coastCol || s.riverCore || [72.0, 114.0, 134.0]);
    gl.uniform3fv(u.uMouthTint, s.mouthTint || [152.0, 174.0, 206.0]);
    gl.uniform3fv(u.uOccCustomCol, vis.occCustomRgb);

    gl.uniform1f(u.uWaterRimK, s.waterRimK);
    gl.uniform1f(u.uWaterRimSpread, s.waterRimSpread);
    gl.uniform1f(u.uSeaShelf, s.seaShelf);
    gl.uniform1f(u.uBathyMix, s.bathyMix ?? 0.65);
    gl.uniform1f(u.uOceanRelief, s.oceanRelief ?? 0.42);
    gl.uniform1f(u.uSeaGrad, s.seaGrad ?? 0.0);
    gl.uniform1f(u.uSeaGradShift, Number(vis.bmFlt?.seaGradShift || 0));
    gl.uniform1f(u.uWaterlines, s.waterlines);
    gl.uniform1f(u.uWaterlineDark, s.waterlineDark);
    gl.uniform1f(u.uWaterNoise, s.waterNoise);
    gl.uniform1f(u.uCoastOutDark, s.coastOutDark);
    gl.uniform1f(u.uCoastMode, vis.coastModeNum);
    gl.uniform1f(u.uMouthMode, vis.mouthModeNum);
    gl.uniform1f(u.uOceanMode, vis.oceanModeNum);
    gl.uniform1f(u.uCaspianAsLake, vis.caspianAsLake);
    gl.uniform1f(u.uFlatTerrain, vis.flatTerrain);
    gl.uniform1f(u.uSeaLandShadow, s.seaLandShadow ?? 0.85);
    gl.uniform1f(u.uOccMode, vis.occModeNum);
    gl.uniform1f(u.uOccDensity, vis.occDensity);
    gl.uniform1f(u.uOccAlpha, vis.occAlpha);
    gl.uniform1f(u.uRiverAlpha, lk.river_alpha ?? 0.90);
    gl.uniform1f(u.uLandLift, s.landLift);
    gl.uniform1f(u.uLandPaper, s.landPaper);
    gl.uniform1f(u.uInnerTint, s.innerTint);
    gl.uniform1f(u.uInnerWide, s.innerWide);
    gl.uniform1f(u.uReliefWarm, s.reliefWarm);
    gl.uniform1f(u.uWarmGuard, s.warmGuard);
    gl.uniform1f(u.uSeaBright, s.seaBright);
    gl.uniform1f(u.uLandPalette, vis.landPaletteNum);
    gl.uniform1f(u.uFillPattern, vis.fillPatternNum);
    gl.uniform1f(u.uSeaPattern, vis.seaPatternNum);
    gl.uniform1f(u.uTerrainStyle, vis.terrainStyleNum);
    gl.uniform1f(u.uHalftone, Number(vis.bmFlt?.halftone || 0));
    gl.uniform1f(u.uMisregister, Number(vis.bmFlt?.misregister || 0));
    gl.uniform1f(u.uInkLine, Number(vis.bmFlt?.inkLine || 0));
    gl.uniform3fv(u.uCelLitCol, vis.celLitCol);
    gl.uniform3fv(u.uCelShdCol, vis.celShdCol);

    gl.uniform1f(u.uFill, lk.fill_alpha);
    gl.uniform1f(u.uReliefK, lk.relief_strength);
    gl.uniform1f(u.uBaseDim, lk.base_dim);
    gl.uniform1f(u.uCountrySat, lk.country_saturation);
    gl.uniform1f(u.uCountryBri, lk.country_brightness);
    gl.uniform1f(u.uBright, lk.brightness);
    gl.uniform1f(u.uBlackLvl, lk.black_level);
    gl.uniform1f(u.uGamma, lk.gamma);
    gl.uniform1f(u.uSat, lk.saturation);
    gl.uniform1f(u.uBump, lk.terrain_bump);
    gl.uniform1f(u.uCoastSeam, lk.coast_seam);
    gl.uniform3f(u.uBalance, lk.balance_r, lk.balance_g, lk.balance_b);
    gl.uniform1f(u.uWarmth, Number(vis.bmFlt?.warmth || 0));
    gl.uniform1f(u.uVintage, Number(vis.bmFlt?.vintage || 0));
    gl.uniform1f(u.uVignette, Number(vis.bmFlt?.vignette || 0));
    gl.uniform1f(u.uClarity, Number(vis.bmFlt?.clarity || 0));
    const tr = this._activeTileNdcRect || [-1.0, -1.0, 2.0, 2.0];
    gl.uniform4f(u.uTileNdcRect, tr[0], tr[1], tr[2], tr[3]);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. 矢量丝带叠加 Pass（严格使用 blendFuncSeparate 防止半透明线条冲淡透明 PNG 陆地 Alpha！）
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.ribbonProg);
    const ru = this.ru;
    gl.uniform2f(ru.uView, vw, vh);
    gl.uniform2f(ru.uCam, this.camX, this.camY);
    gl.uniform1f(ru.uZoom, this.zoom);
    gl.uniform1f(ru.uPx, this.dpr);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.texWaterMask);
    gl.uniform1i(ru.uWaterMask, 4);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, waterPyrInfo ? this.waterPyramid.atlasTex : this.texWaterMask);
    gl.uniform1i(ru.uWaterPyrAtlas, 9);
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, waterPyrInfo ? this.waterPyramid.pageTableTex : this.texWaterMask);
    gl.uniform1i(ru.uWaterPyrPageTable, 15);
    gl.uniform1f(ru.uUseWaterPyr, waterPyrInfo ? 1.0 : 0.0);
    gl.uniform1f(ru.uWaterPyrOvOnly, (waterPyrInfo && waterPyrInfo.useOverviewOnly) ? 1.0 : 0.0);
    gl.uniform4f(ru.uWaterPyrDims,
      waterPyrInfo ? waterPyrInfo.width : 1, waterPyrInfo ? waterPyrInfo.height : 1,
      waterPyrInfo ? waterPyrInfo.cols : 1,  waterPyrInfo ? waterPyrInfo.rows : 1
    );
    gl.uniform4f(ru.uWaterPyrTileInfo,
      waterPyrInfo ? waterPyrInfo.tileSize : 512, waterPyrInfo ? waterPyrInfo.innerSize : 508,
      waterPyrInfo ? waterPyrInfo.pad : 2,        waterPyrInfo ? waterPyrInfo.atlasSize : 4096
    );
    gl.uniform2f(ru.uMap, this.mapW, this.mapH);
    gl.uniform1f(ru.uWrapX, this.wrapX ? 1.0 : 0.0);
    gl.uniform1f(ru.uWaterMaskSdf, this.waterMaskSdf ? 1.0 : 0.0);
    gl.uniform1f(ru.uShowLakes, vis.showLakes ? 1.0 : 0.0);
    gl.uniform1f(ru.uHideInWideRiver, (vis.showWideRivers && vis.wideRiverStyleNum > 0.5) ? 1.0 : 0.0);
    gl.uniform1f(ru.uCaspianAsLake, vis.caspianAsLake);

    const wrapShifts = [0];
    if (this.wrapX) {
      const halfVisW = (vw * 0.5) / Math.max(this.zoom, 1e-4);
      const minK = Math.floor((this.camX - halfVisW) / this.mapW);
      const maxK = Math.floor((this.camX + halfVisW) / this.mapW);
      wrapShifts.length = 0;
      for (let k = Math.max(-2, minK); k <= Math.min(2, maxK); k++) {
        wrapShifts.push(k * this.mapW);
      }
      if (!wrapShifts.length) wrapShifts.push(0);
    }

    const drawRibbon = (buf, halfWidthPx, color, alpha, mode = 0, core = [1, 1, 1], halo = [1, 0.8, 0.2], maskRivers = false, dashMode = 0.0, clipToLand = false) => {
      if (!buf || !buf.count || alpha <= 0.005) return;
      gl.uniform1f(ru.uHalfWidth, halfWidthPx);
      gl.uniform3fv(ru.uColor, color);
      gl.uniform3fv(ru.uCoreColor, core);
      gl.uniform3fv(ru.uHaloColor, halo);
      gl.uniform1f(ru.uAlpha, alpha);
      gl.uniform1f(ru.uMode, mode);
      gl.uniform1f(ru.uMaskRivers, maskRivers ? 1.0 : 0.0);
      gl.uniform1f(ru.uClipToLand, clipToLand ? 1.0 : 0.0);
      gl.uniform1f(ru.uDashMode, dashMode);
      gl.bindVertexArray(buf.vao);
      for (let si = 0; si < wrapShifts.length; si++) {
        gl.uniform1f(ru.uShiftX, wrapShifts[si]);
        gl.drawArrays(gl.TRIANGLES, 0, buf.count);
      }
    };

    const scrScale = this.dpr / Math.max(this.zoom, 0.12);
    const cssZoom = this.zoom / Math.max(this.dpr, 0.5);

    // 2.1 真实投影弯曲经纬网（透明抠底模式下跳过海面网格，保持透明海洋纯净无杂线）
    if (vis.showGraticule && vis.oceanMode !== 'transparent' && s.gridAlpha > 0.005) {
      const gc = [s.gridCol[0] / 255, s.gridCol[1] / 255, s.gridCol[2] / 255];
      drawRibbon(this.ribbons.graticuleMajor, Math.max(0.05, 0.62 * scrScale), gc, s.gridAlpha, 0, [1, 1, 1], [1, 1, 1], false, 0.0);
      if (this.zoom > 0.7 * this.dpr) {
        drawRibbon(this.ribbons.graticuleMinor, Math.max(0.04, 0.46 * scrScale), gc, s.gridAlpha * 0.45, 0, [1, 1, 1], [1, 1, 1], false, 0.0);
      }
    }

    // 2.2 五级渐粗矢量河网（远景自动切柔化综合曲线防毛刺，近景丝滑过渡至 40K 贴谷原精度）
    if (
      vis.showRivers && (
        this.ribbons.riversL0Far || this.ribbons.riversL0Near ||
        this.ribbons.riversL1aFar || this.ribbons.riversL1aNear ||
        this.ribbons.riversL1b || this.ribbons.riversL2 || this.ribbons.riversL3
      )
    ) {
      const rCore = [s.riverCore[0] / 255, s.riverCore[1] / 255, s.riverCore[2] / 255];
      const rRim  = [s.riverRim[0] / 255, s.riverRim[1] / 255, s.riverRim[2] / 255];
      const mouthSeaCol = [
        (s.riverCore[0] * 0.42 + s.waterRimCol[0] * 0.58) / 255,
        (s.riverCore[1] * 0.42 + s.waterRimCol[1] * 0.58) / 255,
        (s.riverCore[2] * 0.42 + s.waterRimCol[2] * 0.58) / 255,
      ];
      const mouthLakeCol = [
        (s.riverCore[0] * 0.35 + s.lakeCol[0] * 0.65) / 255,
        (s.riverCore[1] * 0.35 + s.lakeCol[1] * 0.65) / 255,
        (s.riverCore[2] * 0.35 + s.lakeCol[2] * 0.65) / 255,
      ];
      gl.uniform3fv(ru.uMouthSeaCol, mouthSeaCol);
      gl.uniform3fv(ru.uMouthLakeCol, mouthLakeCol);

      const smooth01 = (a, b, x) => {
        const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
        return t * t * (3 - 2 * t);
      };

      // 全幅总览时微微收纤线宽，让世界大江婉转清雅而不粗笨
      const farSlim = 0.80 + 0.20 * smooth01(0.34, 0.95, cssZoom);
      const rBaseW = Math.max(0.085, Math.min(1.55, 0.54 * Math.pow(scrScale, 0.78))) * farSlim * (lk.river_width || 1.0);
      const rAlpha = lk.river_alpha ?? 0.90;

      // 5 级河流能见度：L0 世界大江 -> L1a 洲际主干 -> L1b 区域干流 -> L2 地方中河 -> L3 40K 毛细水系
      let k0 = 1.0, k1a = 0.0, k1b = 0.0, k2 = 0.0, k3 = 0.0;
      if (vis.riverDetail === 'world') {
        k0 = 1.0;
      } else if (vis.riverDetail === 'major') {
        k0 = 1.0; k1a = 0.92;
      } else if (vis.riverDetail === 'regional') {
        k0 = 1.0; k1a = 0.96; k1b = 0.90;
      } else if (vis.riverDetail === 'medium') {
        k0 = 1.0; k1a = 0.96; k1b = 0.94; k2 = 0.90;
      } else if (vis.riverDetail === 'all') {
        k0 = 1.0; k1a = 0.98; k1b = 0.96; k2 = 0.94; k3 = 0.86;
      } else {
        k0  = 1.0;
        k1a = smooth01(0.56, 0.96, cssZoom) * 0.94;
        k1b = smooth01(0.95, 1.48, cssZoom) * 0.92;
        k2  = smooth01(1.45, 2.35, cssZoom) * 0.88;
        k3  = smooth01(2.35, 3.85, cssZoom) * 0.84;
      }

      // 远景柔化几何 <-> 近景 40K 精确贴谷几何平滑交叉切换
      const nearBlend = smooth01(0.92, 1.38, cssZoom);
      const farBlend = 1.0 - nearBlend;

      const drawLodPair = (farBuf, nearBuf, wScale, tierAlpha) => {
        if (tierAlpha <= 0.01) return;
        const hw = rBaseW * wScale;
        if (farBuf && nearBuf) {
          if (farBlend > 0.01) {
            drawRibbon(farBuf, hw, rCore, rAlpha * tierAlpha * farBlend, 2, rCore, rRim, true, 0.0);
          }
          if (nearBlend > 0.01) {
            drawRibbon(nearBuf, hw, rCore, rAlpha * tierAlpha * nearBlend, 2, rCore, rRim, true, 0.0);
          }
        } else if (nearBuf || farBuf) {
          drawRibbon(nearBuf || farBuf, hw, rCore, rAlpha * tierAlpha, 2, rCore, rRim, true, 0.0);
        }
      };

      if (k3 > 0.01 && this.ribbons.riversL3) {
        drawRibbon(this.ribbons.riversL3, rBaseW * 0.92, rCore, rAlpha * k3, 2, rCore, rRim, true, 0.0);
      }
      if (k2 > 0.01 && this.ribbons.riversL2) {
        drawRibbon(this.ribbons.riversL2, rBaseW * 0.95, rCore, rAlpha * k2, 2, rCore, rRim, true, 0.0);
      }
      if (k1b > 0.01 && this.ribbons.riversL1b) {
        drawRibbon(this.ribbons.riversL1b, rBaseW * 0.94, rCore, rAlpha * k1b, 2, rCore, rRim, true, 0.0);
      }
      drawLodPair(this.ribbons.riversL1aFar, this.ribbons.riversL1aNear, 0.96, k1a);
      drawLodPair(this.ribbons.riversL0Far, this.ribbons.riversL0Near, 1.0, k0);
    }

    // 2.3 县界 / 府界 / 省界 / 国界（屏幕像素封顶纤细制图线宽，彻底杜绝放大膨胀为粗黑棒；透明海洋严格裁剪陆内）
    if (!vis.hideCountries) {
      const clipBorders = vis.oceanMode === 'transparent';
      const cssZ = this.zoom / Math.max(0.5, this.dpr);
      const mapPerCss = 1.0 / Math.max(cssZ, 0.12);
      if (lk.cnty_border_alpha > 0.01 && cssZ > 1.15) {
        const cntyHalf = Math.min(0.36, 0.24 + 0.12 * Math.min(1.0, cssZ / 6.0)) * mapPerCss;
        drawRibbon(this.ribbons.borderCnty, cntyHalf, s.borderCnty, lk.cnty_border_alpha, 0, [1, 1, 1], [1, 1, 1], false, vis.subDashNum, clipBorders);
      }
      if (lk.pref_border_alpha > 0.01 && cssZ > 0.58) {
        const prefHalf = Math.min(0.46, 0.28 + 0.18 * Math.min(1.0, cssZ / 4.0)) * mapPerCss;
        drawRibbon(this.ribbons.borderPref, prefHalf, s.borderPref, lk.pref_border_alpha, 0, [1, 1, 1], [1, 1, 1], false, vis.subDashNum, clipBorders);
      }
      if (lk.prov_border_alpha > 0.01) {
        const provHalf = Math.min(0.62, 0.36 + 0.26 * Math.min(1.0, cssZ / 3.0)) * mapPerCss;
        drawRibbon(this.ribbons.borderProv, provHalf, s.borderProv, lk.prov_border_alpha, 0, [1, 1, 1], [1, 1, 1], false, vis.subDashNum, clipBorders);
      }
      if (vis.countryBorderStyle !== 'none') {
        const st = vis.countryBorderStyle;
        const isGlow = st === 'glow';
        const isDouble = st === 'double_cased';
        const isGroove = st === 'shadow_groove';
        const isInkBrush = st === 'ink_brush';
        const cMode = isGlow ? 1 : (isDouble ? 3 : (isGroove ? 4 : (isInkBrush ? 5 : 0)));
        const cDash = st === 'dashed' ? 1.0 : (st === 'dashdot' ? 2.0 : (st === 'dashdotdot' ? 3.0 : 0.0));
        const widthBoost = isGlow ? 1.65 : (isDouble ? 1.62 : (isGroove ? 1.85 : (isInkBrush ? 1.72 : 1.0)));
        // 屏幕像素基准：全图 ~0.85px、区域 ~1.4px、特写平滑封顶 ~1.8px，彻底告别傻大黑粗
        const baseCssHalf = 0.52 + 0.54 * Math.min(1.0, Math.pow(Math.max(0, cssZ - 0.18) / 2.8, 0.55));
        const countryW = baseCssHalf * mapPerCss * (lk.country_border_width ?? 0.82) * widthBoost;
        drawRibbon(
          this.ribbons.borderCountry,
          countryW,
          s.borderCountry,
          lk.border_alpha ?? 0.68,
          cMode,
          s.borderCore || [0.98, 0.96, 0.91],
          s.borderHalo || [1, 0.80, 0.26],
          false,
          cDash,
          clipBorders
        );
      }
    }

    gl.bindVertexArray(null);

    // 3. 2D 矢量标注叠加层（分块导出时复用全图统一布局，保证跨块文字 0 截断）
    if (this._exportOverlayCtx) {
      this._drawOverlayLayout(this.ctx2d, this._exportOverlayCtx.layout, this._exportOverlayCtx.offsetX, this._exportOverlayCtx.offsetY, vw, vh, vis);
    } else {
      this._renderOverlay2D(this.ctx2d, vw, vh, this.camX, this.camY, this.zoom, this.dpr, vis);
    }
  }

  _applyFrameFilters2D(ctx, w, h, frameFlt, isTransparent) {
    if (!frameFlt) return;
    const fVint = Number(frameFlt.vintage || 0);
    const fVig = Number(frameFlt.vignette || 0);
    // 透明海洋抠底时整体覆盖滤镜只应用于非透明区域，保持透明背景零污染
    if (fVint > 0.005) {
      ctx.save();
      ctx.globalCompositeOperation = isTransparent ? 'source-atop' : 'multiply';
      ctx.fillStyle = `rgba(232, 206, 162, ${(fVint * 0.36).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
    if (fVig > 0.005 && !isTransparent) {
      ctx.save();
      const cx = w * 0.5, cy = h * 0.5;
      const r0 = Math.min(w, h) * 0.34;
      const r1 = Math.hypot(cx, cy) * 1.04;
      const grad = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(10,8,6,${(fVig * 0.52).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  // 统一计算全图 2D 弯曲国名与城池标注布局（屏幕直渲与分块大图导出共用，确保跨块文字零截断）
  _computeOverlayLayout(ctx, fullW, fullH, camX, camY, zoom, dpr, visArg = null) {
    const vis = visArg || this.getResolvedVisual();
    const theme = vis.theme;
    const mode = vis.textTone === 'auto' ? (theme.textTone || 'dark') : vis.textTone;
    const tc = theme.textColors || {};
    const fillCol = mode === 'dark' ? (tc.darkFill || '#1d1712') : (tc.lightFill || '#f4f0e8');
    const autoStroke = mode === 'dark' ? (tc.darkStroke || 'rgb(246, 240, 226)') : (tc.lightStroke || 'rgb(12, 14, 20)');
    const strokeCol = vis.labelStrokeMode === 'custom' ? vis.labelStrokeColor : autoStroke;
    const strokeWScale = Math.max(0, Number(vis.labelStrokeWidth ?? 1.0));
    const fontPreset = vis.fontPreset || 'kangxi';
    const fontMeta = getFontPresetMeta(fontPreset);
    const fontFamily = fontMeta.family || vis.labelFont;
    const labelScale = Math.max(0.5, Math.min(2.0, Number(vis.labelScale ?? 1.0)));
    const labelCurve = Math.max(0.0, Math.min(2.0, Number(vis.labelCurve ?? 1.0)));
    const labelSpacing = Math.max(0.45, Math.min(2.0, Number(vis.labelSpacing ?? 1.0)));
    const labelShadow = Math.max(0.0, Math.min(2.0, Number(vis.labelShadow ?? 1.0)));
    const labelStrokePreset = vis.labelStrokePreset || (mode === 'dark' ? 'thin' : 'normal');
    const isExport = Boolean(this._exportOverlayCtx);

    const spriteOpts = {
      fontPreset,
      strokePreset: labelStrokePreset,
      mode,
      fillColor: fillCol,
      strokeColor: strokeCol,
      strokeWidthScale: strokeWScale,
      shadowStrength: labelShadow,
    };

    const toScr = (mx, my) => [
      fullW * 0.5 + (mx - camX) * zoom,
      fullH * 0.5 + (my - camY) * zoom,
    ];

    const wrapShifts = [0];
    if (this.wrapX) {
      const halfVisW = (fullW * 0.5) / Math.max(zoom, 1e-4);
      const minK = Math.floor((camX - halfVisW) / this.mapW);
      const maxK = Math.floor((camX + halfVisW) / this.mapW);
      wrapShifts.length = 0;
      for (let k = Math.max(-2, minK); k <= Math.min(2, maxK); k++) wrapShifts.push(k * this.mapW);
      if (!wrapShifts.length) wrapShifts.push(0);
    }

    const rectOverlapArea = (a, b) => {
      const ox = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      if (ox <= 0) return 0;
      const oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      return oy > 0 ? ox * oy : 0;
    };

    // 二次贝塞尔等弧长采样器：把每个汉字精准均匀地贴合在领土骨架曲线上
    const sampleQuadCurve = (s0x, s0y, s1x, s1y, s2x, s2y, steps = 24) => {
      const ptsX = new Float32Array(steps + 1);
      const ptsY = new Float32Array(steps + 1);
      const cumLen = new Float32Array(steps + 1);
      let acc = 0;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        const x = u * u * s0x + 2 * u * t * s1x + t * t * s2x;
        const y = u * u * s0y + 2 * u * t * s1y + t * t * s2y;
        ptsX[i] = x;
        ptsY[i] = y;
        if (i > 0) acc += Math.hypot(x - ptsX[i - 1], y - ptsY[i - 1]);
        cumLen[i] = acc;
      }
      return { ptsX, ptsY, cumLen, totalLen: acc, steps };
    };

    const evalCurveAtArc = (tbl, targetS, s0x, s0y, s1x, s1y, s2x, s2y) => {
      const { cumLen, totalLen, steps } = tbl;
      let t = 0.5;
      if (totalLen > 1e-3) {
        if (targetS <= 0) {
          t = targetS / totalLen;
        } else if (targetS >= totalLen) {
          t = 1 + (targetS - totalLen) / totalLen;
        } else {
          let lo = 0, hi = steps;
          while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (cumLen[mid] <= targetS) lo = mid;
            else hi = mid;
          }
          const seg = cumLen[hi] - cumLen[lo];
          const frac = seg > 1e-4 ? (targetS - cumLen[lo]) / seg : 0;
          t = (lo + frac) / steps;
        }
      }
      const u = 1 - t;
      const x = u * u * s0x + 2 * u * t * s1x + t * t * s2x;
      const y = u * u * s0y + 2 * u * t * s1y + t * t * s2y;
      const dx = 2 * u * (s1x - s0x) + 2 * t * (s2x - s1x);
      const dy = 2 * u * (s1y - s0y) + 2 * t * (s2y - s1y);
      let rot = Math.atan2(dy, dx);
      if (rot > Math.PI * 0.5) rot -= Math.PI;
      if (rot < -Math.PI * 0.5) rot += Math.PI;
      return { x, y, rot };
    };

    const visibleLabels = [];
    const labelBoxes = [];
    if (!vis.hideCountries && vis.showLabels && this.computedLabels.length) {
      const minShowPx = (this.wrapX ? 5.6 : 8.0) * dpr;
      const fadeEndPx = 10.5 * dpr;
      const fontW = fontMeta.weight || '400';
      const fontS = Number(fontMeta.scale || 1.0);

      for (let si = 0; si < wrapShifts.length; si++) {
        const shiftX = wrapShifts[si];
        for (let i = 0; i < this.computedLabels.length; i++) {
          const lb = this.computedLabels[i];
          const [sx, sy] = toScr(lb.x + shiftX, lb.y);
          const fontPx = lb.size * zoom * labelScale;
          if (fontPx < minShowPx) continue;
          if (sx < -720 || sx > fullW + 720 || sy < -360 || sy > fullH + 360) continue;

          const clampedPx = Math.max(9.0 * dpr, Math.min(fontPx, 86 * dpr));
          const labelAlpha = fontPx < fadeEndPx
            ? Math.max(0.56, (fontPx - minShowPx) / Math.max(1, fadeEndPx - minShowPx))
            : 1.0;

          const chars = Array.from(lb.name);
          const measPx = clampedPx * fontS;
          ctx.font = `${fontW} ${measPx.toFixed(1)}px ${fontFamily}`;
          const widths = chars.map((ch) => Math.max(measPx * 0.48, ctx.measureText(ch).width));
          const sumCharW = widths.reduce((a, b) => a + b, 0);

          // 构建屏幕空间二次贝塞尔领土骨架曲线
          const [s0x, s0y] = toScr((lb.b0x ?? (lb.x - lb.span * 0.45)) + shiftX, lb.b0y ?? lb.y);
          const [s2x, s2y] = toScr((lb.b2x ?? (lb.x + lb.span * 0.45)) + shiftX, lb.b2y ?? lb.y);
          const cdx = s2x - s0x, cdy = s2y - s0y;
          const scrChord = Math.max(8, Math.hypot(cdx, cdy));
          const nx = -cdy / scrChord, ny = cdx / scrChord;
          const effArchScr = (lb.naturalArch || 0) * zoom * labelCurve;
          const s1x = (s0x + s2x) * 0.5 + nx * effArchScr * 2.0;
          const s1y = (s0y + s2y) * 0.5 + ny * effArchScr * 2.0;

          const curveTbl = sampleQuadCurve(s0x, s0y, s1x, s1y, s2x, s2y, 24);
          const baseTrack = (lb.trackRatio ?? 0.24) * clampedPx * labelSpacing;
          const maxFitGap = chars.length > 1
            ? Math.max(clampedPx * 0.14, (curveTbl.totalLen * 0.96 - sumCharW) / (chars.length - 1))
            : 0;
          const letterGap = chars.length > 1 ? Math.min(baseTrack, Math.max(clampedPx * 0.15, maxFitGap)) : 0;
          const totalW = sumCharW + letterGap * Math.max(0, chars.length - 1);

          // 逐字沿曲线定位并构建精确屏幕包围盒（对单字切线额外弯角做柔和阻尼，让字沿优美圆弧走而不拧巴）
          const placements = [];
          const chordAng = Math.atan2(cdy, cdx);
          let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
          let curS = (curveTbl.totalLen - totalW) * 0.5;
          const halfPad = clampedPx * 0.58;
          for (let k = 0; k < chars.length; k++) {
            const cw = widths[k];
            const midS = curS + cw * 0.5;
            const pt = evalCurveAtArc(curveTbl, midS, s0x, s0y, s1x, s1y, s2x, s2y);
            let dRot = pt.rot - chordAng;
            if (dRot > Math.PI * 0.5) dRot -= Math.PI;
            if (dRot < -Math.PI * 0.5) dRot += Math.PI;
            const smoothRot = chordAng + dRot * 0.72;
            placements.push({ ch: chars[k], x: pt.x, y: pt.y, rot: smoothRot });
            if (pt.x - halfPad < bMinX) bMinX = pt.x - halfPad;
            if (pt.x + halfPad > bMaxX) bMaxX = pt.x + halfPad;
            if (pt.y - halfPad < bMinY) bMinY = pt.y - halfPad;
            if (pt.y + halfPad > bMaxY) bMaxY = pt.y + halfPad;
            curS += cw + letterGap;
          }

          const box = [bMinX, bMinY, bMaxX, bMaxY];
          const myArea = Math.max(1, (box[2] - box[0]) * (box[3] - box[1]));
          let blockedByLabel = false;
          for (let b = 0; b < labelBoxes.length; b++) {
            const ov = rectOverlapArea(box, labelBoxes[b]);
            if (ov > myArea * 0.34) {
              blockedByLabel = true;
              break;
            }
          }
          if (blockedByLabel) continue;

          labelBoxes.push(box);
          visibleLabels.push({ lb, clampedPx, labelAlpha, placements, box });
        }
      }
    }

    const visibleCities = [];
    if (vis.showCities && this.cities.length) {
      const cssZ = zoom / Math.max(0.5, dpr);
      // 洲际大视角（<1.15x）保持清爽只显国都，推近至区域图（>=1.15x）再浮现省会名城，彻底避免欧洲/东亚城池麻子脸
      const showPref = vis.cityLevel === 'pref' && cssZ > 1.85;
      const showProv = vis.cityLevel !== 'capital' && cssZ > 1.15;
      const prio = { capital: 0, prov: 1, pref: 2 };
      if (!this._sortedCities || this._sortedCitiesSrc !== this.cities) {
        this._sortedCities = [...this.cities].sort((a, b) => (prio[a.kind] ?? 3) - (prio[b.kind] ?? 3));
        this._sortedCitiesSrc = this.cities;
      }
      const cityBoxes = [];
      const padBox = 5.0 * dpr;
      const cityFontW = fontMeta.weight || '400';

      for (let i = 0; i < this._sortedCities.length; i++) {
        const c = this._sortedCities[i];
        if (c.kind === 'pref' && !showPref) continue;
        if (c.kind === 'prov' && !showProv) continue;
        const isCap = c.kind === 'capital';
        const isProv = c.kind === 'prov';
        const r = (isCap ? 3.4 : isProv ? 2.3 : 1.7) * dpr;
        const fSize = Math.round((isCap ? 11.4 : isProv ? 10.0 : 8.8) * dpr * Math.pow(labelScale, 0.45));
        ctx.font = `${cityFontW} ${fSize}px ${fontFamily}`;
        const tw = ctx.measureText(c.name).width;
        const hh = fSize * 0.56;
        const gap = r + 3.8 * dpr;

        for (let si = 0; si < wrapShifts.length; si++) {
          const [sx, sy] = toScr(c.x + wrapShifts[si], c.y);
          if (sx < -80 || sx > fullW + 80 || sy < -40 || sy > fullH + 40) continue;

          const dotBox = [sx - r - padBox * 0.6, sy - r - padBox * 0.6, sx + r + padBox * 0.6, sy + r + padBox * 0.6];
          let dotHitCity = false;
          for (let b = 0; b < cityBoxes.length; b++) {
            if (rectOverlapArea(dotBox, cityBoxes[b]) > 0) {
              dotHitCity = true;
              break;
            }
          }
          if (dotHitCity) continue;

          // 8 方位候选（含上下微偏），让首都名灵活避让弯曲国名，不再糊在国名笔画上
          const farGap = gap + 6.5 * dpr;
          const candidates = [
            { align: 'left',   tx: sx + gap, ty: sy,                       box: [sx + r + 1 * dpr, sy - hh - padBox * 0.5, sx + gap + tw + padBox, sy + hh + padBox * 0.5] },
            { align: 'center', tx: sx,       ty: sy - r - hh - 2.5 * dpr,  box: [sx - tw * 0.5 - padBox, sy - r - 2 * hh - 4 * dpr, sx + tw * 0.5 + padBox, sy - r] },
            { align: 'center', tx: sx,       ty: sy + r + hh + 2.5 * dpr,  box: [sx - tw * 0.5 - padBox, sy + r, sx + tw * 0.5 + padBox, sy + r + 2 * hh + 4 * dpr] },
            { align: 'right',  tx: sx - gap, ty: sy,                       box: [sx - gap - tw - padBox, sy - hh - padBox * 0.5, sx - r - 1 * dpr, sy + hh + padBox * 0.5] },
            { align: 'left',   tx: sx + gap, ty: sy - hh - 3.5 * dpr,      box: [sx + r + 1 * dpr, sy - 2 * hh - 4 * dpr, sx + gap + tw + padBox, sy - 2 * dpr] },
            { align: 'left',   tx: sx + gap, ty: sy + hh + 3.5 * dpr,      box: [sx + r + 1 * dpr, sy + 2 * dpr, sx + gap + tw + padBox, sy + 2 * hh + 4 * dpr] },
            { align: 'right',  tx: sx - gap, ty: sy - hh - 3.5 * dpr,      box: [sx - gap - tw - padBox, sy - 2 * hh - 4 * dpr, sx - r - 1 * dpr, sy - 2 * dpr] },
            { align: 'center', tx: sx,       ty: sy + farGap + hh,         box: [sx - tw * 0.5 - padBox, sy + farGap, sx + tw * 0.5 + padBox, sy + farGap + 2 * hh + 2 * dpr] },
          ];

          let chosen = null;
          let bestOverlap = Infinity;
          for (let k = 0; k < candidates.length; k++) {
            const cand = candidates[k];
            let hitCity = false;
            for (let b = 0; b < cityBoxes.length; b++) {
              if (rectOverlapArea(cand.box, cityBoxes[b]) > 0) { hitCity = true; break; }
            }
            if (hitCity) continue;
            let ovLabel = 0;
            for (let b = 0; b < labelBoxes.length; b++) ovLabel += rectOverlapArea(cand.box, labelBoxes[b]);
            if (ovLabel === 0) { chosen = cand; bestOverlap = 0; break; }
            if (ovLabel < bestOverlap) { bestOverlap = ovLabel; chosen = cand; }
          }

          if (!chosen) continue;
          const myBoxArea = Math.max(1, (chosen.box[2] - chosen.box[0]) * (chosen.box[3] - chosen.box[1]));
          // 除国都外严格避让国名；国都若在远景实在避不开且严重压字（>42%重叠），也暂隐文字保国名清朗
          if (!isCap && bestOverlap > 0) continue;
          if (isCap && cssZ < 1.35 && bestOverlap > myBoxArea * 0.42) continue;

          cityBoxes.push(dotBox);
          cityBoxes.push(chosen.box);
          const unionBox = [
            Math.min(dotBox[0], chosen.box[0]),
            Math.min(dotBox[1], chosen.box[1]),
            Math.max(dotBox[2], chosen.box[2]),
            Math.max(dotBox[3], chosen.box[3]),
          ];
          visibleCities.push({ name: c.name, isCap, isProv, sx, sy, r, fSize, chosen, unionBox });
        }
      }
    }

    return {
      mode,
      fillCol,
      strokeCol,
      strokeWScale,
      fontFamily,
      fontWeight: fontMeta.weight || '400',
      spriteOpts,
      isExport,
      dpr,
      visibleLabels,
      visibleCities,
    };
  }

  _drawOverlayLayout(ctx, layout, offX, offY, tileW, tileH, vis, applyLiveFilters = false) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, tileW, tileH);
    const {
      mode,
      fillCol,
      strokeCol,
      strokeWScale,
      fontFamily,
      fontWeight,
      spriteOpts,
      isExport,
      dpr,
      visibleLabels,
      visibleCities,
    } = layout;
    const isDarkText = mode === 'dark';
    const margin = 80 * dpr;
    const minX = offX - margin, maxX = offX + tileW + margin;
    const minY = offY - margin, maxY = offY + tileH + margin;

    ctx.save();
    ctx.translate(-offX, -offY);

    // 1. 历史城池（克制雅致的舆图点标与轻柔纸晕文字，不再与国名争抢重心）
    if (visibleCities.length) {
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (let i = 0; i < visibleCities.length; i++) {
        const it = visibleCities[i];
        const ub = it.unionBox;
        if (ub[2] < minX || ub[0] > maxX || ub[3] < minY || ub[1] > maxY) continue;
        ctx.save();
        ctx.beginPath();
        ctx.arc(it.sx, it.sy, it.r, 0, Math.PI * 2);
        ctx.fillStyle = it.isCap ? '#c93c3c' : it.isProv ? '#f4ecd8' : 'rgba(244,236,216,0.82)';
        ctx.fill();
        ctx.lineWidth = (it.isCap ? 1.4 : 1.0) * dpr;
        ctx.strokeStyle = 'rgba(20, 18, 22, 0.85)';
        ctx.stroke();
        if (it.isCap) {
          ctx.beginPath();
          ctx.arc(it.sx, it.sy, it.r * 1.52, 0, Math.PI * 2);
          ctx.lineWidth = 0.9 * dpr;
          ctx.strokeStyle = isDarkText ? 'rgba(28, 24, 20, 0.55)' : 'rgba(245, 240, 230, 0.65)';
          ctx.stroke();
        }
        ctx.font = `${fontWeight} ${it.fSize}px ${fontFamily}`;
        ctx.textAlign = it.chosen.align;
        if (strokeWScale > 0.01 && spriteOpts.strokePreset !== 'none') {
          ctx.save();
          ctx.globalAlpha = isDarkText ? 0.68 : 0.62;
          ctx.lineWidth = (it.isCap ? 2.4 : 2.0) * dpr * Math.min(1.3, strokeWScale);
          ctx.strokeStyle = strokeCol;
          ctx.shadowColor = strokeCol;
          ctx.shadowBlur = 2.0 * dpr;
          ctx.strokeText(it.name, it.chosen.tx, it.chosen.ty);
          ctx.restore();
        }
        ctx.globalAlpha = it.isCap ? 0.90 : 0.78;
        ctx.fillStyle = fillCol;
        ctx.fillText(it.name, it.chosen.tx, it.chosen.ty);
        ctx.restore();
      }
    }

    // 2. TNO 级康熙内府简领土骨架弯曲国名（单字高清单字精灵贴图：纯外描边 + 柔纸光晕 + 立体落影）
    if (visibleLabels.length) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      for (let i = 0; i < visibleLabels.length; i++) {
        const { clampedPx, labelAlpha, placements, box } = visibleLabels[i];
        if (box[2] < minX || box[0] > maxX || box[3] < minY || box[1] > maxY) continue;
        ctx.save();
        ctx.globalAlpha = labelAlpha;
        for (let k = 0; k < placements.length; k++) {
          const p = placements[k];
          const sp = getLabelGlyphSprite(p.ch, clampedPx, spriteOpts, isExport);
          if (!sp) continue;
          const scale = clampedPx / sp.renderPx;
          const drawSize = sp.size * scale;
          const halfDraw = drawSize * 0.5;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.drawImage(sp.canvas, -halfDraw, -halfDraw, drawSize, drawSize);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();

    if (applyLiveFilters) {
      const fr = vis.frFlt;
      if (fr && (Math.abs((fr.contrast ?? 1) - 1) > 0.01 || (fr.vintage ?? 0) > 0.005 || (fr.vignette ?? 0) > 0.005)) {
        const stageEl = this.glCanvas.parentElement;
        if (stageEl) {
          stageEl.style.filter = Math.abs((fr.contrast ?? 1) - 1) > 0.01 ? `contrast(${Number(fr.contrast).toFixed(3)})` : '';
        }
        this._applyFrameFilters2D(ctx, tileW, tileH, fr, vis.oceanMode === 'transparent');
      } else if (this.glCanvas.parentElement?.style.filter) {
        this.glCanvas.parentElement.style.filter = '';
      }
    }
  }

  _renderOverlay2D(ctx, vw, vh, camX, camY, zoom, dpr, visArg = null) {
    const vis = visArg || this.getResolvedVisual();
    const layout = this._computeOverlayLayout(ctx, vw, vh, camX, camY, zoom, dpr, vis);
    this._drawOverlayLayout(ctx, layout, 0, 0, vw, vh, vis, true);
  }

  // 查询当前设备浏览器单画布上限与 40K 源底图尺寸
  getExportCapabilities() {
    const maxDim = Math.min(
      this.maxTextureSize || 8192,
      this.maxRenderbufferSize || 8192,
      (this.maxViewportDims && this.maxViewportDims[0]) || 8192,
      (this.maxViewportDims && this.maxViewportDims[1]) || 8192,
      16384
    );
    const nativeW = this.reliefPyramid?.meta?.width || this.waterPyramid?.meta?.width || this.mapW;
    const nativeH = this.reliefPyramid?.meta?.height || this.waterPyramid?.meta?.height || this.mapH;
    return {
      maxDim,
      maxPixels: 120000000, // 约 1.2 亿像素浏览器内安全直拼上限；更大自动转本地服务端分块直拼
      maxServerDim: 45000,
      nativeW,
      nativeH,
      maxTextureSize: this.maxTextureSize,
      maxRenderbufferSize: this.maxRenderbufferSize,
    };
  }

  // 自动分块渲染与无缝拼接导出引擎：
  // 1. 每块不超过 2048×2048，彻底突破 64 块 GPU 瓦片槽位上限，保证任意大面积均为满血 40K 精度；
  // 2. 支持「高清展开更多细节 (hd，默认)」与「严格按屏幕观感等比放大 (wysiwyg)」；
  // 3. 支持临时内容勾选覆盖（文字/政区/透明海洋），导完自动恢复主界面零变动；
  // 4. 常规尺寸在浏览器内直接拼成完整大图下载；超大尺寸（如 20K~40K）自动走本地服务写盘拼图。
  async exportImage({
    mode = 'view',           // 'view' | 'crop' | 'full'
    cropRect = null,         // { x0, y0, x1, y1 } (底图像素坐标，支持 wrapX 跨越)
    width = 0,
    height = 0,
    scale = 1,
    format = 'jpeg',         // 'jpeg' | 'png'
    quality = 0.90,
    detailMode = 'hd',       // 'hd' (默认高清展开更多细节) | 'wysiwyg' (严格按屏幕比例放大)
    tempOverrides = null,    // { showLabels, hideCountries, transparentOcean }
    serverStitch = false,    // 是否允许超大尺寸走本地服务端硬盘直拼
    filePrefix = 'AtlasInk_Jade',
    timeoutMs = 15000,
    forcePartialTiles = false,
    signal = null,           // { cancelled: false }
    onProgress = () => {},
  } = {}) {
    const prevW = this.glCanvas.width, prevH = this.glCanvas.height;
    const prevCamX = this.camX, prevCamY = this.camY, prevZoom = this.zoom, prevDpr = this.dpr;
    const prevHover = this.hoverRegionId;
    const prevTempOv = this._exportTempOverrides;
    const prevTileNdc = this._activeTileNdcRect;
    const prevExpOv = this._exportOverlayCtx;

    this._exportTempOverrides = tempOverrides || null;
    const vis = this.getResolvedVisual();
    // 导出高清大图前确保内置康熙内府简等字体 100% 装载完毕
    await ensureLabelFontLoaded(vis.fontPreset);
    const isTransparentOcean = vis.oceanMode === 'transparent';
    const effFormat = (format === 'png' || isTransparentOcean) ? 'png' : 'jpeg';
    const mime = effFormat === 'png' ? 'image/png' : 'image/jpeg';
    const q = Math.max(0.5, Math.min(1.0, Number(quality) || 0.90));

    let tw, th, targetCamX, targetCamY, targetZoom, targetDpr;
    const screenCssZoom = prevZoom / Math.max(0.5, prevDpr);

    if (mode === 'view') {
      tw = prevW;
      th = prevH;
      targetCamX = prevCamX;
      targetCamY = prevCamY;
      targetZoom = prevZoom;
      targetDpr = prevDpr;
    } else if (mode === 'crop' && cropRect) {
      const spanW = Math.max(1, cropRect.x1 - cropRect.x0);
      const spanH = Math.max(1, cropRect.y1 - cropRect.y0);
      tw = Math.max(64, Math.round(width || spanW));
      th = Math.max(64, Math.round(height || Math.round(tw * (spanH / spanW))));
      targetCamX = (cropRect.x0 + cropRect.x1) * 0.5;
      targetCamY = (cropRect.y0 + cropRect.y1) * 0.5;
      targetZoom = tw / spanW;
      if (detailMode === 'wysiwyg') {
        targetDpr = Math.max(1.0, targetZoom / Math.max(0.12, screenCssZoom));
      } else {
        // 高清展开更多细节：随最终输出像素密度温和缩放字号/线宽，让更细小的河流和城池自然呈现
        targetDpr = Math.max(1.0, Math.min(1.65, tw / 3600));
      }
    } else {
      tw = Math.max(64, Math.round(width || this.mapW * scale));
      th = Math.max(64, Math.round(height || this.mapH * scale));
      targetCamX = this.mapW * 0.5;
      targetCamY = this.mapH * 0.5;
      targetZoom = tw / this.mapW;
      targetDpr = detailMode === 'wysiwyg'
        ? Math.max(1.0, targetZoom / Math.max(0.12, screenCssZoom))
        : Math.max(1.0, Math.min(1.8, tw / 4200));
    }

    const caps = this.getExportCapabilities();
    const exceedsBrowserCanvas = tw > caps.maxDim || th > caps.maxDim || (tw * th) > caps.maxPixels;
    const useServerStitch = exceedsBrowserCanvas && serverStitch;

    const restoreViewport = () => {
      this._exportTempOverrides = prevTempOv;
      this._activeTileNdcRect = prevTileNdc;
      this._exportOverlayCtx = prevExpOv;
      this.glCanvas.width = prevW;
      this.glCanvas.height = prevH;
      this.overlayCanvas.width = prevW;
      this.overlayCanvas.height = prevH;
      this.camX = prevCamX;
      this.camY = prevCamY;
      this.zoom = prevZoom;
      this.dpr = prevDpr;
      this.hoverRegionId = prevHover;
      this.renderFrame();
    };

    if (exceedsBrowserCanvas && !serverStitch) {
      restoreViewport();
      return {
        ok: false,
        errorType: 'EXCEEDS_GPU_LIMIT',
        requested: [tw, th],
        maxDim: caps.maxDim,
        maxPixels: caps.maxPixels,
        message: `请求的尺寸 (${tw} × ${th}) 超出当前浏览器单张图片内存上限（单边 ≤ ${caps.maxDim} 像素，总像素 ≤ ${(caps.maxPixels / 1e6).toFixed(0)} 百万），且当前未连接本地大图拼图服务。请调小尺寸或使用本地服务运行编辑器。`,
      };
    }

    if (tw > caps.maxServerDim || th > caps.maxServerDim) {
      restoreViewport();
      return {
        ok: false,
        errorType: 'EXCEEDS_GPU_LIMIT',
        requested: [tw, th],
        message: `导出尺寸 (${tw} × ${th}) 超过最大允许边长 (${caps.maxServerDim} 像素)，请适当调小尺寸。`,
      };
    }

    try {
      const TILE_CORE = 2048;
      const cols = Math.ceil(tw / TILE_CORE);
      const rows = Math.ceil(th / TILE_CORE);
      const totalTiles = cols * rows;

      // 计算底图柔焦强度与跨块护边，防止分块边界出现柔焦亮暗缝
      const clarity = Number(vis.bmFlt?.clarity || 0);
      const blurPx = clarity < -0.01 ? (-clarity * 2.2 * Math.max(1, targetDpr / Math.max(1, prevDpr))) : 0;
      const blurPad = (totalTiles > 1 && blurPx > 0.05) ? Math.min(48, Math.ceil(blurPx * 3.0)) : 0;

      // 预先为整张导出图统一排布弯曲国名与城池，确保跨块文字零截断、零重影
      onProgress(`正在为 ${tw} × ${th} 画面规划文字与城池排布…`);
      const layoutCanvas = document.createElement('canvas');
      layoutCanvas.width = 4;
      layoutCanvas.height = 4;
      const globalLayout = this._computeOverlayLayout(layoutCanvas.getContext('2d'), tw, th, targetCamX, targetCamY, targetZoom, targetDpr, vis);

      let outCanvas = null;
      let outCtx = null;
      let serverJobId = null;
      const bgHex = vis.oceanMode === 'white' ? '#ffffff' : '#0e0e10';

      if (useServerStitch) {
        onProgress(`超大尺寸 (${tw} × ${th}) · 已切换至本地硬盘自动拼图模式…`);
        const startResp = await fetch('/api/export/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            width: tw, height: th, format: effFormat, quality: q,
            transparent: isTransparentOcean, bgHex, filePrefix,
          }),
        });
        const startJson = await startResp.json();
        if (!startResp.ok || !startJson.ok) throw new Error(startJson.error || '无法启动本地大图拼图服务');
        serverJobId = startJson.jobId;
      } else {
        outCanvas = document.createElement('canvas');
        outCanvas.width = tw;
        outCanvas.height = th;
        outCtx = outCanvas.getContext('2d');
        if (effFormat === 'jpeg') {
          outCtx.fillStyle = bgHex;
          outCtx.fillRect(0, 0, tw, th);
        } else {
          outCtx.clearRect(0, 0, tw, th);
        }
      }

      // 复用单块合成暂存画布
      const tileComp = document.createElement('canvas');
      const tileCompCtx = tileComp.getContext('2d');
      const blurTemp = blurPx > 0.05 ? document.createElement('canvas') : null;
      const blurTempCtx = blurTemp ? blurTemp.getContext('2d') : null;

      let doneTiles = 0;
      const allTileChecks = [];

      for (let ty = 0; ty < rows; ty++) {
        const y0 = ty * TILE_CORE;
        const ch = Math.min(TILE_CORE, th - y0);
        for (let tx = 0; tx < cols; tx++) {
          if (signal?.cancelled) {
            restoreViewport();
            return { ok: false, errorType: 'CANCELLED', message: '已取消导出' };
          }
          const x0 = tx * TILE_CORE;
          const cw = Math.min(TILE_CORE, tw - x0);
          const rw = cw + blurPad * 2;
          const rh = ch + blurPad * 2;

          doneTiles++;
          onProgress(
            totalTiles > 1
              ? `正在渲染第 ${doneTiles} / ${totalTiles} 块高清画面（${tw} × ${th}）…`
              : `正在加载 40K 高清瓦片并渲染（${tw} × ${th}）…`
          );

          // 精确对齐当前分块在整图中的地图中心坐标与全局暗角 NDC 区间
          const tileCenterFullX = x0 + cw * 0.5;
          const tileCenterFullY = y0 + ch * 0.5;
          const tileCamX = targetCamX + (tileCenterFullX - tw * 0.5) / targetZoom;
          const tileCamY = targetCamY + (tileCenterFullY - th * 0.5) / targetZoom;

          const ndcX0 = -1.0 + (2.0 * (x0 - blurPad)) / tw;
          const ndcW = (2.0 * rw) / tw;
          const ndcY0 = 1.0 - (2.0 * (y0 + ch + blurPad)) / th;
          const ndcH = (2.0 * rh) / th;
          this._activeTileNdcRect = [ndcX0, ndcY0, ndcW, ndcH];

          this.glCanvas.width = rw;
          this.glCanvas.height = rh;
          this.overlayCanvas.width = rw;
          this.overlayCanvas.height = rh;
          this.camX = tileCamX;
          this.camY = tileCamY;
          this.zoom = targetZoom;
          this.dpr = targetDpr;
          this.hoverRegionId = 0;
          this._exportOverlayCtx = { layout: globalLayout, offsetX: x0 - blurPad, offsetY: y0 - blurPad };

          // 逐块严格核实 40K 高清瓦片加载完毕（单块最多约 25 块瓦片，永远不溢出 64 槽图集！）
          const tileChecks = [];
          if (vis.flatTerrain < 0.5 && this.reliefEngine.startsWith('tile:') && this.reliefPyramid?.ready) {
            const r = await this.reliefPyramid.ensureReadyForFrame(tileCamX, tileCamY, targetZoom, rw, rh, this.mapW, this.mapH, this.wrapX, timeoutMs);
            tileChecks.push({ layer: '40K 光追山影', ...r });
          }
          if (this.activeBasemapTileId && this.basemapPyramid?.ready) {
            const r = await this.basemapPyramid.ensureReadyForFrame(tileCamX, tileCamY, targetZoom, rw, rh, this.mapW, this.mapH, this.wrapX, timeoutMs);
            tileChecks.push({ layer: '彩色精细底图', ...r });
          }
          if (this.waterPyramid?.ready) {
            const r = await this.waterPyramid.ensureReadyForFrame(tileCamX, tileCamY, targetZoom, rw, rh, this.mapW, this.mapH, this.wrapX, timeoutMs);
            tileChecks.push({ layer: '40K 海岸与水体', ...r });
          }
          allTileChecks.push(...tileChecks);
          const incomplete = tileChecks.filter((c) => !c.ready);
          if (incomplete.length > 0 && !forcePartialTiles) {
            restoreViewport();
            return {
              ok: false,
              errorType: 'TILES_INCOMPLETE',
              requested: [tw, th],
              tileChecks,
              incomplete,
            };
          }

          this.renderFrame();

          // 合成当前分块芯区（cw × ch）
          tileComp.width = cw;
          tileComp.height = ch;
          if (effFormat === 'jpeg') {
            tileCompCtx.fillStyle = bgHex;
            tileCompCtx.fillRect(0, 0, cw, ch);
          } else {
            tileCompCtx.clearRect(0, 0, cw, ch);
          }

          if (blurPx > 0.05 && blurTemp && blurTempCtx) {
            blurTemp.width = rw;
            blurTemp.height = rh;
            blurTempCtx.clearRect(0, 0, rw, rh);
            blurTempCtx.save();
            blurTempCtx.filter = `blur(${blurPx.toFixed(2)}px)`;
            blurTempCtx.drawImage(this.glCanvas, 0, 0);
            blurTempCtx.restore();
            if (isTransparentOcean) {
              blurTempCtx.save();
              blurTempCtx.globalCompositeOperation = 'destination-in';
              blurTempCtx.drawImage(this.glCanvas, 0, 0);
              blurTempCtx.restore();
            }
            tileCompCtx.drawImage(blurTemp, blurPad, blurPad, cw, ch, 0, 0, cw, ch);
          } else {
            tileCompCtx.drawImage(this.glCanvas, blurPad, blurPad, cw, ch, 0, 0, cw, ch);
          }

          // 叠加清晰锐利的 2D 文字与城池
          tileCompCtx.drawImage(this.overlayCanvas, blurPad, blurPad, cw, ch, 0, 0, cw, ch);

          // 若启用了整体画面滤镜（仅影响非透明部分，避免块状暗角，整体暗角留到整图后处理或服务端外做）
          const frVint = Number(vis.frFlt?.vintage || 0);
          if (frVint > 0.005) {
            tileCompCtx.save();
            tileCompCtx.globalCompositeOperation = isTransparentOcean ? 'source-atop' : 'multiply';
            tileCompCtx.fillStyle = `rgba(232, 206, 162, ${(frVint * 0.36).toFixed(3)})`;
            tileCompCtx.fillRect(0, 0, cw, ch);
            tileCompCtx.restore();
          }

          if (useServerStitch) {
            const tileBlob = await new Promise((resolve, reject) => {
              tileComp.toBlob((b) => (b ? resolve(b) : reject(new Error('分块编码失败'))), 'image/png');
            });
            const upResp = await fetch(`/api/export/tile?jobId=${encodeURIComponent(serverJobId)}&x=${x0}&y=${y0}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: tileBlob,
            });
            if (!upResp.ok) throw new Error('上传分块至本地拼图服务失败');
          } else {
            outCtx.drawImage(tileComp, x0, y0);
          }

          // 让出主线程一帧，保证加载进度文字实时刷新不卡死
          await new Promise((r) => setTimeout(r, 4));
        }
      }

      if (useServerStitch) {
        onProgress(`全部 ${totalTiles} 块渲染完毕，正在本地硬盘无缝拼接 ${tw} × ${th} 成品图…`);
        const finResp = await fetch('/api/export/finish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: serverJobId }),
        });
        const finJson = await finResp.json();
        restoreViewport();
        if (!finResp.ok || !finJson.ok) {
          throw new Error(finJson.error || '本地拼图失败');
        }
        return {
          ok: true,
          serverStitched: true,
          downloadUrl: finJson.downloadUrl,
          savedPath: finJson.savedPath,
          fileName: finJson.fileName,
          width: finJson.width,
          height: finJson.height,
          bytes: finJson.bytes,
          format: effFormat,
          mime,
          quality: effFormat === 'jpeg' ? q : null,
          transparentOcean: isTransparentOcean,
          tileCount: totalTiles,
        };
      }

      // 浏览器内拼接：补齐整体画面暗角与对比度（一次性作用于整图，彻底杜绝块状接缝！）
      const frVig = Number(vis.frFlt?.vignette || 0);
      if (frVig > 0.005 && !isTransparentOcean) {
        this._applyFrameFilters2D(outCtx, tw, th, { vintage: 0, vignette: frVig }, false);
      }
      const frContrast = Number(vis.frFlt?.contrast ?? 1.0);
      if (Math.abs(frContrast - 1.0) > 0.01) {
        const tmp = document.createElement('canvas');
        tmp.width = tw;
        tmp.height = th;
        const tctx = tmp.getContext('2d');
        tctx.filter = `contrast(${frContrast.toFixed(3)})`;
        tctx.drawImage(outCanvas, 0, 0);
        outCtx.clearRect(0, 0, tw, th);
        outCtx.drawImage(tmp, 0, 0);
      }

      onProgress(`正在生成最终图片文件（${tw} × ${th}）…`);
      const blob = await new Promise((resolve, reject) => {
        outCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片编码失败（浏览器内存不足，可适当调小尺寸）'))), mime, effFormat === 'jpeg' ? q : undefined);
      });

      restoreViewport();
      return {
        ok: true,
        blob,
        width: tw,
        height: th,
        bytes: blob.size,
        format: effFormat,
        mime,
        quality: effFormat === 'jpeg' ? q : null,
        transparentOcean: isTransparentOcean,
        tileCount: totalTiles,
        tileChecks: allTileChecks,
      };
    } catch (err) {
      restoreViewport();
      return {
        ok: false,
        errorType: 'RENDER_ERROR',
        message: err?.message || '导出过程中发生异常',
      };
    }
  }

  // 兼容旧调用签名
  async exportPNG({ fullMap = false, scale = 1 } = {}) {
    const res = await this.exportImage({ mode: fullMap ? 'full' : 'view', scale, format: 'png', forcePartialTiles: true });
    if (!res.ok) throw new Error(res.message || '导出失败');
    return URL.createObjectURL(res.blob);
  }
}
