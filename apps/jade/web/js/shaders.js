'use strict';

// 独立历史 GIS 地图编辑器 · 原生零混淆 WebGL2 着色器集

export const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vNdc = p;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const TERRAIN_FS = `#version 300 es
precision highp float;

in vec2 vNdc;
out vec4 frag;

uniform sampler2D uRegionId;     // RGB8 精确地块 ID (id = R + G*256 + B*65536), NEAREST
uniform sampler2D uRegionOwner;  // RGBA8 256x256 LUT: R/G = ownerId(16bit), B/A = occId(16bit), NEAREST
uniform sampler2D uCountryLut;   // RGBA8 256x16 势力配色表 (id -> rgb, a=fill), NEAREST
uniform sampler2D uHeight;       // R8 15s 精细地形高度 (LINEAR + MIPMAP)
uniform sampler2D uWaterMask;    // R=陆地抗锯齿掩膜, G=海岸距离场(0海岸..1深海), B=内陆湖泊掩膜 (LINEAR)
uniform sampler2D uBathymetry;   // R8 GEBCO 真实海洋浅海度 (1=极浅滩, 0=深海) (LINEAR)
uniform sampler2D uInnerField;   // RG8 半分真高斯距离场: R=精确窄距离, G=丝滑宽羽化内晕 (LINEAR)
uniform sampler2D uReliefCycles; // R8 Blender Cycles 单图离线光追山影 (LINEAR + MIPMAP)

// 40K 多级金字塔流式瓦片图集 (Tile Atlas + Page Table) — 支持光追山影、彩色底图与 40K 海岸湖泊三形态（总纹理严格 <= 16 槽位）
uniform sampler2D uRelPyrAtlas;      // Unit 8 (常驻 overview 复用 Unit 7 uReliefCycles)
uniform sampler2D uRelPyrPageTable;  // Unit 10
uniform float uUseRelPyr;            // 1.0 = 使用金字塔瓦片流式光追山影
uniform float uRelPyrOvOnly;         // 1.0 = 远景直接采样常驻 overview
uniform vec4  uRelPyrDims;           // (levelW, levelH, cols, rows)
uniform vec4  uRelPyrTileInfo;       // (tileSize, innerSize, pad, atlasSize)
uniform float uRelPyrFlat;           // 跳过空块时的精确平地编码值 (默认 153/255)

// 40K 逐像元流式海岸与历史湖泊 SDF 瓦片层（常驻 overview 复用 Unit 4 uWaterMask 16K SDF）
uniform sampler2D uWaterPyrAtlas;     // Unit 9
uniform sampler2D uWaterPyrPageTable; // Unit 15
uniform float uUseWaterPyr;           // 1.0 = 已加载 40K 流式海岸/湖泊金字塔
uniform float uWaterPyrOvOnly;        // 1.0 = 远景/中景直接走 16K 常驻 water_mask
uniform vec4  uWaterPyrDims;          // (levelW, levelH, cols, rows)
uniform vec4  uWaterPyrTileInfo;      // (tileSize, innerSize, pad, atlasSize)
uniform float uWaterPyrNear6k;        // 40K 瓦片 G 通道满程对应的 6K 物理距离 (默认 9.6)

uniform sampler2D uBasePyrAtlas;
uniform sampler2D uBasePyrOverview;
uniform sampler2D uBasePyrPageTable;
uniform float uUseBasePyr;       // 1.0 = 启用 40K 彩色精细底图瓦片层
uniform float uBasePyrOvOnly;
uniform vec4  uBasePyrDims;
uniform vec4  uBasePyrTileInfo;
uniform float uBaseImgMix;       // 彩色精细底图在陆地基底中的显露融合度 (0..1)

uniform sampler2D uBathyRelief;  // R8 GEBCO 2026 海底光追浮雕 (LINEAR + MIPMAP)
uniform float uHasBathyRelief;
uniform vec2  uBathyReliefRange; // (minRel, maxRel) 默认 (0.40, 1.40)

uniform vec2 uMap;               // 底图像素尺寸 (W, H)
uniform vec2 uView;              // 视口物理像素尺寸
uniform vec2 uCam;               // 相机中心 (底图像素坐标)
uniform float uZoom;             // 屏幕像素 / 底图像素
uniform float uPx;               // devicePixelRatio
uniform float uHasBathy;
uniform float uHasInnerField;
uniform float uUseCyclesRelief;  // 1.0 = 启用 Blender Cycles 物理光追山影, 0.0 = WebGL 实时 DEM 山影
uniform vec2 uCyclesRange;       // (minRel, maxRel), 默认 (0.40, 1.40)，平地 1.00 严格对应 153/255
uniform float uWrapX;            // 1.0 = 全球水平 360° 无缝循环 (Compact Miller), 0.0 = 区域投影
uniform float uWaterMaskSdf;     // 1.0 = 16K/40K 高精度有符号距离场 (SDF) 海岸与湖泊模式
uniform float uShowWideRivers;   // 1.0 = 启用 RGBA A 通道宽河道面（需底图包 waterMaskWideRiver=true 且开启河网）
uniform float uWideRiverStyle;   // 0.0 = 传统实心同色宽河面, 1.0 = 现代百科浅水蓝填充 + 细河同色精致岸线
uniform float uHideCountries;    // 1.0 = 无国家纯自然底图模式（隐藏政区色、内晕与悬停县块高亮）
uniform float uHoverRegion;      // 鼠标悬停地块 ID (高亮反馈)
uniform float uHoverPref;        // 悬停同府/同省高亮掩膜标志 (0 关闭, 1 仅悬停地块)
uniform float uShowLakes;        // 是否单独渲染内陆湖泊

// 主题着色参数
uniform vec3 uWaterColNorth, uWaterCol, uWaterColMid, uWaterColSouth, uShelfCol, uWaterRimCol, uLakeCol;
uniform vec3 uRiverCore, uCoastCol, uMouthTint, uOccCustomCol;
uniform float uWaterRimK, uWaterRimSpread, uSeaShelf, uBathyMix, uOceanRelief, uSeaGrad, uSeaGradShift;
uniform float uWaterlines, uWaterlineDark, uWaterNoise, uCoastOutDark, uCoastMode, uMouthMode, uRiverAlpha;
uniform float uOceanMode, uCaspianAsLake, uFlatTerrain, uSeaLandShadow;
uniform float uOccMode, uOccDensity, uOccAlpha;
uniform float uLandLift, uLandPaper, uInnerTint, uInnerWide, uReliefWarm, uWarmGuard, uSeaBright;
uniform float uLandPalette;      // 0=经典米黄素底, 1=分层设色地形(绿原褐山), 2=古羊皮纸旧底
uniform float uFillPattern;      // 0=常规, 1=空心彩边(谭图), 2=铜版斜线, 3=羊皮纸旧彩, 4=赛璐璐平涂, 5=水墨矿彩, 6=半调网点
uniform float uSeaPattern;       // 0=常规/渐变, 1=阶梯等深海, 2=铜版海岸刻线, 3=羊皮纸+罗盘射线
uniform float uTerrainStyle;     // 0=默认光追/DEM, 1=赛璐璐硬切色块, 2=水墨淡晕+8邻域山脊皴线
uniform float uHalftone;         // 半调印刷网点强度 (0..1)
uniform float uMisregister;      // 老式印刷机套印偏差强度 (0..1)
uniform float uInkLine;          // 水墨山脊8邻域落墨强度 (0..1)
uniform vec3  uCelLitCol;        // 赛璐璐亮面调色 (RGB 0..255)
uniform vec3  uCelShdCol;        // 赛璐璐暗面调色 (RGB 0..255)

// 画面调校与底图 GPU 滤镜参数（仅影响底图，不模糊 2D 文字标注）
uniform float uFill, uReliefK, uBaseDim, uCountrySat, uCountryBri;
uniform float uBright, uBlackLvl, uGamma, uSat, uBump, uCoastSeam;
uniform float uWarmth, uVintage, uVignette, uClarity;
uniform vec3 uBalance;
uniform vec4 uTileNdcRect;       // 分块拼接导出时映射回整图 NDC (x0, y0, w, h)，默认 (-1, -1, 2, 2)

float hash21(vec2 p, float seed) {
  p = fract(p * vec2(123.34, 456.21) + seed);
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p, float scale, float seed) {
  vec2 q = p / scale;
  vec2 i = floor(q);
  vec2 f = fract(q);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i, seed);
  float b = hash21(i + vec2(1.0, 0.0), seed);
  float c = hash21(i + vec2(0.0, 1.0), seed);
  float d = hash21(i + vec2(1.0, 1.0), seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}

float paperFiber(vec2 p) {
  float fx = vnoise(vec2(p.x * 0.28, p.y * 2.4), 2.1, 17.0);
  float fy = vnoise(vec2(p.x * 2.4, p.y * 0.28), 2.1, 23.0);
  float fg = vnoise(p, 3.6, 41.0);
  float fm = vnoise(p, 28.0, 53.0);
  return (fx * 0.34 + fy * 0.30 + fg * 0.22 + fm * 0.14);
}

// 45° 旋转半调印刷圆点（世界绝对坐标 + log2 缩放自适应，防闪烁且 40K 分块拼图零接缝）
// density01: 0=极疏/无点, 1=极密大圆点
float evalHalftoneDot(vec2 p, float cssZ, float density01, float angleRad, float scaleMul) {
  float dClamped = clamp(density01, 0.0, 1.0);
  if (dClamped <= 0.02) return 0.0;
  float ca = cos(angleRad);
  float sa = sin(angleRad);
  vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
  float logZ = log2(max(0.25, cssZ));
  float lv0 = floor(logZ);
  float lf = fract(logZ);
  float cell0 = (4.6 * scaleMul) / pow(2.0, lv0);
  float cell1 = cell0 * 0.5;
  vec2 g0 = fract(rp / max(0.12, cell0)) - 0.5;
  vec2 g1 = fract(rp / max(0.12, cell1)) - 0.5;
  float rTarget = sqrt(dClamped) * 0.48;
  float dot0 = 1.0 - smoothstep(rTarget - 0.065, rTarget + 0.065, length(g0));
  float dot1 = 1.0 - smoothstep(rTarget - 0.065, rTarget + 0.065, length(g1));
  return mix(dot0, dot1, lf);
}

// 8 邻域高程突变水墨山脊检测（Sobel 坡度 + 拉普拉斯脊峰 + 噪声飞白顿挫，模拟《大神》/ 国画山脉落墨）
float evalInkMountainEdge(vec2 uv, vec2 p, vec2 tx) {
  float stepPx = 2.1;
  vec2 o = tx * stepPx;
  float hTL = texture(uHeight, uv + vec2(-o.x, -o.y)).r;
  float hT  = texture(uHeight, uv + vec2( 0.0, -o.y)).r;
  float hTR = texture(uHeight, uv + vec2( o.x, -o.y)).r;
  float hL  = texture(uHeight, uv + vec2(-o.x,  0.0)).r;
  float hC  = texture(uHeight, uv).r;
  float hR  = texture(uHeight, uv + vec2( o.x,  0.0)).r;
  float hBL = texture(uHeight, uv + vec2(-o.x,  o.y)).r;
  float hB  = texture(uHeight, uv + vec2( 0.0,  o.y)).r;
  float hBR = texture(uHeight, uv + vec2( o.x,  o.y)).r;

  float gx = (hTR + 2.0 * hR + hBR) - (hTL + 2.0 * hL + hBL);
  float gy = (hBL + 2.0 * hB + hBR) - (hTL + 2.0 * hT + hTR);
  float sobel = length(vec2(gx, gy));
  float avg8 = (hTL + hT + hTR + hL + hR + hBL + hB + hBR) * 0.125;
  float ridge = max(0.0, hC - avg8) * 6.5;

  // 噪声扰动笔触粗细与飞白留空，避免呆板机械轮廓
  float nStroke = vnoise(p, 11.0, 127.0) * 0.55 + vnoise(p, 3.8, 139.0) * 0.45;
  float dryBrush = smoothstep(-0.32, 0.52, nStroke);
  float rawEdge = sobel * 2.25 + ridge * 1.15;
  float thresh = 0.085 - nStroke * 0.028;
  float line = smoothstep(thresh, thresh + 0.095, rawEdge);
  // 仅在真正有起伏的丘陵/山脉处落墨，平原保持洁净留白
  float elevGate = smoothstep(0.055, 0.19, hC);
  return clamp(line * (0.48 + 0.52 * dryBrush) * elevGate, 0.0, 1.0);
}

int readRegionId(vec2 uv) {
  vec4 p = texture(uRegionId, uv);
  int r = int(p.r * 255.0 + 0.5);
  int g = int(p.g * 255.0 + 0.5);
  int b = int(p.b * 255.0 + 0.5);
  return r + (g << 8) + (b << 16);
}

int readRegionIdSnapped(vec2 uv) {
  int rid = readRegionId(uv);
  if (rid > 0 || uWaterMaskSdf < 0.5) return rid;
  vec2 tx = 1.0 / uMap;
  // 16K GOaS 真实海岸略超出旧 6K 政区多边形的 1..4px 细微边缘，就近借用邻域政区色无缝贴边
  const vec2 DIRS[8] = vec2[8](
    vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
    vec2(0.707, 0.707), vec2(-0.707, 0.707), vec2(0.707, -0.707), vec2(-0.707, -0.707)
  );
  const float RADS[3] = float[3](1.1, 2.3, 4.2);
  for (int ri = 0; ri < 3; ri++) {
    float rad = RADS[ri];
    for (int di = 0; di < 8; di++) {
      vec2 q = uv + DIRS[di] * rad * tx;
      q.x = uWrapX > 0.5 ? fract(q.x) : clamp(q.x, 0.0001, 0.9999);
      q.y = clamp(q.y, 0.0001, 0.9999);
      int nb = readRegionId(q);
      if (nb > 0) return nb;
    }
  }
  return 0;
}

vec4 fetchCountryColor(int cid) {
  if (cid <= 0) return vec4(0.0);
  int cx = cid & 255;
  int cy = cid >> 8;
  return texelFetch(uCountryLut, ivec2(cx, cy), 0);
}

float sampleLandMask(vec2 p) {
  float ux = uWrapX > 0.5 ? fract(p.x / uMap.x) : clamp(p.x / uMap.x, 0.0002, 0.9998);
  float uy = clamp(p.y / uMap.y, 0.0002, 0.9998);
  return texture(uWaterMask, vec2(ux, uy)).r;
}

vec4 samplePyramidTex(
  sampler2D atlasTex,
  sampler2D overviewTex,
  sampler2D pageTableTex,
  vec2 uvIn,
  vec4 lvlDims,
  vec4 tileInfo,
  float ovOnly,
  float flatVal
) {
  vec2 uvS = vec2(
    uWrapX > 0.5 ? fract(uvIn.x) : clamp(uvIn.x, 0.00001, 0.99999),
    clamp(uvIn.y, 0.00001, 0.99999)
  );
  if (ovOnly > 0.5) {
    return texture(overviewTex, uvS);
  }
  vec2 lvlPx = uvS * lvlDims.xy;
  ivec2 tc = clamp(ivec2(floor(lvlPx / tileInfo.y)), ivec2(0), ivec2(lvlDims.zw) - 1);
  vec4 pt = texelFetch(pageTableTex, tc, 0);
  int slotX = int(pt.r * 255.0 + 0.5);
  if (slotX >= 255) {
    return vec4(flatVal);
  }
  if (slotX >= 250) {
    return texture(overviewTex, uvS);
  }
  int slotY = int(pt.g * 255.0 + 0.5);
  vec2 localPx = clamp(lvlPx - vec2(tc) * tileInfo.y + vec2(tileInfo.z), vec2(0.5), vec2(tileInfo.x - 0.5));
  vec2 atlasUv = (vec2(float(slotX), float(slotY)) * tileInfo.x + localPx) / tileInfo.w;
  return texture(atlasTex, atlasUv);
}

float sampleCyclesReliefCode(vec2 uvIn) {
  if (uUseRelPyr > 0.5) {
    return samplePyramidTex(
      uRelPyrAtlas, uReliefCycles, uRelPyrPageTable,
      uvIn, uRelPyrDims, uRelPyrTileInfo, uRelPyrOvOnly, uRelPyrFlat
    ).r;
  }
  vec2 uvS = vec2(
    uWrapX > 0.5 ? fract(uvIn.x) : clamp(uvIn.x, 0.00001, 0.99999),
    clamp(uvIn.y, 0.00001, 0.99999)
  );
  return texture(uReliefCycles, uvS).r;
}

// 4-tap Cubic B-Spline 丝滑双三次采样：将瓦片 SDF 放大 5~20 倍仍保持严格 C² 二阶连续光滑曲线，彻底消灭八向锯齿！
vec4 sampleAtlasBicubic(sampler2D atlasTex, vec2 slotOriginPx, vec2 localPx, float tileSize, float atlasSize) {
  vec2 p = localPx - 0.5;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 / 6.0) * (-f3 + 3.0 * f2 - 3.0 * f + 1.0);
  vec2 w1 = (1.0 / 6.0) * (3.0 * f3 - 6.0 * f2 + 4.0);
  vec2 w2 = (1.0 / 6.0) * (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0);
  vec2 w3 = (1.0 / 6.0) * f3;
  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 h0 = clamp((w1 / max(g0, vec2(1e-5))) - 0.5 + i, vec2(0.5), vec2(tileSize - 0.5));
  vec2 h1 = clamp((w3 / max(g1, vec2(1e-5))) + 1.5 + i, vec2(0.5), vec2(tileSize - 0.5));
  vec2 uv00 = (slotOriginPx + vec2(h0.x, h0.y)) / atlasSize;
  vec2 uv10 = (slotOriginPx + vec2(h1.x, h0.y)) / atlasSize;
  vec2 uv01 = (slotOriginPx + vec2(h0.x, h1.y)) / atlasSize;
  vec2 uv11 = (slotOriginPx + vec2(h1.x, h1.y)) / atlasSize;
  vec4 t00 = texture(atlasTex, uv00);
  vec4 t10 = texture(atlasTex, uv10);
  vec4 t01 = texture(atlasTex, uv01);
  vec4 t11 = texture(atlasTex, uv11);
  return mix(mix(t11, t01, g0.x), mix(t10, t00, g0.x), g0.y);
}

// 统一采样海陆/湖泊/宽河道四通道 SDF：远景与纯海/纯陆块直接走 16K 常驻 water_mask，推近至 40K 自动切入 40K 双三次丝滑瓦片！
// 返回 vec4(landSdf, wd6k, lakeSdf, wideRivSdf)
vec4 sampleWaterMaskData(vec2 uvIn) {
  vec2 uvS = vec2(
    uWrapX > 0.5 ? fract(uvIn.x) : clamp(uvIn.x, 0.00001, 0.99999),
    clamp(uvIn.y, 0.00001, 0.99999)
  );
  vec4 wm16 = texture(uWaterMask, uvS);
  float wd16 = wm16.g * 48.0;
  float wr16 = uShowWideRivers > 0.5 ? wm16.a : 0.0;
  if (uUseWaterPyr > 0.5 && uWaterPyrOvOnly < 0.5) {
    vec2 lvlPx = uvS * uWaterPyrDims.xy;
    ivec2 tc = clamp(ivec2(floor(lvlPx / uWaterPyrTileInfo.y)), ivec2(0), ivec2(uWaterPyrDims.zw) - 1);
    vec4 pt = texelFetch(uWaterPyrPageTable, tc, 0);
    int slotX = int(pt.r * 255.0 + 0.5);
    if (slotX < 250) {
      int slotY = int(pt.g * 255.0 + 0.5);
      vec2 localPx = clamp(lvlPx - vec2(tc) * uWaterPyrTileInfo.y + vec2(uWaterPyrTileInfo.z), vec2(1.5), vec2(uWaterPyrTileInfo.x - 1.5));
      vec2 slotOrigin = vec2(float(slotX), float(slotY)) * uWaterPyrTileInfo.x;
      vec4 wm40 = sampleAtlasBicubic(uWaterPyrAtlas, slotOrigin, localPx, uWaterPyrTileInfo.x, uWaterPyrTileInfo.w);
      float wd = mix(wm40.g * uWaterPyrNear6k, wd16, smoothstep(0.66, 0.98, wm40.g));
      float wr40 = uShowWideRivers > 0.5 ? wm40.a : 0.0;
      return vec4(wm40.r, wd, wm40.b, wr40);
    }
  }
  return vec4(wm16.r, wd16, wm16.b, wr16);
}

float seaShelfDiffusion(vec2 p) {
  float s1 = 0.0, s2 = 0.0, s3 = 0.0, s4 = 0.0;
  for (int k = 0; k < 12; k++) {
    float a = float(k) * 0.52359878;
    float b = a + 0.26179939;
    vec2 d1 = vec2(cos(a), sin(a));
    vec2 d2 = vec2(cos(b), sin(b));
    s1 += sampleLandMask(p + d1 * 12.0);
    s2 += sampleLandMask(p + d2 * 28.0);
    s3 += sampleLandMask(p + d1 * 54.0);
    s4 += sampleLandMask(p + d2 * 86.0);
  }
  s1 /= 12.0; s2 /= 12.0; s3 /= 12.0; s4 /= 12.0;
  float combined = clamp(s1 * 0.44 + s2 * 0.42 + s3 * 0.36 + s4 * 0.30, 0.0, 1.0);
  return combined > 1e-4 ? pow(combined, 0.72) : 0.0;
}

void main() {
  // 屏幕 NDC -> 底图像素坐标 (原点在左上角)
  vec2 scr = vec2(vNdc.x, -vNdc.y) * 0.5 * uView;
  vec2 P = uCam + scr / max(uZoom, 1e-4);

  // 底图范围外背景（全球 wrapX 模式下 X 轴无限无缝循环，仅裁剪上下极地边界）
  if (P.y < 0.0 || P.y > uMap.y || (uWrapX < 0.5 && (P.x < 0.0 || P.x > uMap.x))) {
    if (uOceanMode > 1.5) {
      frag = vec4(0.0, 0.0, 0.0, 0.0);
      return;
    }
    if (uOceanMode > 0.5) {
      frag = vec4(1.0, 1.0, 1.0, 1.0);
      return;
    }
    vec3 bg = uWaterCol / 255.0 * uSeaBright * 0.85;
    frag = vec4(bg, 1.0);
    return;
  }
  if (uWrapX > 0.5) {
    P.x = mod(P.x, uMap.x);
  }

  vec2 uv = P / uMap;
  vec4 wmData = sampleWaterMaskData(uv);
  vec3 wm = vec3(wmData.x, wmData.y / 48.0, wmData.z);
  float wideSdf = wmData.w;
  float fwLand = clamp(fwidth(wm.r), 0.0025, 0.14);
  float fwLake = clamp(fwidth(wm.b), 0.0025, 0.14);
  float fwWide = clamp(fwidth(wideSdf), 0.0025, 0.14);
  float landCov = uWaterMaskSdf > 0.5
    ? smoothstep(0.5 - fwLand * 0.78, 0.5 + fwLand * 0.78, wm.r)
    : smoothstep(0.35, 0.65, wm.r);
  float wd = wmData.y;                   // 近似海岸外距离（6K 底图像素口径：近岸 40K 精距 + 远海 16K 广域距）
  float lakeCov = uShowLakes > 0.5
    ? (uWaterMaskSdf > 0.5
        ? smoothstep(0.5 - fwLake * 0.78, 0.5 + fwLake * 0.78, wm.b)
        : smoothstep(0.38, 0.68, wm.b))
    : 0.0;

  // 里海可实时切换为「湖泊效果」或「海洋效果」（精确限定于里海 + 卡拉博加兹戈尔湾经纬盒，绝不误伤黑海/咸海）
  if (uCaspianAsLake > 0.5 && uWrapX > 0.5 &&
      uv.x >= 0.6283 && uv.x <= 0.6533 && uv.y >= 0.2935 && uv.y <= 0.3765) {
    float caspLake = clamp(1.0 - wm.r, 0.0, 1.0);
    if (caspLake > 0.002) {
      wm.b = max(wm.b, caspLake);
      fwLake = max(fwLake, fwLand);
      if (uShowLakes > 0.5) {
        float cCov = uWaterMaskSdf > 0.5
          ? smoothstep(0.5 - fwLand * 0.78, 0.5 + fwLand * 0.78, caspLake)
          : smoothstep(0.38, 0.68, caspLake);
        lakeCov = max(lakeCov, cCov);
      }
      wm.r = 1.0;
      landCov = 1.0;
      wd = 48.0;
    }
  }

  // 透明海洋抠底模式：纯海洋像素直接输出全透明，绝不引入任何颜色残留
  if (uOceanMode > 1.5 && landCov <= 0.001) {
    frag = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }

  float wideCov = (uShowWideRivers > 0.5 && uWaterMaskSdf > 0.5)
    ? smoothstep(0.5 - fwWide * 0.78, 0.5 + fwWide * 0.78, wideSdf)
    : 0.0;
  // 宽河道直接汇海口门处自动敞开海岸暗线（不横截大江！）
  float wideMouthOpen = (uShowWideRivers > 0.5 && uWaterMaskSdf > 0.5)
    ? smoothstep(0.41, 0.55, wideSdf)
    : 0.0;
  float cssZ = uZoom / max(uPx, 0.5);

  // ===================== 1. 海洋着色（支持完整渲染 / 纯白海面 / 透明抠底 + 四段色标平移） =====================
  vec3 X = uWaterCol;
  float latW = clamp(uv.y + uSeaGradShift, 0.0, 1.0);
  if (uOceanMode < 0.5 && landCov < 0.999) {
    vec3 seaBase = uWaterCol;
    if (uSeaGrad > 0.5) {
      float flow = sin(uv.x * 6.2831853 * (uWrapX > 0.5 ? 2.0 : 1.0) + latW * 3.6 + 0.5) * 0.024
                 + cos(uv.x * 6.2831853 * (uWrapX > 0.5 ? 3.0 : 1.5) - latW * 2.8) * 0.015;
      float latFlow = clamp(latW + flow, 0.0, 1.0);
      vec3 warmMist = mix(uWaterColMid, uWaterColSouth, 0.44) + vec3(8.0, 2.0, 4.0);
      vec3 c0 = mix(uWaterColNorth, uWaterCol, smoothstep(0.00, 0.24, latFlow));
      vec3 c1 = mix(c0, uWaterColMid, smoothstep(0.26, 0.56, latFlow));
      vec3 c2 = mix(c1, warmMist, smoothstep(0.54, 0.80, latFlow));
      vec3 gradSea = mix(c2, uWaterColSouth, smoothstep(0.76, 0.98, latFlow));
      vec2 rp = vec2(P.x * 0.72 + P.y * 0.48, P.y * 1.18 - P.x * 0.32);
      float ridge = vnoise(rp, 220.0, 31.0) * 0.62 + vnoise(rp, 85.0, 47.0) * 0.38;
      float grain = (hash21(floor(P * 1.5), 79.0) - 0.5) * 0.024;
      seaBase = gradSea * (1.0 + ridge * 0.065 + grain);
    }

    float wTex = vnoise(P, 30.0, 5.0) * 0.68 + vnoise(P, 9.0, 11.0) * 0.32;
    X = seaBase * (1.0 + uWaterNoise * wTex);

    // 浅海大陆架：GEBCO 真实海底水深 + 广域海岸扩散平滑融合（支持阶梯等深海）
    if (uSeaShelf > 0.001) {
      float shDiff = seaShelfDiffusion(P);
      float sh = shDiff;
      if (uHasBathy > 0.5 && uBathyMix > 0.001) {
        float bathy = texture(uBathymetry, uv).r; // 1 = 0m 极浅滩, 0 = 深海沟
        float phys = clamp(bathy * 0.88 + shDiff * 0.28, 0.0, 1.0);
        sh = mix(shDiff, phys, uBathyMix);
      }
      float stepEdgeLine = 0.0;
      if (uSeaPattern > 0.5 && uSeaPattern < 1.5) {
        // 阶梯等深线海面：5 层柔和抗锯齿等深色阶 + 极细雅致等深分界微线
        float bands = 5.0;
        float sb = clamp(sh, 0.0, 0.999) * bands;
        float bi = floor(sb);
        float bf = fract(sb);
        float fwS = clamp(fwidth(sb) * 1.15, 0.025, 0.22);
        float smoothStepF = smoothstep(0.5 - fwS, 0.5 + fwS, bf);
        // 柔和阶梯融合（保留 82% 清晰阶梯 + 18% 自然过渡，既有序又不生硬）
        float shStepped = (bi + smoothStepF) / bands;
        sh = mix(sh, shStepped, 0.84);
        // 在每个等深台阶边界勾出极克制的 1px 淡暗分界细线
        float distToEdge = min(bf, 1.0 - bf);
        stepEdgeLine = (1.0 - smoothstep(0.0, max(fwS * 1.1, 0.035), distToEdge)) * smoothstep(0.08, 0.20, sh) * (1.0 - smoothstep(0.88, 0.98, sh));
      }
      vec3 shelfT = uShelfCol;
      if (uSeaGrad > 0.5) {
        vec3 shelfM = mix(uWaterColMid, vec3(238.0, 232.0, 248.0), 0.36);
        vec3 shelfW = mix(mix(uWaterColMid, uWaterColSouth, 0.5), vec3(244.0, 236.0, 240.0), 0.38);
        vec3 shelfS = mix(uWaterColSouth, vec3(250.0, 238.0, 224.0), 0.42);
        vec3 sh1 = mix(uShelfCol, shelfM, smoothstep(0.26, 0.56, latW));
        vec3 sh2 = mix(sh1, shelfW, smoothstep(0.54, 0.80, latW));
        shelfT = mix(sh2, shelfS, smoothstep(0.76, 0.98, latW));
      }
      X = mix(X, shelfT, clamp(sh * uSeaShelf, 0.0, 1.0));
      if (stepEdgeLine > 0.002) {
        X *= (1.0 - stepEdgeLine * 0.075);
      }
    }

    // 近岸发光浅滩环带（16K SDF 模式下随推近自动优雅收窄，避免特写时把岛屿包成厚白框）
    if (uWaterRimK > 0.001) {
      float rimShrink = uWaterMaskSdf > 0.5 ? mix(1.0, 0.24, smoothstep(0.95, 5.2, cssZ)) : 1.0;
      float rimSoftK  = uWaterMaskSdf > 0.5 ? mix(1.0, 0.56, smoothstep(1.2, 5.8, cssZ)) : 1.0;
      float rimSpan = max(0.85, uWaterRimSpread * 1.4 * rimShrink);
      float rimFade = 1.0 - smoothstep(0.0, rimSpan, max(0.0, wd));
      float rimSmooth = rimFade * rimFade * (3.0 - 2.0 * rimFade);
      vec3 rimT = uWaterRimCol;
      if (uSeaGrad > 0.5) {
        vec3 rimM = mix(uWaterColMid, vec3(248.0, 244.0, 252.0), 0.78);
        vec3 rimS = mix(uWaterColSouth, vec3(252.0, 246.0, 238.0), 0.78);
        rimT = mix(mix(uWaterRimCol, rimM, smoothstep(0.26, 0.56, latW)), rimS, smoothstep(0.76, 0.98, latW));
      }
      X = mix(X, rimT, uWaterRimK * rimSoftK * rimSmooth);
    }

    // GEBCO 2026 海底光追立体浮雕
    if (uHasBathyRelief > 0.5 && uOceanRelief > 0.001) {
      float bCode = texture(uBathyRelief, uv).r;
      float bRel = mix(uBathyReliefRange.x, uBathyReliefRange.y, bCode);
      float bd = (bRel - 1.0) * (uOceanRelief * 1.85);
      float bEff = bd >= 0.0
        ? (bd * 1.55) / (1.0 + bd * 0.45)
        : -((-bd * 0.92) / (1.0 + (-bd) * 0.42));
      float offshoreFade = smoothstep(0.5, 4.5, wd);
      float bShade = clamp(1.0 + bEff * offshoreFade, 0.52, 1.32);
      X *= bShade;
    }

    // 复古海岸水波纹 / 铜版海岸并行刻线海 / 古羊皮纸航海罗盘方位射线
    if (uSeaPattern > 1.5 && uSeaPattern < 2.5) {
      // 铜版海岸并行刻线海：近岸递减并行细纹 + 远海极淡水平铜版微雕线（基于绝对底图坐标，导出分块零拼缝）
      float engrScale = uWaterMaskSdf > 0.5 ? mix(1.0, 2.0, smoothstep(1.0, 5.0, cssZ)) : 1.0;
      float wdE = wd * engrScale;
      if (wdE > 0.35 && wdE < 22.0) {
        float pPhase = pow(wdE * 0.52, 0.72) * 3.85;
        float rib = smoothstep(0.66, 0.94, cos(pPhase * 6.2831853));
        float fadeE = smoothstep(0.45, 1.2, wdE) * (1.0 - smoothstep(5.5, 20.5, wdE));
        X *= (1.0 - rib * fadeE * 0.16);
      }
      // 远海极细水平铜版刻线（多频平滑自适应缩放，不闪烁、绝不喧宾夺主）
      float logZ = log2(max(0.25, cssZ));
      float lv0 = floor(logZ);
      float lf = fract(logZ);
      float sp0 = 2.6 / pow(2.0, lv0);
      float sp1 = sp0 * 0.5;
      float h0 = smoothstep(0.74, 0.96, cos((P.y / max(0.08, sp0)) * 6.2831853));
      float h1 = smoothstep(0.74, 0.96, cos((P.y / max(0.08, sp1)) * 6.2831853));
      float hLine = mix(h0, h1, lf);
      float seaOpen = smoothstep(1.5, 9.0, wd);
      X *= (1.0 - hLine * seaOpen * 0.055);
    } else if (uSeaPattern > 2.5) {
      // 古羊皮纸海 + 古典 16 方位航海罗盘射线（Rhumb Lines）与细罗盘圈（绝对坐标解析绘制，40K 放大依旧 1px 锐利！）
      float parchmentCloud = vnoise(P, 110.0, 71.0) * 0.58 + vnoise(P, 34.0, 83.0) * 0.42;
      X *= (1.0 + parchmentCloud * 0.048);
      // 柔和海岸并行水纹增添古海图精致度
      if (wd > 0.4 && wd < 14.0) {
        float wPhase = sqrt(wd * 0.65) * 3.2;
        float wCrest = smoothstep(0.74, 0.95, cos(wPhase * 6.2831853));
        float wFade = smoothstep(0.5, 1.5, wd) * (1.0 - smoothstep(4.0, 12.5, wd));
        X *= (1.0 - wCrest * wFade * 0.13);
      }
      // 5 个全球经典海区罗盘枢纽点（大西洋 / 印度洋 / 西太南海 / 东太平洋 / 南大洋）
      vec2 hubs[5];
      hubs[0] = vec2(0.39, 0.45);
      hubs[1] = vec2(0.72, 0.62);
      hubs[2] = vec2(0.89, 0.46);
      hubs[3] = vec2(0.14, 0.56);
      hubs[4] = vec2(0.54, 0.78);
      float aspectM = uMap.x / max(1.0, uMap.y);
      float rhumbHit = 0.0;
      float pxUnit = 1.0 / max(240.0, uMap.y * max(cssZ, 0.28));
      for (int hi = 0; hi < 5; hi++) {
        vec2 dUv = uv - hubs[hi];
        if (uWrapX > 0.5) {
          dUv.x = dUv.x - floor(dUv.x + 0.5);
        }
        vec2 dIso = vec2(dUv.x * aspectM, dUv.y);
        float dist = length(dIso);
        if (dist > 0.003 && dist < 0.62) {
          float ang = atan(dIso.y, dIso.x);
          // 16 方位主射线（每 22.5° 一道极细发丝线）
          float sector = 0.39269908; // PI / 8
          float nearest = floor(ang / sector + 0.5) * sector;
          float perpDist = abs(sin(ang - nearest)) * dist;
          float rayW = pxUnit * 0.85;
          float ray = (1.0 - smoothstep(0.0, rayW, perpDist)) * (1.0 - smoothstep(0.28, 0.60, dist));
          // 罗盘枢纽双细圆环
          float ring1 = 1.0 - smoothstep(0.0, rayW * 1.2, abs(dist - 0.022));
          float ring2 = 1.0 - smoothstep(0.0, rayW * 1.0, abs(dist - 0.028));
          rhumbHit = max(rhumbHit, max(ray * 0.68, max(ring1, ring2 * 0.72)));
        }
      }
      if (rhumbHit > 0.002) {
        vec3 inkCol = vec3(118.0, 96.0, 74.0);
        X = mix(X, inkCol, rhumbHit * 0.24);
      }
    }

    if (uWaterlines > 0.001 && wd > 0.35 && wd < 14.0 && uSeaPattern < 1.5) {
      float wlZoom = smoothstep(0.25, 1.10, cssZ);
      if (wlZoom > 0.01) {
        float wlScale = uWaterMaskSdf > 0.5 ? mix(1.0, 2.2, smoothstep(1.2, 6.0, cssZ)) : 1.0;
        float wdEff = wd * wlScale;
        float phase = sqrt(wdEff * 0.62) * 3.15;
        float crest = smoothstep(0.76, 0.96, cos(phase * 6.2831853));
        float distFade = smoothstep(0.6, 1.6, wdEff) * (1.0 - smoothstep(4.5, 13.0, wdEff));
        float wlSoft = uWaterMaskSdf > 0.5 ? mix(1.0, 0.62, smoothstep(1.8, 6.5, cssZ)) : 1.0;
        float wlAmt = crest * distFade * wlZoom * wlSoft * uWaterlines * 0.34;
        vec3 wlTarget = mix(uWaterRimCol * 1.22 + vec3(18.0), X * 0.64, uWaterlineDark);
        X = mix(X, wlTarget, wlAmt);
      }
    }

    // 40K 光追陆地投海阴影：从 Cycles 山影瓦片提取临海山脉/岛屿投在海平面上的真实长阴影（只压暗、绝不提亮海面）
    if (uFlatTerrain < 0.5 && uUseCyclesRelief > 0.5 && uSeaLandShadow > 0.001) {
      float seaCycCode = sampleCyclesReliefCode(uv);
      float seaCycRel = mix(uCyclesRange.x, uCyclesRange.y, seaCycCode);
      float rawDrop = max(0.0, 0.994 - seaCycRel);
      if (rawDrop > 0.001) {
        float shdAmt = (rawDrop * 3.60 * uSeaLandShadow) / (1.0 + rawDrop * 1.45 * uSeaLandShadow);
        shdAmt = clamp(shdAmt, 0.0, 0.68);
        // 清透冷蓝阴影，立体自然不发脏
        vec3 seaShdTint = mix(vec3(1.0), vec3(0.42, 0.49, 0.66), shdAmt);
        X *= seaShdTint;
      }
    }

    // 海岸线外侧渲染：uCoastMode 0=A1细暗线, 1=A2河流同色加粗, 2=无描边, 3=浮雕双缘海岸, 4=卡通双阶浪花海岸, 5=毛笔顿挫飞白海岸
    if (uCoastMode > 4.5 && uWaterMaskSdf > 0.5) {
      // 5 = 毛笔顿挫飞白海岸：噪声扰动岸线宽窄与枯墨飞白
      float inkWobble = vnoise(P, 9.5, 151.0) * 0.58 + vnoise(P, 3.2, 163.0) * 0.42;
      float inkW = max(fwLand * (1.85 + inkWobble * 1.15), 0.045);
      float inkEdge = (1.0 - smoothstep(0.0, inkW, abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      float flyWhite = smoothstep(-0.46, 0.35, vnoise(P, 2.4, 173.0) + inkWobble * 0.35);
      vec3 inkCol = mix(vec3(24.0, 26.0, 30.0), uCoastCol * 0.55, 0.25);
      X = mix(X, inkCol, inkEdge * (0.58 + 0.38 * flyWhite));
    } else if (uCoastMode > 3.5 && uCoastMode < 4.5 && uWaterMaskSdf > 0.5) {
      // 4 = 赛璐璐卡通双阶手绘浪花海岸（风之杖风：洁白硬切浪环 + 清亮浅青外浪 + 干净深青手绘轮廓）
      float waveWob = vnoise(P, 7.5, 181.0) * 0.35;
      float wdW = max(0.0, wd + waveWob);
      float foam1 = (1.0 - smoothstep(0.55, 0.95, wdW)) * step(wm.r, 0.502);
      float foam2 = smoothstep(1.35, 1.55, wdW) * (1.0 - smoothstep(2.05, 2.45, wdW));
      X = mix(X, vec3(242.0, 250.0, 252.0), foam1 * 0.72 * (1.0 - wideMouthOpen * 0.92));
      X = mix(X, mix(X, vec3(228.0, 246.0, 250.0), 0.52), foam2 * 0.55 * (1.0 - wideMouthOpen * 0.92));
      float celLine = (1.0 - smoothstep(0.0, max(fwLand * 1.45, 0.045), abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      X = mix(X, uCoastCol, celLine * 0.85);
    } else if (uCoastMode > 2.5 && uCoastMode < 3.5 && uWaterMaskSdf > 0.5) {
      // 浮雕双缘海岸外海侧：紧贴岸边 1.2px 淡亮微光高光，让岛屿与大陆立体浮起
      float embOut = (1.0 - smoothstep(0.0, fwLand * 1.75, max(0.0, 0.5 - wm.r))) * step(wm.r, 0.502) * (1.0 - wideMouthOpen * 0.96);
      X = mix(X, min(vec3(255.0), X * 1.18 + vec3(24.0)), embOut * 0.72);
    } else if (uCoastMode > 0.5 && uCoastMode < 1.5 && uWaterMaskSdf > 0.5) {
      float coastLine = (1.0 - smoothstep(0.0, max(fwLand * 1.65, 0.06), abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      X = mix(X, uCoastCol, coastLine * 0.76);
    } else if (uCoastMode < 0.5 && uCoastOutDark > 0.001) {
      float outLine = 0.0;
      if (uWaterMaskSdf > 0.5) {
        outLine = (1.0 - smoothstep(0.0, fwLand * 1.38, max(0.0, 0.5 - wm.r))) * step(wm.r, 0.502);
        outLine *= (1.0 - wideMouthOpen * 0.96);
      } else {
        float outW = max(0.55, 1.35 * uPx / max(uZoom, 0.2));
        outLine = (1.0 - smoothstep(0.0, outW, max(0.0, wd))) * step(0.0, wd);
      }
      X *= (1.0 - uCoastOutDark * outLine);
    }

    // 半调印刷海洋网点：将浅海渐变与深海暗度打碎为经典 45° 印刷圆点
    if (uHalftone > 0.005) {
      float seaLum = dot(clamp(X / 255.0, 0.0, 1.0), vec3(0.2125, 0.7154, 0.0721));
      float dotDens = clamp((1.0 - seaLum) * 0.88 + smoothstep(0.5, 22.0, wd) * 0.22, 0.05, 0.90);
      float seaDot = evalHalftoneDot(P, cssZ, dotDens, 0.785398, 1.05);
      vec3 paperSea = mix(X, vec3(242.0, 236.0, 222.0), 0.36);
      vec3 inkSea = X * 0.78;
      X = mix(X, mix(paperSea, inkSea, seaDot), uHalftone * 0.78);
    }

    X *= uSeaBright;
    if (uLandPaper > 0.001) {
      float pfW = 1.0 + paperFiber(P) * 0.055 * uLandPaper;
      X *= vec3(pfW * (1.0 + 0.008 * uLandPaper), pfW, pfW * (1.0 - 0.012 * uLandPaper));
    }
  } else if (uOceanMode > 0.5 && uOceanMode < 1.5 && landCov < 0.999) {
    // 纯白海面出版模式：洁净白海 + 可选雅致淡灰投海阴影 + 利落海岸线
    X = vec3(255.0);
    if (uFlatTerrain < 0.5 && uUseCyclesRelief > 0.5 && uSeaLandShadow > 0.001) {
      float seaCycCode = sampleCyclesReliefCode(uv);
      float seaCycRel = mix(uCyclesRange.x, uCyclesRange.y, seaCycCode);
      float rawDrop = max(0.0, 0.994 - seaCycRel);
      if (rawDrop > 0.001) {
        float shdAmt = clamp((rawDrop * 1.75 * uSeaLandShadow) / (1.0 + rawDrop * 1.2), 0.0, 0.30);
        X *= mix(vec3(1.0), vec3(0.84, 0.86, 0.90), shdAmt * 1.8);
      }
    }
    if (uCoastMode > 0.5 && uCoastMode < 1.5 && uWaterMaskSdf > 0.5) {
      float coastLine = (1.0 - smoothstep(0.0, max(fwLand * 1.65, 0.06), abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      X = mix(X, uCoastCol, coastLine * 0.78);
    } else if (uCoastMode < 0.5 && uCoastOutDark > 0.001 && uWaterMaskSdf > 0.5) {
      float outLine = (1.0 - smoothstep(0.0, fwLand * 1.38, max(0.0, 0.5 - wm.r))) * step(wm.r, 0.502) * (1.0 - wideMouthOpen * 0.96);
      X *= (1.0 - uCoastOutDark * 0.55 * outLine);
    }
  }

  // ===================== 2. 陆地着色（Blender Cycles 光追山影 / DEM 浮雕 + 双层真高斯内描边 + 暖色保护 + 占领斜纹） =====================
  if (landCov > 0.001) {
    // 2.1 地形立体山影（优先使用 Blender 5.2 Cycles 离线光追山影，支持一键切换回 WebGL 实时 DEM）
    vec2 tx = 1.0 / uMap;
    float hC = texture(uHeight, uv).r;
    vec3 shade = vec3(1.0);

    if (uFlatTerrain > 0.5) {
      shade = vec3(1.0);
    } else if (uTerrainStyle > 0.5 && uTerrainStyle < 1.5) {
      // ① 赛璐璐着色（Cel Shading · 风之杖手绘卡通山影）：广域平滑 DEM 法线 + 极窄 smoothstep 硬切亮暗面，亮暗自由调色
      float hL1 = texture(uHeight, uv - vec2(tx.x * 2.2, 0.0)).r;
      float hR1 = texture(uHeight, uv + vec2(tx.x * 2.2, 0.0)).r;
      float hU1 = texture(uHeight, uv - vec2(0.0, tx.y * 2.2)).r;
      float hD1 = texture(uHeight, uv + vec2(0.0, tx.y * 2.2)).r;
      float hL2 = texture(uHeight, uv - vec2(tx.x * 5.4, 0.0)).r;
      float hR2 = texture(uHeight, uv + vec2(tx.x * 5.4, 0.0)).r;
      float hU2 = texture(uHeight, uv - vec2(0.0, tx.y * 5.4)).r;
      float hD2 = texture(uHeight, uv + vec2(0.0, tx.y * 5.4)).r;

      float gx = (hR1 - hL1) * 0.45 + (hR2 - hL2) * 0.55;
      float gy = (hD1 - hU1) * 0.45 + (hD2 - hU2) * 0.55;
      float slopeScale = (12.0 + uBump * 22.0) * max(0.35, uReliefK * 1.9);
      vec3 N = normalize(vec3(-gx * slopeScale, -gy * slopeScale, 1.0));
      vec3 L = normalize(vec3(-0.62, -0.56, 0.56));
      float ndl = dot(N, L) - L.z;

      // 用极窄 smoothstep 将平滑明暗压缩成干脆的手绘卡通色块（亮面 / 平地 / 一阶阴坡 / 二阶深谷）
      float litStep = smoothstep(0.036, 0.056, ndl);
      float shdStep = smoothstep(-0.024, -0.044, ndl);
      float deepStep = smoothstep(-0.115, -0.145, ndl);

      vec3 litTint = mix(vec3(1.0), clamp(uCelLitCol / 210.0, 0.90, 1.32), 0.72 * min(1.0, uReliefK * 1.8));
      vec3 shdTint = mix(vec3(1.0), clamp(uCelShdCol / 255.0, 0.45, 0.96), 0.85 * min(1.0, uReliefK * 1.8));
      vec3 deepTint = shdTint * 0.87;
      shade = mix(vec3(1.0), litTint, litStep);
      shade = mix(shade, shdTint, shdStep);
      shade = mix(shade, deepTint, deepStep * 0.65);
    } else if (uTerrainStyle > 1.5) {
      // ② 水墨淡晕山影：保留通透留白与水墨轻烟起伏（随后叠加 8 邻域高程陡变山脊皴法落墨）
      float hL = texture(uHeight, uv - vec2(tx.x * 3.0, 0.0)).r;
      float hR = texture(uHeight, uv + vec2(tx.x * 3.0, 0.0)).r;
      float hU = texture(uHeight, uv - vec2(0.0, tx.y * 3.0)).r;
      float hD = texture(uHeight, uv + vec2(0.0, tx.y * 3.0)).r;
      vec3 N = normalize(vec3(-(hR - hL) * 18.0, -(hD - hU) * 18.0, 1.0));
      vec3 L = normalize(vec3(-0.60, -0.55, 0.58));
      float ndl = dot(N, L) - L.z;
      float washShd = smoothstep(0.04, -0.18, ndl) * min(1.0, uReliefK * 1.8);
      float mist = smoothstep(0.10, 0.65, hC) * 0.06;
      shade = mix(vec3(1.0 + mist), vec3(0.76, 0.79, 0.81), washShd * 0.62);
    } else if (uUseCyclesRelief > 0.5) {
      // 采样 Blender Cycles D3 精修光追山影（支持 40K 流式瓦片金字塔或 8K 单图，且支持 360° 无缝循环）
      float cycCode = sampleCyclesReliefCode(uv);
      float cycRel = mix(uCyclesRange.x, uCyclesRange.y, cycCode);

      // 响应「山脊锐度凹凸」与底图印刷锐度滤镜 (uClarity > 0)
      float sharpAmt = (uBump - 0.24) * 1.15 + max(0.0, uClarity) * 0.58;
      if (abs(sharpAmt) > 0.01) {
        vec2 rTx = uUseRelPyr > 0.5 ? (1.25 / max(uRelPyrDims.xy, uMap)) : (tx * 1.25);
        float cycBlur = 0.25 * (
          sampleCyclesReliefCode(uv + vec2(rTx.x, 0.0)) +
          sampleCyclesReliefCode(uv - vec2(rTx.x, 0.0)) +
          sampleCyclesReliefCode(uv + vec2(0.0, rTx.y)) +
          sampleCyclesReliefCode(uv - vec2(0.0, rTx.y))
        );
        float relBlur = mix(uCyclesRange.x, uCyclesRange.y, cycBlur);
        cycRel = clamp(cycRel + (cycRel - relBlur) * sharpAmt * 1.4, 0.40, 1.42);
      }

      // 响应「山地浮雕强度」滑块：温和明媚曲线（避免拉伸过猛，暗部轻盈通透）
      float cycGain = uReliefK * 1.85;
      float rawDelta = cycRel - 0.992;
      float asymDelta = rawDelta >= 0.0
        ? (rawDelta * 2.15 * cycGain)
        : (rawDelta * 0.68 * cycGain);
      // 柔和膝盖保护：阳坡温润微亮不刺眼，阴坡通透不发沉
      float posSoft = asymDelta > 0.0 ? asymDelta / (1.0 + asymDelta * 0.42) : 0.0;
      float negSoft = asymDelta < 0.0 ? -((-asymDelta) / (1.0 + (-asymDelta) * 0.58)) : 0.0;
      float rdEff = asymDelta >= 0.0 ? posSoft : negSoft;
      // 轻微空气感微抬，确保切换 Cycles 与 WebGL 实时模式时整体明度均衡明快
      float baseLift = 1.0 + 0.028 * min(1.0, uReliefK * 1.5);

      vec3 neutralShade = vec3(baseLift + rdEff);
      if (uReliefWarm > 0.001) {
        // 阳坡暖金阳光 / 背坡清透天光微冷
        vec3 warmLit = vec3(baseLift + rdEff * 1.07, baseLift + rdEff * 1.01, baseLift + rdEff * 0.90);
        vec3 coolShd = vec3(baseLift + rdEff * 1.03, baseLift + rdEff * 0.98, baseLift + rdEff * 0.85);
        shade = mix(neutralShade, rdEff >= 0.0 ? warmLit : coolShd, uReliefWarm * 0.68);
      } else {
        shade = neutralShade;
      }
      shade = max(shade, vec3(0.60));
    } else {
      // WebGL 实时 15s DEM 多尺度柔和法线山影（回退/对比模式）
      float hL1 = texture(uHeight, uv - vec2(tx.x * 1.35, 0.0)).r;
      float hR1 = texture(uHeight, uv + vec2(tx.x * 1.35, 0.0)).r;
      float hU1 = texture(uHeight, uv - vec2(0.0, tx.y * 1.35)).r;
      float hD1 = texture(uHeight, uv + vec2(0.0, tx.y * 1.35)).r;

      float hL2 = texture(uHeight, uv - vec2(tx.x * 3.8, 0.0)).r;
      float hR2 = texture(uHeight, uv + vec2(tx.x * 3.8, 0.0)).r;
      float hU2 = texture(uHeight, uv - vec2(0.0, tx.y * 3.8)).r;
      float hD2 = texture(uHeight, uv + vec2(0.0, tx.y * 3.8)).r;

      float gx = (hR1 - hL1) * 0.58 + (hR2 - hL2) * 0.42;
      float gy = (hD1 - hU1) * 0.58 + (hD2 - hU2) * 0.42;

      float slopeScale = 10.5 + uBump * 24.0;
      vec3 N = normalize(vec3(-gx * slopeScale, -gy * slopeScale, 1.0));
      vec3 L = normalize(vec3(-0.62, -0.56, 0.55)); // 西北主光，符合经典地图集山影习惯
      float ndl = dot(N, L);
      float flatL = L.z;
      float rawShade = mix(1.0, (0.34 + 0.66 * max(0.0, ndl)) / (0.34 + 0.66 * flatL), uReliefK * 1.35);

      // 柔和山川暖冷光照与软膝滚降（保留清晰山脊立体感，绝不炸白）
      shade = vec3(rawShade);
      if (uReliefWarm > 0.001) {
        float rd = rawShade - 1.0;
        float mtn = smoothstep(0.32, 0.72, hC);
        float softMix = smoothstep(0.0, 0.22, uReliefWarm);
        float posSoft = rd > 0.0 ? (rd / (1.0 + rd * (1.45 + 0.85 * uReliefWarm))) * (0.88 - 0.06 * mtn) : 0.0;
        float negSoft = rd < 0.0 ? -((-rd) / (1.0 + (-rd) * 0.40)) * (1.10 + 0.16 * mtn * uReliefWarm) : 0.0;
        float rdSoft = mix(rd, rd >= 0.0 ? posSoft : negSoft, softMix);
        vec3 warmLit = vec3(1.0 + rdSoft * 1.05, 1.0 + rdSoft * 1.00, 1.0 + rdSoft * 0.90);
        vec3 coolShd = vec3(1.0 + rdSoft * 1.05, 1.0 + rdSoft * 0.99, 1.0 + rdSoft * 0.88);
        vec3 softBase = vec3(1.0 + rdSoft);
        vec3 tintedShade = mix(softBase, rdSoft >= 0.0 ? warmLit : coolShd, uReliefWarm * 0.78);
        shade = max(mix(shade, tintedShade, softMix), vec3(0.46));
      }
    }

    // 自然陆地素底（0=经典米黄素底, 1=分层设色地形·绿原褐山, 2=古羊皮纸旧底）
    vec3 baseLand;
    if (uLandPalette > 0.5 && uLandPalette < 1.5) {
      // 经典《谭其骧 / 剑桥地图集》自然分层设色：温润翠绿冲积平原 -> 浅黄丘陵 -> 暖赭山地 -> 褐棕高原 -> 灰白雪峰
      vec3 cPlain0 = vec3(0.64, 0.76, 0.56);
      vec3 cPlain1 = vec3(0.75, 0.82, 0.60);
      vec3 cHill   = vec3(0.84, 0.81, 0.61);
      vec3 cMtn    = vec3(0.79, 0.67, 0.49);
      vec3 cPlat   = vec3(0.70, 0.54, 0.41);
      vec3 cSnow   = vec3(0.87, 0.86, 0.84);
      baseLand = mix(cPlain0, cPlain1, smoothstep(0.01, 0.09, hC));
      baseLand = mix(baseLand, cHill,  smoothstep(0.09, 0.22, hC));
      baseLand = mix(baseLand, cMtn,   smoothstep(0.22, 0.44, hC));
      baseLand = mix(baseLand, cPlat,  smoothstep(0.44, 0.72, hC));
      baseLand = mix(baseLand, cSnow,  smoothstep(0.74, 0.95, hC));
    } else if (uLandPalette > 1.5) {
      // 古羊皮纸暖旧底色 + 柔和斑驳褪色水渍
      vec3 pLow = vec3(0.84, 0.78, 0.65);
      vec3 pMid = vec3(0.77, 0.69, 0.55);
      vec3 pHi  = vec3(0.83, 0.77, 0.67);
      baseLand = mix(pLow, pMid, smoothstep(0.06, 0.45, hC));
      baseLand = mix(baseLand, pHi, smoothstep(0.50, 0.88, hC));
      float stain = vnoise(P, 95.0, 67.0) * 0.055 + vnoise(P, 26.0, 89.0) * 0.032;
      baseLand *= vec3(1.0 + stain, 1.0 + stain * 0.85, 1.0 + stain * 0.55);
    } else {
      vec3 lowCol = vec3(0.76, 0.74, 0.67);
      vec3 midCol = vec3(0.68, 0.64, 0.56);
      vec3 hiCol  = vec3(0.80, 0.78, 0.74);
      baseLand = mix(lowCol, midCol, smoothstep(0.06, 0.42, hC));
      baseLand = mix(baseLand, hiCol, smoothstep(0.48, 0.88, hC));
    }
    float micro = vnoise(P, 12.0, 19.0) * 0.03 + vnoise(P, 44.0, 29.0) * 0.025;
    baseLand = clamp(baseLand * (uBaseDim + micro), 0.0, 1.0);
    if (uUseBasePyr > 0.5 && uBaseImgMix > 0.001) {
      vec3 baseImgCol = samplePyramidTex(
        uBasePyrAtlas, uBasePyrOverview, uBasePyrPageTable,
        uv, uBasePyrDims, uBasePyrTileInfo, uBasePyrOvOnly, 0.8
      ).rgb;
      baseLand = mix(baseLand, baseImgCol, uBaseImgMix);
    }

    // 2.2 查表读取当前像素所属地块 -> 归属国 & 占领国（支持老式印刷机套印微错位，且无国家模式自动跳过）
    vec2 uvFill = uv;
    if (uMisregister > 0.005) {
      float misPx = mix(3.4, 1.05, smoothstep(0.35, 3.2, cssZ)) * uMisregister;
      uvFill = uv + vec2(misPx * 1.15, misPx * 0.82) / uMap;
      uvFill.x = uWrapX > 0.5 ? fract(uvFill.x) : clamp(uvFill.x, 0.0001, 0.9999);
      uvFill.y = clamp(uvFill.y, 0.0001, 0.9999);
    }
    int rid = uHideCountries < 0.5 ? readRegionIdSnapped(uvFill) : 0;
    vec4 C = vec4(0.0);
    if (uHideCountries < 0.5 && rid > 0) {
      int rx = rid & 255;
      int ry = rid >> 8;
      vec4 ow = texelFetch(uRegionOwner, ivec2(rx, ry), 0);
      int ownId = int(ow.r * 255.0 + 0.5) + (int(ow.g * 255.0 + 0.5) << 8);
      int occId = int(ow.b * 255.0 + 0.5) + (int(ow.a * 255.0 + 0.5) << 8);
      C = fetchCountryColor(ownId);
      if (occId > 0 && occId != ownId) {
        vec4 Coc = fetchCountryColor(occId);
        // 屏幕自适应 45 度占领斜纹（支持自定义颜色、疏密与浓淡）
        float stripe = sin((P.x + P.y) * max(0.15, uOccDensity));
        float sm = smoothstep(-0.18, 0.18, stripe);
        vec3 stripeCol = uOccMode > 0.5 ? uOccCustomCol : Coc.rgb;
        C.rgb = mix(C.rgb, stripeCol, sm * clamp(uOccAlpha, 0.0, 1.0));
        C.a = max(C.a, uOccMode > 0.5 ? 1.0 : Coc.a);
      }
    }

    // 2.3 政区配色饱和度、暖色保护与双通道真高斯内描边
    vec3 Cc = C.rgb;
    if (C.a > 0.05) {
      float lum0 = dot(Cc, vec3(0.2125, 0.7154, 0.0721));
      Cc = clamp(mix(vec3(lum0), Cc, uCountrySat) * uCountryBri, 0.0, 1.0);
    }

    float ibTight = 0.0;
    float ibWide = 0.0;
    float ibCapillary = 0.0;
    if (uInnerTint > 0.001 && C.a > 0.05 && uHasInnerField > 0.5) {
      vec2 ifv = texture(uInnerField, uv).rg;
      float dPx = ifv.r * 51.0;
      float tRaw = clamp(1.0 - dPx / 4.8, 0.0, 1.0);
      ibTight = tRaw > 1e-4 ? pow(tRaw, 1.40) : 0.0;
      float cRaw = clamp(1.0 - dPx / 2.1, 0.0, 1.0);
      ibCapillary = cRaw > 1e-4 ? pow(cRaw, 1.85) : 0.0;
      ibWide = ifv.g * uInnerWide;
    }

    float warmW = 0.0;
    vec3 CcMod = Cc;
    if (uWarmGuard > 0.001 && C.a > 0.05) {
      float mxC = max(CcMod.r, max(CcMod.g, CcMod.b));
      float mnC = min(CcMod.r, min(CcMod.g, CcMod.b));
      float satC = mxC > 1e-4 ? (mxC - mnC) / mxC : 0.0;
      float oyW = clamp((min(CcMod.r, CcMod.g) - CcMod.b) * 2.2, 0.0, 1.0);
      float wrW = clamp((CcMod.r - CcMod.b) * 1.4, 0.0, 1.0) * smoothstep(-0.08, 0.14, CcMod.g - CcMod.b);
      warmW = clamp(max(oyW * 1.15, wrW * 0.85), 0.0, 1.0) * smoothstep(0.28, 0.68, satC);
      float lC = dot(CcMod, vec3(0.2125, 0.7154, 0.0721));
      vec3 calmT = vec3(lC * 0.97, lC * 0.975, lC * 1.04) + vec3(0.03, 0.03, 0.045);
      CcMod = mix(CcMod, calmT, warmW * uWarmGuard * 0.48);
      CcMod *= (1.0 - oyW * smoothstep(0.45, 0.85, satC) * uWarmGuard * 0.11);
    }

    float fillMod = uFill;
    if (uFillPattern > 0.5 && uFillPattern < 1.5 && C.a > 0.05 && uHasInnerField > 0.5) {
      // ① 空心彩边（《谭其骧历史地图集》/ 维多利亚古图经典）：国境内部极清透露地形，仅沿国界内侧勾绘鲜明彩带！
      vec2 ifvH = texture(uInnerField, uv).rg;
      float dPxH = ifvH.r * 51.0;
      float bandCore = 1.0 - smoothstep(0.8, 3.6 + uInnerWide * 3.2, dPxH);
      float bandSoft = pow(clamp(1.0 - dPxH / (8.5 + uInnerWide * 14.0), 0.0, 1.0), 1.65) * 0.62;
      float bandK = clamp(max(bandCore, bandSoft), 0.0, 1.0);
      float cLH = dot(CcMod, vec3(0.2125, 0.7154, 0.0721));
      CcMod = clamp(mix(vec3(cLH), CcMod, 1.0 + 0.34 * bandCore), 0.0, 1.0);
      CcMod = clamp(CcMod * (1.0 - 0.16 * bandCore), 0.0, 1.0);
      fillMod = clamp(uFill * mix(0.08, 0.96, bandK), 0.0, 1.0);
    } else if (uInnerTint > 0.001 && C.a > 0.05) {
      float cL = dot(CcMod, vec3(0.2125, 0.7154, 0.0721));
      // 复古水彩双层晕边 + 贴边毛细聚色收边：无硬黑国界时亦能用本国浓彩自然托出清晰雅致的 16K 疆界
      float satBoost = (0.38 * ibTight + 0.22 * ibWide + 0.18 * ibCapillary) * uInnerTint * (1.0 - warmW * 0.76);
      CcMod = clamp(mix(vec3(cL), CcMod, 1.0 + satBoost), 0.0, 1.0);
      float darkRim = (0.24 * ibTight + 0.14 * ibWide + 0.17 * ibCapillary) * uInnerTint;
      float coreGlow = (1.0 - ibWide) * 0.085 * uInnerWide * uInnerTint;
      CcMod = clamp(CcMod * (1.0 - darkRim + coreGlow), 0.0, 1.0);
      float edgeMix = clamp(ibWide * 0.72 + ibTight * 0.34 + ibCapillary * 0.22, 0.0, 1.0);
      fillMod = clamp(uFill * mix(mix(0.88, 0.74, uInnerWide), mix(1.16, 1.30, uInnerWide), edgeMix), 0.0, 1.0);
    }

    // ③ 羊皮纸旧彩 / ④ 赛璐璐平涂 / ⑤ 水墨矿彩 / ⑥ 半调网点政区
    if (uFillPattern > 2.5 && uFillPattern < 3.5 && C.a > 0.05) {
      float washSpot = vnoise(P, 48.0, 91.0) * 0.55 + vnoise(P, 16.0, 103.0) * 0.45;
      fillMod = clamp(fillMod * (0.88 + washSpot * 0.18), 0.0, 1.0);
      CcMod = mix(CcMod, vec3(0.84, 0.76, 0.62), 0.12);
    } else if (uFillPattern > 3.5 && uFillPattern < 4.5 && C.a > 0.05) {
      // ④ 赛璐璐平涂手绘：清爽均匀明快色块 + 国界内侧一道极窄手绘深轮廓收边
      float celRim = smoothstep(0.38, 0.62, ibTight);
      CcMod = clamp(CcMod * (1.0 - celRim * 0.14), 0.0, 1.0);
      fillMod = clamp(mix(uFill * 0.94, min(1.0, uFill * 1.08), celRim), 0.0, 1.0);
    } else if (uFillPattern > 4.5 && uFillPattern < 5.5 && C.a > 0.05) {
      // ⑤ 东方水墨矿彩：国境中央宣纸留白晕淡、沿界与河谷矿彩渗化，高海拔雪峰轻微退色显墨骨
      float inkFlow = vnoise(P, 38.0, 193.0) * 0.5 + 0.5;
      float peakFade = 1.0 - smoothstep(0.45, 0.88, hC) * 0.48;
      float edgeWash = clamp(ibWide * 0.75 + ibTight * 0.45 + 0.28, 0.0, 1.0);
      fillMod = clamp(uFill * edgeWash * (0.76 + 0.30 * inkFlow) * peakFade, 0.0, 1.0);
      CcMod = mix(CcMod, vec3(0.86, 0.85, 0.80), 0.16 * (1.0 - edgeWash));
    } else if (uFillPattern > 5.5 && C.a > 0.05) {
      // ⑥ 半调网点印刷政区：将政区晕边与饱和度打碎成经典报刊 45° 网点
      float edgeDotDens = clamp(0.24 + ibWide * 0.52 + ibTight * 0.34, 0.0, 0.96);
      float pDot = evalHalftoneDot(P, cssZ, edgeDotDens, 0.2618, 0.96);
      fillMod = clamp(uFill * mix(0.62, 1.06, pDot), 0.0, 1.0);
    }

    vec3 Lc = mix(baseLand, CcMod, fillMod * C.a) * shade * 255.0;

    // ② 铜版排线 / 印刷肌理（以及半调印刷下的山地背坡平行阴影排线）：多频自适应 45° 细密斜线，零莫尔纹、分块无缝
    if ((uFillPattern > 1.5 && uFillPattern < 2.5) || uHalftone > 0.05) {
      float logZL = log2(max(0.25, cssZ));
      float lv0 = floor(logZL);
      float lf = fract(logZL);
      float sp0 = 2.8 / pow(2.0, lv0);
      float sp1 = sp0 * 0.5;
      float diag = (P.x + P.y) * 0.70710678;
      float e0 = smoothstep(0.68, 0.94, cos((diag / max(0.08, sp0)) * 6.2831853));
      float e1 = smoothstep(0.68, 0.94, cos((diag / max(0.08, sp1)) * 6.2831853));
      float hatch = mix(e0, e1, lf);
      float shLum = dot(shade, vec3(0.3333));
      float slopeBoost = clamp((1.03 - shLum) * 1.65, 0.0, 0.78);
      if (uFillPattern > 1.5 && uFillPattern < 2.5) {
        float edgeBoost = (ibTight * 0.35 + ibWide * 0.20) * (C.a > 0.05 ? 1.0 : 0.0);
        Lc *= (1.0 - hatch * (0.045 + slopeBoost * 0.11 + edgeBoost * 0.08));
      } else {
        // 半调印刷：用干脆的平行斜向排线表现山地阴坡阴影
        Lc *= (1.0 - hatch * slopeBoost * uHalftone * 0.34);
      }
    }

    // 陆地半调印刷网点（将暗部阴影与画面明暗打碎为复古漫画/旧报半调圆点）
    if (uHalftone > 0.005) {
      float lLum = dot(clamp(Lc / 255.0, 0.0, 1.0), vec3(0.2125, 0.7154, 0.0721));
      float shLumH = dot(shade, vec3(0.3333));
      float dotAmt = clamp((0.86 - lLum) * 0.92 + max(0.0, 1.0 - shLumH) * 0.55, 0.0, 0.88);
      float lDot = evalHalftoneDot(P, cssZ, dotAmt, 0.785398, 0.95);
      vec3 paperTint = mix(Lc, vec3(244.0, 238.0, 224.0), 0.18);
      vec3 pressInk = Lc * 0.74;
      Lc = mix(Lc, mix(paperTint, pressInk, lDot), uHalftone * 0.56);
    }

    // 水墨 8 邻域山脊皴法落墨（《大神》/ 中国山水画风，独立滑块可与任何风格混搭！）
    float effInkLine = max(uInkLine, (uTerrainStyle > 1.5 ? 0.82 : 0.0));
    if (effInkLine > 0.005 && uFlatTerrain < 0.5) {
      float mtnInk = evalInkMountainEdge(uv, P, tx);
      if (mtnInk > 0.005) {
        vec3 sumiCol = vec3(32.0, 35.0, 38.0);
        Lc = mix(Lc, sumiCol, clamp(mtnInk * effInkLine * 0.78, 0.0, 0.86));
      }
    }

    // 海岸内缘接缝：uCoastMode 0=A1 压暗接缝, 1=A2 河流同色加粗, 2=无描边, 3=浮雕双缘(内暗), 4=卡通双阶浪花(清晰轮廓), 5=毛笔顿挫飞白
    if (uCoastMode > 4.5 && uWaterMaskSdf > 0.5) {
      float inkWobIn = vnoise(P, 9.5, 151.0) * 0.58 + vnoise(P, 3.2, 163.0) * 0.42;
      float inkWIn = max(fwLand * (1.70 + inkWobIn * 1.05), 0.042);
      float inkIn = (1.0 - smoothstep(0.0, inkWIn, abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      float flyIn = smoothstep(-0.46, 0.35, vnoise(P, 2.4, 173.0) + inkWobIn * 0.35);
      vec3 inkColIn = mix(vec3(24.0, 26.0, 30.0), uCoastCol * 0.55, 0.25);
      Lc = mix(Lc, inkColIn, inkIn * (0.56 + 0.38 * flyIn));
    } else if (uCoastMode > 3.5 && uCoastMode < 4.5 && uWaterMaskSdf > 0.5) {
      float celLineIn = (1.0 - smoothstep(0.0, max(fwLand * 1.40, 0.042), abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      Lc = mix(Lc, uCoastCol, celLineIn * 0.82);
    } else if (uCoastMode > 2.5 && uCoastMode < 3.5 && uWaterMaskSdf > 0.5) {
      float embIn = (1.0 - smoothstep(0.0, fwLand * 1.45, max(0.0, wm.r - 0.5))) * step(0.498, wm.r) * (1.0 - wideMouthOpen * 0.96);
      Lc *= (1.0 - embIn * 0.28);
    } else if (uCoastMode > 0.5 && uCoastMode < 1.5 && uWaterMaskSdf > 0.5) {
      float coastLineIn = (1.0 - smoothstep(0.0, max(fwLand * 1.40, 0.05), abs(wm.r - 0.5))) * (1.0 - wideMouthOpen * 0.96);
      Lc = mix(Lc, uCoastCol, coastLineIn * 0.66);
    } else if (uCoastMode < 0.5) {
      float coastEdge = (uWaterMaskSdf > 0.5
        ? (1.0 - smoothstep(0.0, fwLand * 1.25, abs(wm.r - 0.5)))
        : (1.0 - smoothstep(0.0, 1.2, abs(wm.r - 0.5) * 6.0))) * uCoastSeam * (1.0 - wideMouthOpen * 0.96);
      Lc *= (1.0 - coastEdge * 0.32);
    }

    // 悬停高亮反馈（无国家纯自然底图模式下关闭地块白高亮，赏图零干扰）
    if (uHideCountries < 0.5 && uHoverRegion > 0.5 && abs(float(rid) - uHoverRegion) < 0.5) {
      Lc = mix(Lc, vec3(255.0, 250.0, 224.0), 0.26);
    }

    // 陆地保色相提亮 + 横纵纸张纤维
    if (uLandLift > 0.001) {
      vec3 cn = clamp(Lc / 255.0, 0.0, 1.0);
      vec3 lifted = 1.0 - pow(max(vec3(1e-4), 1.0 - cn), vec3(1.0 + uLandLift * 0.92));
      float l0 = dot(cn, vec3(0.2125, 0.7154, 0.0721));
      float l1 = dot(lifted, vec3(0.2125, 0.7154, 0.0721));
      vec3 chromaRestore = vec3(l1) + (cn - vec3(l0)) * (1.06 + 0.14 * uLandLift);
      Lc = clamp(mix(lifted, chromaRestore, 0.52), 0.0, 1.0) * 255.0;
    }
    if (uLandPaper > 0.001) {
      float pfL = 1.0 + paperFiber(P) * 0.072 * uLandPaper;
      Lc *= vec3(pfL * (1.0 + 0.010 * uLandPaper), pfL, pfL * (1.0 - 0.014 * uLandPaper));
    }

    // 叠加内陆湖泊面（16K/40K SDF 矢量级平滑湖岸 + 同步保留高原/山地投湖阴影 + 同水系精致湖岸细线）
    float landWaterShdMul = 1.0;
    if (uFlatTerrain < 0.5 && uUseCyclesRelief > 0.5 && uSeaLandShadow > 0.001) {
      float lCycRel = mix(uCyclesRange.x, uCyclesRange.y, sampleCyclesReliefCode(uv));
      float lDrop = max(0.0, 0.994 - lCycRel);
      if (lDrop > 0.001) {
        float lShd = clamp((lDrop * 1.95 * uSeaLandShadow) / (1.0 + lDrop * 1.3), 0.0, 0.42);
        landWaterShdMul = 1.0 - lShd * 0.48;
      }
    }

    if (uShowLakes > 0.5) {
      if (uWaterMaskSdf > 0.5) {
        if (lakeCov > 0.001 || wm.b > 0.5 - fwLake * 2.0) {
          float gradT = smoothstep(0.51, 0.96, wm.b);
          vec3 lakeShallow = mix(uLakeCol, vec3(240.0, 247.0, 252.0), 0.14);
          vec3 lakeDeep    = uLakeCol * 0.91;
          vec3 lakeFill = mix(lakeShallow, lakeDeep, gradT) * (0.97 + 0.03 * vnoise(P, 18.0, 61.0)) * landWaterShdMul;
          // 精致同色系细湖岸线：当宽河面紧挨湖泊入湖口处自动平滑消隐，实现河湖水面贯通
          float lakeBankOpen = (uShowWideRivers > 0.5 && uWideRiverStyle > 0.5)
            ? (1.0 - smoothstep(0.42, 0.54, wideSdf))
            : 1.0;
          float shoreRing = (1.0 - smoothstep(0.0, fwLake * 1.38, abs(wm.b - 0.5))) * lakeBankOpen;
          vec3 shoreCol = mix(uLakeCol * 0.68, mix(uRiverCore, uCoastCol, 0.45), 0.72) * (0.94 / max(0.85, uBright)) * landWaterShdMul;
          Lc = mix(Lc, lakeFill, lakeCov * 0.96);
          Lc = mix(Lc, shoreCol, shoreRing * 0.72);
        }
      } else {
        float stepL = max(0.45, 0.72 * uPx / max(uZoom, 0.25));
        vec2 dL = vec2(stepL) / uMap;
        float lN = texture(uWaterMask, uv + vec2(0.0, -dL.y)).b;
        float lS = texture(uWaterMask, uv + vec2(0.0,  dL.y)).b;
        float lW = texture(uWaterMask, uv + vec2(-dL.x, 0.0)).b;
        float lE = texture(uWaterMask, uv + vec2( dL.x, 0.0)).b;
        float lMin = min(min(lN, lS), min(lW, lE));
        float lMax = max(max(lN, lS), max(lW, lE));

        if (lakeCov > 0.001 || lMax > 0.34) {
          vec2 dCore = vec2(3.0) / uMap;
          float lCore = 0.25 * (
            texture(uWaterMask, uv + vec2( dCore.x,  dCore.y)).b +
            texture(uWaterMask, uv + vec2(-dCore.x,  dCore.y)).b +
            texture(uWaterMask, uv + vec2( dCore.x, -dCore.y)).b +
            texture(uWaterMask, uv + vec2(-dCore.x, -dCore.y)).b
          );
          float gradT = smoothstep(0.32, 0.96, lCore);
          vec3 lakeShallow = mix(uLakeCol, vec3(240.0, 247.0, 252.0), 0.14);
          vec3 lakeDeep    = uLakeCol * 0.91;
          vec3 lakeFill = mix(lakeShallow, lakeDeep, gradT) * (0.97 + 0.03 * vnoise(P, 18.0, 61.0)) * landWaterShdMul;

          float shoreRing = clamp((lMax - lMin) * 1.05, 0.0, 1.0) * smoothstep(0.12, 0.48, lMax);
          vec3 shoreCol = mix(uLakeCol * 0.68, mix(uRiverCore, uCoastCol, 0.45), 0.72) * (0.94 / max(0.85, uBright)) * landWaterShdMul;

          Lc = mix(Lc, lakeFill, lakeCov * 0.96);
          Lc = mix(Lc, shoreCol, shoreRing * 0.70);
        }
      }
    }

    // 现代百科模式宽河道面（uWideRiverStyle > 0.5）：清透浅水蓝填色 + 细河同色精致岸线 + 河口/湖口自动开闸贯通
    // 放在色彩调校管线之前，使宽河面、天然湖泊与近岸浅海 100% 同步共享亮度与滤镜，彻底融为同一水系！
    if (uShowWideRivers > 0.5 && uWideRiverStyle > 0.5 && uWaterMaskSdf > 0.5) {
      float wideLakeMask = uShowLakes > 0.5 ? (1.0 - smoothstep(0.476, 0.514, wm.b)) : 1.0;
      float wideLandGate = smoothstep(0.488, 0.514, wm.r);
      float wFillMask = wideCov * wideLakeMask * wideLandGate;
      if (wFillMask > 0.001 || wideSdf > 0.5 - fwWide * 2.0) {
        // 内部清透浅水蓝（与湖泊同源、略向河流蓝沉淀 14% 显主干层次），并在广域河口段柔和衔接近岸浅海
        float wCenterT = smoothstep(0.52, 0.96, wideSdf);
        vec3 wideBase = mix(uLakeCol, uRiverCore, 0.14);
        vec3 wideFill = mix(mix(wideBase, vec3(236.0, 245.0, 252.0), 0.10), wideBase * 0.93, wCenterT) * landWaterShdMul;

        if (uMouthMode > 0.5 && uOceanMode < 1.5) {
          // 结合 40K 近岸 SDF 与 16K 广域掩膜，为亚马逊/恒河等巨型河口提供更长距离的柔顺融海过渡
          float r16 = texture(uWaterMask, uv).r;
          float mouthNear = 1.0 - smoothstep(0.49, 0.98, wm.r);
          float mouthBroad = 1.0 - smoothstep(0.50, 0.995, r16);
          float mouthT = clamp(max(mouthNear, mouthBroad * 0.85), 0.0, 1.0);
          mouthT = mouthT * mouthT * (3.0 - 2.0 * mouthT);
          vec3 seaTarget = (uMouthMode > 1.5)
            ? (uOceanMode > 0.5 ? vec3(238.0, 244.0, 250.0) : mix(uShelfCol, uWaterRimCol, 0.48))
            : mix(uLakeCol, uWaterRimCol, 0.35);
          wideFill = mix(wideFill, seaTarget, mouthT * 0.88);
        }

        // 两岸精致细河岸线（与细河流/海岸同色系，但在入海口门和入湖口门自动开闸消隐，绝不画封口线！）
        float bankSeaOpen = smoothstep(0.515, 0.68, wm.r);
        float bankLakeOpen = uShowLakes > 0.5 ? (1.0 - smoothstep(0.40, 0.52, wm.b)) : 1.0;
        float bankLine = (1.0 - smoothstep(0.0, fwWide * 1.38, abs(wideSdf - 0.5)))
          * bankSeaOpen * bankLakeOpen * wideLandGate;
        vec3 bankCol = mix(uRiverCore, uCoastCol, 0.30) * (0.96 / max(0.85, uBright)) * landWaterShdMul;

        Lc = mix(Lc, wideFill, clamp(wFillMask * min(1.0, uRiverAlpha + 0.06), 0.0, 1.0));
        Lc = mix(Lc, bankCol, clamp(bankLine * min(1.0, uRiverAlpha * 0.92), 0.0, 0.92));
      }
    }

    // 透明海洋抠底模式严禁把陆地 RGB 与黑/白海混合，直接保留纯正陆地 RGB 并用 Alpha = landCov 抗锯齿，彻底零黑白边！
    if (uOceanMode > 1.5) {
      X = Lc;
    } else {
      X = mix(X, Lc, landCov);
    }
  }

  // ===================== 3. 全局色彩调校与底图 GPU 滤镜（不模糊 2D 文字标注） =====================
  vec3 col = clamp(X / 255.0, 0.0, 1.0);
  // 纯白海面模式下保持海面纯白不被黑场/增益染灰；陆地与正常海洋走完整色彩管线
  float gradeMask = (uOceanMode > 0.5 && uOceanMode < 1.5) ? landCov : 1.0;
  vec3 graded = max(vec3(0.0), (col - uBlackLvl) / max(1e-3, 1.0 - uBlackLvl));
  vec3 warmBal = vec3(1.0 + uWarmth * 0.11, 1.0 + uWarmth * 0.02, 1.0 - uWarmth * 0.12);
  graded = clamp(graded * uBright * uBalance * warmBal, 0.0, 1.0);
  float flum = dot(graded, vec3(0.2125, 0.7154, 0.0721));
  graded = clamp(mix(vec3(flum), graded, uSat), 0.0, 1.0);
  graded = pow(max(graded, vec3(1e-5)), vec3(uGamma));
  if (uVintage > 0.001) {
    vec3 sep = vec3(
      dot(graded, vec3(0.393, 0.769, 0.189)),
      dot(graded, vec3(0.349, 0.686, 0.168)),
      dot(graded, vec3(0.272, 0.534, 0.131))
    );
    graded = mix(graded, clamp(sep, 0.0, 1.0), uVintage * 0.72);
  }
  col = mix(col, graded, gradeMask);
  if (uVignette > 0.001) {
    vec2 local01 = vNdc * 0.5 + 0.5;
    vec2 globalNdc = uTileNdcRect.xy + local01 * uTileNdcRect.zw;
    float vDist = length(globalNdc * vec2(0.86, 1.0));
    float vig = 1.0 - smoothstep(0.42, 1.38, vDist) * uVignette * 0.56;
    col *= mix(1.0, vig, gradeMask);
  }

  // ===================== 4. 传统实心同色宽河道（uWideRiverStyle < 0.5：民国石印/落日星图等风格） =====================
  if (uShowWideRivers > 0.5 && uWideRiverStyle < 0.5 && uWaterMaskSdf > 0.5) {
    float wideSeaCut = smoothstep(0.492, 0.522, wm.r);
    float wideLakeCut = uShowLakes > 0.5 ? (1.0 - smoothstep(0.482, 0.516, wm.b)) : 1.0;
    float wideMask = wideCov * wideSeaCut * wideLakeCut;
    if (wideMask > 0.002) {
      vec3 rCol = uRiverCore / 255.0;
      if (uMouthMode > 0.5 && uOceanMode < 1.5) {
        vec3 targetSrc = (uMouthMode > 1.5)
          ? (uOceanMode > 0.5
              ? vec3(236.0, 242.0, 248.0)
              : mix(uShelfCol, uWaterRimCol, 0.55))
          : mix(uCoastCol, uWaterRimCol, 0.22);
        vec3 cLin = clamp(targetSrc / 255.0, 0.0, 1.0);
        cLin = max(vec3(0.0), (cLin - uBlackLvl) / max(1e-3, 1.0 - uBlackLvl));
        cLin = clamp(cLin * uBright * uBalance * warmBal, 0.0, 1.0);
        float cLum = dot(cLin, vec3(0.2125, 0.7154, 0.0721));
        cLin = clamp(mix(vec3(cLum), cLin, uSat), 0.0, 1.0);
        vec3 mouthTarget = pow(max(cLin, vec3(1e-5)), vec3(uGamma));
        if (uVintage > 0.001) {
          vec3 sepM = vec3(
            dot(mouthTarget, vec3(0.393, 0.769, 0.189)),
            dot(mouthTarget, vec3(0.349, 0.686, 0.168)),
            dot(mouthTarget, vec3(0.272, 0.534, 0.131))
          );
          mouthTarget = mix(mouthTarget, clamp(sepM, 0.0, 1.0), uVintage * 0.72);
        }
        float mouthT = 1.0 - smoothstep(0.48, 0.98, wm.r);
        mouthT = mouthT * mouthT * (3.0 - 2.0 * mouthT);
        rCol = mix(rCol, mouthTarget, mouthT);
      }
      col = mix(col, rCol, clamp(wideMask * uRiverAlpha, 0.0, 1.0));
    }
  }

  float outAlpha = uOceanMode > 1.5 ? landCov : 1.0;
  frag = vec4(col, outAlpha);
}
`;

// 通用高质量抗锯齿矢量丝带着色器（带正半圆端帽 + 圆角拐点，适用于国界/省界/府界/县界/河流/经纬网）
export const RIBBON_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;     // 底图像素坐标
layout(location = 1) in vec2 aNorm;    // 偏移方向（已含斜接长度或端帽方向）
layout(location = 2) in vec2 aUV;      // x: <0 表示圆头端帽外延距离, y: -1..+1 横向距中心
layout(location = 3) in float aWeight; // 线宽权重（河流按流量等级缩放，国界=1）

uniform vec2 uView;
uniform vec2 uCam;
uniform float uZoom;
uniform float uPx;
uniform float uMode;
uniform float uHalfWidth;              // 半宽（底图像素，已在 JS 中按缩放自适应计算）
uniform float uShiftX;                 // 全球 360° 无缝循环周期偏移 (-mapW, 0, +mapW)

out vec2 vUV;
out vec2 vMapPos;
out float vThinFade;
out float vDashDist;

void main() {
  bool isRiver = (uMode > 1.5 && uMode < 2.5);
  float effHalfMap = isRiver ? (uHalfWidth * aWeight) : uHalfWidth;
  float thinFade = 1.0;
  if (isRiver) {
    // 像素底线钳制 + 能量守恒透明度衰减：40K 纤细优雅不糊山谷，且绝不断成蚂蚁虚线！
    float realHalfScr = effHalfMap * max(uZoom, 1e-4);
    float minHalfScr = max(0.56, 0.54 * max(uPx, 1.0));
    if (realHalfScr < minHalfScr) {
      effHalfMap = minHalfScr / max(uZoom, 1e-4);
      thinFade = clamp(pow(realHalfScr / minHalfScr, 0.82), 0.18, 1.0);
    }
  }
  vec2 worldPos = aPos + vec2(uShiftX, 0.0) + aNorm * effHalfMap;
  vec2 scr = (worldPos - uCam) * uZoom;
  vec2 ndc = vec2(scr.x / (0.5 * uView.x), -scr.y / (0.5 * uView.y));
  vUV = aUV;
  vMapPos = aPos + aNorm * effHalfMap;
  vThinFade = thinFade;
  vDashDist = isRiver ? 0.0 : aWeight;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

export const RIBBON_FS = `#version 300 es
precision highp float;

in vec2 vUV;
in vec2 vMapPos;
in float vThinFade;
in float vDashDist;
out vec4 frag;

uniform sampler2D uWaterMask;         // R=陆地掩膜(或16K SDF), G=海岸距离场, B=内陆湖泊掩膜(或16K SDF)
uniform sampler2D uWaterPyrAtlas;     // 40K 流式海岸/湖泊 SDF 瓦片图集
uniform sampler2D uWaterPyrPageTable; // 40K 流式海岸/湖泊页表
uniform float uUseWaterPyr;
uniform float uWaterPyrOvOnly;
uniform vec4  uWaterPyrDims;
uniform vec4  uWaterPyrTileInfo;
uniform vec2 uMap;
uniform float uWrapX;
uniform float uWaterMaskSdf;     // 1.0=16K/40K SDF 精确海岸/湖岸切齐模式
uniform float uMaskRivers;       // 1.0=启用河流海岸裁剪与湖泊自动遮罩
uniform float uClipToLand;       // 1.0=透明海洋抠底模式下将行政边界严格裁剪在陆地掩膜内，杜绝发光晕溢出海洋
uniform float uShowLakes;        // 是否开启了湖泊显示（关闭湖泊时自动露出湖底河道）
uniform float uHideInWideRiver;  // 1.0=浅填宽河面模式下，自动在宽河道内部隐藏中心细河线（支流顺滑汇入岸边，绝无重影与出海戳线）
uniform float uCaspianAsLake;    // 1.0=里海按湖泊处理，河流严格贴齐里海湖岸
uniform float uZoom;
uniform float uPx;
uniform float uDashMode;         // 0=实线, 1=虚线, 2=点划线

uniform vec3 uColor;
uniform vec3 uCoreColor;
uniform vec3 uHaloColor;
uniform vec3 uMouthSeaCol;     // 河口入海过渡浅水色
uniform vec3 uMouthLakeCol;    // 入湖口过渡湖水色
uniform float uAlpha;
uniform float uMode;   // 0=普通抗锯齿线条(省/府/县/国界), 1=内白外黄发光国界, 2=纯净渐粗矢量河流

vec4 sampleRibbonWaterMask(vec2 mapPos) {
  vec2 uv = vec2(
    uWrapX > 0.5 ? fract(mapPos.x / uMap.x) : clamp(mapPos.x / uMap.x, 0.0002, 0.9998),
    clamp(mapPos.y / uMap.y, 0.0002, 0.9998)
  );
  vec4 wm = texture(uWaterMask, uv);
  if (uUseWaterPyr > 0.5 && uWaterPyrOvOnly < 0.5) {
    vec2 lvlPx = uv * uWaterPyrDims.xy;
    ivec2 tc = clamp(ivec2(floor(lvlPx / uWaterPyrTileInfo.y)), ivec2(0), ivec2(uWaterPyrDims.zw) - 1);
    vec4 pt = texelFetch(uWaterPyrPageTable, tc, 0);
    int slotX = int(pt.r * 255.0 + 0.5);
    if (slotX < 250) {
      int slotY = int(pt.g * 255.0 + 0.5);
      vec2 localPx = clamp(lvlPx - vec2(tc) * uWaterPyrTileInfo.y + vec2(uWaterPyrTileInfo.z), vec2(1.5), vec2(uWaterPyrTileInfo.x - 1.5));
      vec2 slotOrigin = vec2(float(slotX), float(slotY)) * uWaterPyrTileInfo.x;
      vec2 p = localPx - 0.5;
      vec2 ii = floor(p);
      vec2 ff = p - ii;
      vec2 f2 = ff * ff;
      vec2 f3 = f2 * ff;
      vec2 w0 = (1.0 / 6.0) * (-f3 + 3.0 * f2 - 3.0 * ff + 1.0);
      vec2 w1 = (1.0 / 6.0) * (3.0 * f3 - 6.0 * f2 + 4.0);
      vec2 w2 = (1.0 / 6.0) * (-3.0 * f3 + 3.0 * f2 + 3.0 * ff + 1.0);
      vec2 w3 = (1.0 / 6.0) * f3;
      vec2 g0 = w0 + w1;
      vec2 g1 = w2 + w3;
      vec2 h0 = clamp((w1 / max(g0, vec2(1e-5))) - 0.5 + ii, vec2(0.5), vec2(uWaterPyrTileInfo.x - 0.5));
      vec2 h1 = clamp((w3 / max(g1, vec2(1e-5))) + 1.5 + ii, vec2(0.5), vec2(uWaterPyrTileInfo.x - 0.5));
      vec4 t00 = texture(uWaterPyrAtlas, (slotOrigin + vec2(h0.x, h0.y)) / uWaterPyrTileInfo.w);
      vec4 t10 = texture(uWaterPyrAtlas, (slotOrigin + vec2(h1.x, h0.y)) / uWaterPyrTileInfo.w);
      vec4 t01 = texture(uWaterPyrAtlas, (slotOrigin + vec2(h0.x, h1.y)) / uWaterPyrTileInfo.w);
      vec4 t11 = texture(uWaterPyrAtlas, (slotOrigin + vec2(h1.x, h1.y)) / uWaterPyrTileInfo.w);
      wm = mix(mix(t11, t01, g0.x), mix(t10, t00, g0.x), g0.y);
    }
  }
  if (uCaspianAsLake > 0.5 && uWrapX > 0.5 &&
      uv.x >= 0.6283 && uv.x <= 0.6533 && uv.y >= 0.2935 && uv.y <= 0.3765) {
    float caspLake = clamp(1.0 - wm.r, 0.0, 1.0);
    if (caspLake > 0.002) {
      wm.b = max(wm.b, caspLake);
      wm.r = 1.0;
    }
  }
  return wm;
}

float evalDashMask() {
  if (uDashMode < 0.5) return 1.0;
  float scrPx = vDashDist * max(uZoom, 1e-4) / max(uPx, 1.0);
  if (uDashMode < 1.5) {
    // 经典虚线：11px 周期（实 + 空）
    float phase = fract(scrPx / 11.0);
    return smoothstep(0.0, 0.06, phase) * (1.0 - smoothstep(0.54, 0.62, phase));
  }
  if (uDashMode < 2.5) {
    // 地图学点划线：18px 周期（长划 + 空 + 圆点 + 空）
    float phase = fract(scrPx / 18.0);
    float seg1 = smoothstep(0.0, 0.04, phase) * (1.0 - smoothstep(0.46, 0.51, phase));
    float seg2 = smoothstep(0.66, 0.70, phase) * (1.0 - smoothstep(0.79, 0.83, phase));
    return max(seg1, seg2);
  }
  // 地图学双点划线（— · · —）：24px 周期（长划 + 点 + 点，经典国界与未定界线型）
  float phase = fract(scrPx / 24.0);
  float s1 = smoothstep(0.0, 0.035, phase) * (1.0 - smoothstep(0.42, 0.46, phase));
  float s2 = smoothstep(0.57, 0.60, phase) * (1.0 - smoothstep(0.66, 0.69, phase));
  float s3 = smoothstep(0.79, 0.82, phase) * (1.0 - smoothstep(0.88, 0.91, phase));
  return max(s1, max(s2, s3));
}

void main() {
  float capT = max(0.0, -vUV.x);
  float d = length(vec2(capT, vUV.y));
  if (d > 1.0) discard;

  if (uMode > 0.5 && uMode < 1.5) {
    // uMode = 1: 内白外黄渐变发光国界
    float dm = evalDashMask();
    if (dm <= 0.01) discard;
    float landClip = 1.0;
    if (uClipToLand > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      landClip = uWaterMaskSdf > 0.5 ? smoothstep(0.478, 0.514, wm.r) : smoothstep(0.30, 0.62, wm.r);
      if (landClip <= 0.004) discard;
    }
    float core = 1.0 - smoothstep(0.24, 0.56, d);
    float halo = exp(-d * d / 0.52) * (1.0 - smoothstep(0.86, 1.0, d));
    vec3 glowCol = mix(uHaloColor, uCoreColor, core);
    glowCol = mix(uHaloColor * vec3(0.96, 0.72, 0.34), glowCol, smoothstep(0.96, 0.42, d));
    float glowA = clamp((core + halo * 0.94) * uAlpha * dm * landClip, 0.0, 1.0);
    frag = vec4(glowCol, glowA);
  } else if (uMode >= 1.5 && uMode < 2.5) {
    // uMode = 2: 出版级矢量河流（全连续柔和抗锯齿 + 零穿湖/零戳海/宽河面隐身）
    float aa = 1.0 - smoothstep(0.45, 1.0, d);
    float edgeSoft = smoothstep(0.42, 0.95, d) * 0.22;
    vec3 rCol = mix(uCoreColor, uHaloColor, edgeSoft);
    float maskK = 1.0;
    if (uMaskRivers > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      float landFade = uWaterMaskSdf > 0.5
        ? smoothstep(0.496, 0.530, wm.r)
        : smoothstep(0.30, 0.62, wm.r);
      float lakeHide = uShowLakes > 0.5
        ? (uWaterMaskSdf > 0.5
            ? (1.0 - smoothstep(0.478, 0.518, wm.b))
            : (1.0 - smoothstep(0.28, 0.62, wm.b)))
        : 1.0;
      float wideHide = (uHideInWideRiver > 0.5 && uWaterMaskSdf > 0.5)
        ? (1.0 - smoothstep(0.480, 0.542, wm.a))
        : 1.0;
      maskK = landFade * lakeHide * wideHide;
      if (maskK <= 0.004) discard;
    }
    frag = vec4(rCol, aa * uAlpha * vThinFade * maskK);
  } else if (uMode >= 2.5 && uMode < 3.5) {
    // uMode = 3: 双线夹心国界（细腻深色中轴主线 + 两侧柔和浅色护边，在山地与浓色政区上清晰绝伦）
    float dm = evalDashMask();
    if (dm <= 0.01) discard;
    float landClip = 1.0;
    if (uClipToLand > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      landClip = uWaterMaskSdf > 0.5 ? smoothstep(0.478, 0.514, wm.r) : smoothstep(0.30, 0.62, wm.r);
      if (landClip <= 0.004) discard;
    }
    float outerAA = 1.0 - smoothstep(0.72, 1.0, d);
    float coreM = 1.0 - smoothstep(0.26, 0.44, d);
    vec3 casedCol = mix(uCoreColor, uColor, coreM);
    float casedA = clamp(mix(outerAA * 0.46, 1.0, coreM) * uAlpha * dm * landClip, 0.0, 1.0);
    frag = vec4(casedCol, casedA);
  } else if (uMode >= 4.5) {
    // uMode = 5: 水墨毛笔飞白国界（沿路径噪声扰动粗细模拟顿挫，笔锋两侧枯墨飞白，40K 放大依然书法感十足）
    float landClip = 1.0;
    if (uClipToLand > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      landClip = uWaterMaskSdf > 0.5 ? smoothstep(0.478, 0.514, wm.r) : smoothstep(0.30, 0.62, wm.r);
      if (landClip <= 0.004) discard;
    }
    float pAlong = vDashDist * 0.24;
    float wobble = sin(pAlong * 1.7 + sin(pAlong * 0.53) * 2.1) * 0.24
                 + sin(pAlong * 4.3 + vMapPos.x * 0.05) * 0.12;
    float effRad = clamp(0.68 + wobble, 0.36, 0.98);
    float coreInk = 1.0 - smoothstep(effRad * 0.45, effRad, d);
    // 笔锋侧边与收笔飞白细纹
    float bristle = sin(vUV.y * 14.0 + pAlong * 0.65) * 0.5 + 0.5;
    float dryFade = smoothstep(0.18, 0.85, sin(pAlong * 2.7 + vMapPos.y * 0.07) * 0.5 + 0.5);
    float inkDensity = mix(0.62, 1.0, dryFade) * mix(1.0, 0.45 + 0.55 * bristle, smoothstep(0.28, 0.82, d));
    float finalA = clamp(coreInk * inkDensity * uAlpha * landClip, 0.0, 0.96);
    if (finalA <= 0.01) discard;
    frag = vec4(uColor * mix(0.82, 1.10, d * 0.5), finalA);
  } else if (uMode >= 3.5) {
    // uMode = 4: 柔和压槽暗影界（无彩色硬线，沿国界投出细腻微凹立体阴影，极简高级）
    float landClip = 1.0;
    if (uClipToLand > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      landClip = uWaterMaskSdf > 0.5 ? smoothstep(0.478, 0.514, wm.r) : smoothstep(0.30, 0.62, wm.r);
      if (landClip <= 0.004) discard;
    }
    float groove = exp(-d * d / 0.28) * (1.0 - smoothstep(0.72, 1.0, d));
    frag = vec4(uColor * 0.45, clamp(groove * 0.58 * uAlpha * landClip, 0.0, 0.82));
  } else {
    // uMode = 0: 普通实线 / 虚线 / 点划线 / 双点划线（国界 / 省界 / 府界 / 县界 / 经纬网）
    float dm = evalDashMask();
    if (dm <= 0.01) discard;
    float landClip = 1.0;
    if (uClipToLand > 0.5) {
      vec4 wm = sampleRibbonWaterMask(vMapPos);
      landClip = uWaterMaskSdf > 0.5 ? smoothstep(0.478, 0.514, wm.r) : smoothstep(0.30, 0.62, wm.r);
      if (landClip <= 0.004) discard;
    }
    float aa = 1.0 - smoothstep(0.42, 1.0, d);
    frag = vec4(uColor, aa * uAlpha * dm * landClip);
  }
}
`;
