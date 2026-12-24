# AtlasInk Portal

**AtlasInk Portal** 是 AtlasInk 双引擎地图平台的公用门户网站（零外部依赖原生 HTML5 / CSS3 / ES Modules），承接平台品牌展示、**AtlasInk Jade** 与 **AtlasInk Ravine** 双主编辑器入口分发、协同工作流图解、使用指南与数据合规声明。

## 目录结构

```text
apps/portal/
├─ web/
│  ├─ index.html              # 平台首页（深色墨玉极简风 + 等高线舞台 + 7 套风格交互预览）
│  ├─ modules.html            # 模块详情（Jade 深度解析 / Ravine 规划 / 对照表与路线图）
│  ├─ guide.html              # 使用指南（快速开始 / Pages+R2 部署 / Pack 规范预告 / FAQ / 日志）
│  ├─ about.html              # 关于与合规声明（项目缘起 / 模块结构 / GPL-3.0 / 合规声明）
│  ├─ portal-config.js        # 运行时外部配置（由本地开发或部署构建覆盖）
│  ├─ css/
│  │  ├─ tokens.css           # 设计系统变量（与 apps/jade 对齐）
│  │  ├─ base.css             # 重置、排版、吸顶顶栏、页脚与共享组件
│  │  ├─ pages.css            # 首页各屏段专属视觉与交互样式
│  │  └─ subpages.css         # 子页面共享布局与组件样式
│  ├─ js/
│  │  ├─ config.js            # 读取运行时配置并解析路由与状态
│  │  ├─ layout.js            # 共享导航栏、移动端抽屉、页脚与动态链接绑定
│  │  ├─ hero_canvas.js       # Marching Squares 程序化等高线与经纬网画布
│  │  ├─ style_showcase.js    # 基于 Jade themes.js 真实色板的 7 套风格预览台
│  │  └─ guide_toc.js         # 指南页目录滚动高亮与代码块一键复制
│  └─ assets/
│     ├─ favicon.svg          # AtlasInk 墨玉矢量图标
│     └─ showcase/            # 预留实机渲染截图插槽
├─ scripts/
│  └─ serve.mjs               # Portal 独立本地预览服务（默认 127.0.0.1:8792）
├─ AGENTS.md
└─ README.md
```

## 本地预览

**方式一：整站一体化联调预览（推荐，同时托管 `/` 与 `/jade/`）**

```bash
node scripts/serve_site.mjs
```

浏览器打开 `http://127.0.0.1:8790/` 即可浏览首页并直接点击进入 `/jade/`。

**方式二：仅预览 Portal 模块**

```bash
node apps/portal/scripts/serve.mjs
```

浏览器打开 `http://127.0.0.1:8792/`。
