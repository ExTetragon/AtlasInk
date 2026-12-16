# AtlasInk Jade `v0.2.1`

**AtlasInk Jade** 是 AtlasInk 平台的历史地理与架空世界地图编辑器模块，基于原生 **WebGL2 + HTML5 Canvas** 构建，无前端打包框架依赖，支持在现代浏览器中实时渲染 40K 级地形山影、流式水系瓦片、共享拓扑政区与矢量河网。

> 本模块遵循仓库根目录的 [GPL-3.0 LICENSE](../../LICENSE)。出于体积与版权合规要求，本仓库**仅包含纯前端源码与构建/同步脚本**，不包含大体积 GIS 底图数据包（`web/packs/`）与商业字体文件（`web/fonts/`）。

---

## 核心特性（v0.2.1）

- **流式 40K 底图管线**：支持金字塔瓦片按视口动态流式加载，内置 WebGL2 实时地形山影、海底浮雕、水深色带、海岸线与矢量分级河网渲染。
- **7 套出版级风格预设 + 三层底图定制面板**：
  - 内置现代百科、民国石印、落日星图、谭图古韵、羊皮古卷、战术推演、极简素海 7 套视觉模板；
  - 面板按 **风格 ｜ 要素 ｜ 高级** 三层渐进组织，支持自定义风格保存、导出与导入；
  - 严格执行 **地图内容与视觉风格解耦**（切换风格不会改动国家配色、政区归属、占领状态、地名与年代）。
- **自适应工作台交互**：支持悬浮胶囊与贴边工作台双模式、顶栏 / 左工具条 / 右抽屉独立贴边混搭、全局深色取色器、Tab 纯屏浏览与独立防丢档保护快照。
- **自由图幅框选与高清导出**：内置常用历史图幅预设与自定义图幅保存，支持两点自由定框、分块高清导出 JPG 及透明海洋 PNG。
- **纯静态解耦部署**：支持将纯前端静态资源部署至 Cloudflare Pages，同时将底图与静态资源分离托管至 Cloudflare R2 或任意支持 CORS 的对象存储。

---

## 目录结构

```text
apps/jade/
├─ web/
│  ├─ index.html              # 编辑器主页面
│  ├─ deploy-config.js        # 外部运行时配置（本地默认留空，静态部署自动生成）
│  ├─ css/style.css           # 工作台样式表
│  └─ js/                     # WebGL2 渲染、风格管理、导出与交互核心（13 个原生 ES 模块）
├─ scripts/
│  ├─ serve.mjs               # 本地零依赖 HTTP 预览服务（默认 127.0.0.1:8791）
│  ├─ build_pages_dist.mjs    # 生成 Cloudflare Pages 纯静态发布目录（dist_pages/）
│  └─ upload_r2_packs.mjs     # 零依赖 S3v4 并发与大文件分片同步至 Cloudflare R2
├─ r2_upload_config.example.txt
├─ AGENTS.md
└─ .gitignore
```

---

## 快速开始（本地运行）

**前置要求**：已安装 Node.js 18 或更高版本。

1. **准备底图数据源（二选一）**：
   - **本地底图**：将符合 Jade 格式的底图包目录放置在 `apps/jade/web/packs/`（需包含 `index.json` 及各底图包目录）；
   - **远程底图**：编辑 `apps/jade/web/deploy-config.js`，通过 `window.__JADE_CONFIG__.packsBaseUrl` 指向支持 CORS（`Access-Control-Allow-Origin: *`）的底图公开 URL。
2. **可选字体**：编辑器的国名标注默认可回退系统衬线/宋体；如自备字库文件，可放在 `apps/jade/web/fonts/` 或配置 `fontsBaseUrl`。
3. **启动本地预览**：
   ```bash
   cd apps/jade
   node scripts/serve.mjs
   ```
   浏览器打开 `http://127.0.0.1:8791/` 即可使用。

---

## 静态分离部署（Cloudflare Pages + R2）

1. 复制 `r2_upload_config.example.txt` 为本机私密配置文件 `r2_upload_config_do_not_upload_to_GitHub.txt`（已由 `.gitignore` 忽略，**切勿提交至 Git**），填入你的 R2 公开域名与 S3 API 凭证。
2. 将本地底图同步至 R2（支持 ListObjectsV2 极速对账与 >8 MB 文件 5 MB 分片上传）：
   ```bash
   node scripts/upload_r2_packs.mjs
   ```
3. 打包纯静态前端至 `dist_pages/`（不含大体积底图与字体，总计 < 1 MB）：
   ```bash
   node scripts/build_pages_dist.mjs
   ```
4. 将 `dist_pages/` 部署到 Cloudflare Pages，或在 Cloudflare Pages 关联仓库并设置构建命令：
   ```bash
   node apps/jade/scripts/build_pages_dist.mjs --packs-url <你的R2公开地址>
   ```
   输出目录填写 `apps/jade/dist_pages`。
