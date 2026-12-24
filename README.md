# AtlasInk

**AtlasInk** 是一个面向地图创作者与历史地理爱好者的开源双引擎地图制作与编辑平台（遵循根目录 [GNU GPL v3.0](LICENSE) 协议），包含公用门户、浏览器端实时地图编辑器 **Jade** 以及规划中的服务端精密底图制作工具 **Ravine**。

---

## 仓库结构

```text
AtlasInk/
├─ apps/
│  ├─ portal/          # 公用门户站点（主页 / 模块详情 / 使用指南 / 关于与合规，零构建依赖）
│  ├─ jade/            # AtlasInk Jade v0.2.1（原生 WebGL2 实时地图编辑器与静态部署脚本）
│  └─ ravine/          # AtlasInk Ravine（规划中：服务端 GIS 底图制作与 Jade 底图包封装）
├─ scripts/
│  ├─ serve_site.mjs       # 本地整站一体化预览服务（同时托管 / 与 /jade/，默认 127.0.0.1:8790）
│  └─ build_site_dist.mjs  # Cloudflare Pages 整站聚合打包脚本（输出 dist_site/）
├─ LICENSE             # GNU GPL v3.0
└─ README.md
```

各子模块详细说明：
- **Portal 公用门户**：[apps/portal/README.md](apps/portal/README.md) ｜ [apps/portal/AGENTS.md](apps/portal/AGENTS.md)
- **Jade 地图编辑器**：[apps/jade/README.md](apps/jade/README.md) ｜ [apps/jade/AGENTS.md](apps/jade/AGENTS.md)

---

## 快速开始（本地联调）

**前置要求**：Node.js 18 或更高版本（零第三方 npm 依赖）。

1. **启动整站一体化预览**（同时挂载门户 `/` 与编辑器 `/jade/`）：
   ```bash
   node scripts/serve_site.mjs
   ```
   打开浏览器访问 `http://127.0.0.1:8790/`（或直接访问 `http://127.0.0.1:8790/jade/`）。
   如需指定仓库外的本地底图数据包目录，可设置环境变量 `JADE_DATA_DIR`。

2. **单独启动子模块**：
   - 仅预览门户：`node apps/portal/scripts/serve.mjs`（默认 `http://127.0.0.1:8792/`）
   - 仅启动 Jade（含本地服务端拼接支持）：`cd apps/jade && node scripts/serve.mjs`（默认 `http://127.0.0.1:8791/`）

---

## 整站聚合部署（Cloudflare Pages + R2）

本仓库仅维护纯静态前端源码与脚本，大体积 GIS 底图数据包与商业授权字体不提交入库，由本地数据盘或 Cloudflare R2 独立托管：

1. 将本地底图包同步至 R2（详见 [apps/jade/README.md](apps/jade/README.md)）：
   ```bash
   cd apps/jade
   node scripts/upload_r2_packs.mjs
   ```
2. 聚合构建整站纯静态发布包（输出目录 `dist_site/`，不修改 `apps/jade/` 源码）：
   ```bash
   node scripts/build_site_dist.mjs --packs-url <你的R2公开地址>
   ```
   如仅部署公用门户并将 Jade 指向独立域名：
   ```bash
   node scripts/build_site_dist.mjs --portal-only --jade-url <Jade独立部署地址>
   ```
3. 在 Cloudflare Pages 中关联本仓库，构建命令填写上述打包命令，输出目录填写 `dist_site`。

---

## 协作边界与合规红线

- **目录隔离**：各模块维护各自的 `AGENTS.md` 与 `.gitignore`，修改某一模块时不得越界改动其他模块源码。
- **数据与版权红线**：严禁将任何 API 密钥、私密上传配置（`r2_upload_config*.txt`）、原始官方 GIS 数据包（`.gdb` / `.shp` / `packs/`）及商业授权字库（`fonts/*.ttf`）提交至 Git 仓库。
- **开源协议**：全部程序代码遵循 [GNU General Public License v3.0](LICENSE)。
