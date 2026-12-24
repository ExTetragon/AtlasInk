# Showcase 实机样张插槽

本目录预留用于存放 **AtlasInk Jade** / **AtlasInk Ravine** 的真实地图渲染截图。

## 启用方式

1. 将经过压缩优化的实机截图（建议 `.webp` 或 `.jpg`，宽高比 `16:10`，单图建议 `< 400 KB`）放入本目录，例如：
   - `cambridge_atlas.webp`
   - `roc_litho.webp`
   - `cyberpunk_neon.webp`
   - `tan_atlas.webp`
   - `parchment_engraving.webp`
   - `tactical_dark.webp`
   - `minimal_white.webp`
2. 在 `apps/portal/web/portal-config.js` 的 `showcaseImages` 中添加映射即可自动在首页风格预览台中启用，无需修改 HTML 或业务脚本：
   ```js
   window.__ATLASINK_PORTAL__ = {
     showcaseImages: {
       cambridge_atlas: 'assets/showcase/cambridge_atlas.webp',
     },
   };
   ```

未配置截图时，首页风格预览台会自动以源自 `apps/jade/web/js/themes.js` 的真实色板渲染精绘矢量舆图示意。
