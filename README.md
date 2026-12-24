# multi-industry-theme

基于 **Astro 7 + EmDash 1.8 + Cloudflare Workers** 的多行业企业官网主题与内容管理系统。正式工程当前以 Advertising Industry Pack V1.0、Commercial Theme V1.0、五语内容体系和十色视觉 Token 为基础，面向“同一通用主题承载多个行业包、内容中心、主题皮肤与企业配置”的场景。

[![一键部署到Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/best2006/best2006)

> **当前状态：`development / not-accepted`。** 商业主题 `commercial-theme@1.0.0` 是开发态身份，不代表 QA 已验收、生产就绪或已经上线。项目包 `multi-industry-theme@0.0.3` 与主题发布版本分离。所有远程部署、迁移、备份、恢复和缓存操作仍需单独书面批准；当前没有执行过这些远程操作。

## 当前版本与工具链

| 项目 | 当前值 |
|---|---|
| 项目包 | `multi-industry-theme@0.0.3`，private |
| 商业主题身份 | `commercial-theme@1.0.0`，`development / not-accepted` |
| Advertising 行业包 | `1.0.0`，Schema `1`，`manifestHash=sha256:7f9b8081…11bbc` |
| EmDash / `@emdash-cms/cloudflare` | `1.8.0 / 1.8.0`，保持精确同版 |
| Astro / Cloudflare Adapter / React Adapter | `7.5.2 / 15.0.0 / 7.1.10` |
| React / React DOM | `19.2.4 / 19.2.4` |
| Tailwind CSS / Vite 插件 | `4.3.5 / 4.3.5` |
| `cf` / `wrangler` | `1.1.0 / 4.175.0` |
| 实测 Node / npm | `v24.22.0 / 11.19.1` |
| 包管理器与锁文件 | npm；`package-lock.json`，lockfileVersion 3 |
| 锁文件 SHA-256 | `56a49f47ec9c5365a9ffbfa7aaf1591bf1426fcc44e2babc194acee546c90d79` |
| 发布记录 | `infra/releases/commercial-theme.json`，153 文件，`sourceDigest=sha256:5dad12ab1316ae9f0b35548925b1a0aab1cd743a8f1ae3f4aeda07382862d536` |
| 当前发布校验 | `node scripts/validate-theme-release.mjs --check` 退出 0 |
| 字体配置归属 | `astro.config.mjs` SHA-256 `fe3df3d4cc8cfc48b9b6a89d16f7d24c71fa40345b31495520155164c322d3e3`；`fonts:false` 已在最终增量起点进入 QA 基线，本轮未修改该文件（批次 1B 历史新增见 Changelog §2） |

### Node 支持矩阵

`infra/version-matrix.json` 声明的有效要求：

- Node 最低 `22.23.4`；支持线 `^22.23.0`、`^24.22.0`、`^26.12.0`，其中 22 线实际下限由 `22.23.4` 覆盖。
- npm 最低 `9.6.5`（Astro 要求），本工程已在 npm `11.19.1` 复验。
- `.node-version` 固定为 `24.22.0`；使用 fnm、mise、asdf 等版本管理器时应自动选用该补丁版本。
- 本工作区便携运行时位于 `F:\Website-Theme\.tools\node-v24.22.0-win-x64`。新 PowerShell 终端可显式选择：

```powershell
$env:Path = 'F:\Website-Theme\.tools\node-v24.22.0-win-x64;' + $env:Path
node -v   # v24.22.0
npm -v    # 11.19.1
```

工程根 `package.json` 没有 `engines` 字段，版本门禁以 `infra/version-matrix.json` 和 `scripts/validate-deployment.mjs` 为准。请使用 npm 与现有 `package-lock.json`；不要混用其他包管理器重写依赖树。安装依赖使用 `npm ci`，不要为追新擅自升级 EmDash、Astro、Cloudflare Adapter 或删除版本/锁文件校验。

## 功能范围

- **Commercial Theme V1.0**：九类页面、内容中心、企业导航/页脚、搜索、询盘表单、SEO/结构化数据、响应式与 RTL、五语（`zh-cn` 默认、`en`、`es`、`ru`、`ar`）回退。
- **通用视觉系统**：十套颜色 Skin、明暗 Mode、四种 Shape、四种 Material 的独立 Token；访客偏好在浏览器端保存。
- **Advertising Industry Pack**：六类内容模型、分类/标签/属性、P01–P10 模块、内容中心、关联与发布治理。`projects` 为内部集合，不是公开路由。
- **EmDash 管理后台**：`/_emdash/admin`；后台 UI 字体显式使用系统字体（`fonts: false`），构建不再访问 Google Fonts 元数据。
- **Cloudflare 运行时**：Workers、D1 `DB`、R2 `MEDIA`、Durable Object `EMDASH_ROOMS / EmDashRoom`、每分钟 Cron 基线、Route Cache。当前 `cloudflare.config.ts` 只有一组基线资源名，**不是已隔离的 Staging/Production 配置**。

## 目录结构

```text
multi-industry-theme/
├─ src/
│  ├─ pages/             # 公开页面、五语镜像、API、sitemap；服务端渲染
│  ├─ layouts/           # Base、内容中心列表/详情布局
│  ├─ components/        # commercial、content、navigation、forms、seo、common
│  ├─ theme/             # Token、global/commercial CSS、主题偏好、route rules
│  ├─ i18n/              # 五语词典、路由与格式化
│  ├─ lib/               # 内容查询、公开契约、询盘与媒体辅助
│  ├─ integrations/      # advertising-governance、site-operations 宿主描述符
│  ├─ plugins/           # 对应原生插件规则/初始化/询盘能力
│  ├─ industry/          # active registry 与 routes manifest 生成物
│  └─ worker.ts          # EmDashWorker、EmDashRoom、PluginBridge 导出
├─ industry-packs/       # _template 与 advertising（模型、治理、映射、测试）
├─ site-config/          # 8 个非 Secret 站点配置
├─ seed/                 # 组合后 schema seed 与公开站点初始化输入
├─ scripts/              # 组合、路由、行业包、发布与部署静态校验
├─ tests/                # frontend、deployment、integration、content
├─ infra/                # 版本矩阵、释放记录、部署画像与非 Secret 模板
├─ docs/                 # 工程 Changelog、生命周期、Staging 验收准备
├─ astro.config.mjs      # Astro/EmDash/Cloudflare/i18n/cache 配置
├─ cloudflare.config.ts  # cf/config 的 Worker/D1/R2/DO/Cron 基线
├─ .node-version         # Node 补丁版本 24.22.0
└─ package-lock.json     # npm 可复现依赖解析
```

更完整的路由/数据规则见 `industry-packs/advertising/`、`src/industry/routes.manifest.json`、`infra/version-matrix.json` 与 `infra/deployment-profile.json`。

## 初始化与开发

1. 选择受支持的 Node，确认 `node -v` 为 `.node-version` 指定的 `v24.22.0`（或矩阵允许的兼容线）。
2. 在工程根安装锁文件依赖：

```powershell
npm ci
```

3. 本地开发与 CMS：

```powershell
npm run dev
```

本地地址通常为 `http://localhost:4321/`，管理后台为 `http://localhost:4321/_emdash/admin`。首次启动按本地向导完成开发环境初始化。开发状态只使用本地/隔离数据库与存储，不下发 D1/R2/Cron 远程操作，不使用生产凭据。

4. Secret 只通过 Cloudflare Worker Secrets 或未跟踪的本地 `.env` / `.dev.vars` 注入；`infra/env.example` 仅列名称且值为空。不要提交、打印或复制真实值。网络、路由与数据源的完整边界见 [部署生命周期](docs/DEPLOYMENT-LIFECYCLE.md)。

## 测试与质量门禁

先在 PowerShell 将 PATH 指向 Node `v24.22.0`，再按需要执行：

| 目的 | 命令 |
|---|---|
| 内容模型/路由/部署静态预检 | `npm run validate-packs`；`npm run compose-seed -- --check`；`npm run generate-content-routes -- --check`；`npm run validate-deployment` |
| Astro/TypeScript 诊断 | `npm run typecheck` |
| 商业主题发布记录一致性 | `node scripts/validate-theme-release.mjs --check` |
| 前端/内容/治理/行业包 | `node --test tests/frontend/*.test.mjs`；`node --test tests/content/*.test.mjs`；`node --test tests/integration/advertising-governance/*.test.mjs tests/integration/site-operations/*.test.mjs`；`node --test industry-packs/advertising/tests/*.test.mjs` |
| 部署、生成器、发布记录与生产预览回归 | `npm run test:deployment` |

说明：

- `validate-theme-release --check` 只读；只有经发布 Owner 授权后才可运行 `--update` 重算发布记录。
- 2026-12-21 最终全量复验（Node `v24.22.0` / npm `11.19.1`）：`typecheck` 191 files / 0 errors、前端 84/84、部署 65/65（含真实 production-preview）、治理＋site-operations 集成 **49/49**、行业包 75/75、内容 13/13，静态校验与默认构建均退出 0。Owner 已授权最小更新旧 `plugins` 断言：旧版已能拒绝未知插件，但会误接受 descriptor 缺失、重复或顺序错误，且未在 EmDash 配置块断言 `fonts:false`；新版严格精确有序各一次，并补齐块内 `fonts:false`、`mcp:false`、`session:"disabled"`、`coalesce:false`、R2 `MEDIA` 配置断言。`astro.config.mjs` 的 `fonts:false` 已在最终增量起点进入 QA 基线（SHA-256 `fe3df3d4…` 未变），最终增量没有修改该文件。完整实测摘要见 [CHANGELOG](docs/CHANGELOG.md)。

## 构建与本地预览

默认生产构建（确保未设置 `PUBLIC_COMMERCIAL_PREVIEW`）：

```powershell
Remove-Item Env:PUBLIC_COMMERCIAL_PREVIEW -ErrorAction SilentlyContinue
npm run build
```

输出位于 `.cloudflare/output/v1/workers/default/`（Cloudflare Build Output，不是 Vite 默认 `dist/` 发布目录）。2026-12-21 最终实测为 838 文件、32,424,779 bytes、0 个字体资产；三类字体警告均为 0，仅剩 1 条后台大包 >500 kB 警告。客户端 `assets` 哈希稳定；EmDash 向服务端注入不同 `build-time` 仍会导致完整树哈希漂移，Owner 已接受为本阶段已知限制，不宣称完整树逐字节可复现。`fonts:false` 已在最终增量起点进入 QA 基线内，最终增量未改 `astro.config.mjs`。

本地生产预览：

```powershell
npm run preview -- --host 127.0.0.1 --port 4321
```

`PUBLIC_COMMERCIAL_PREVIEW=1` 会启用带明确横幅的示例数据，仅用于本地/CI 回归，绝不能进入 Staging/生产构建。PowerShell 示例：

```powershell
$env:PUBLIC_COMMERCIAL_PREVIEW = '1'
npm run build
Remove-Item Env:PUBLIC_COMMERCIAL_PREVIEW
```

## 发布校验与部署边界

本地发布前只读检查：

```powershell
node scripts/validate-theme-release.mjs --check
npm run validate-deployment
```

`npm run deploy` 定义为 `astro build && cf deploy --prebuilt`，会执行远程部署，**本阶段禁止运行**。当前 `validate-deployment` 为 D0/D1 静态本地预检，真实保留 4 条边界警告：通用主题发布标签未分配、命名环境隔离未配置、远程备份未执行、回滚演练未执行。

- 本地开发、本地生产预览与远程部署是不同生命周期阶段；任何远程创建、迁移、部署、删除、缓存清理、Cron 触发、备份、恢复或 Secret 写入都必须先取得专项批准。
- 部署必须使用与目标环境匹配的独立 Worker、D1、R2、Durable Object 状态、路由与 Secrets；不得把当前基线资源名直接当生产。
- Cloudflare `APAC` 只是位置/性能提示，不等同于中国大陆节点、数据驻留或已满足 ICP/合规要求。中国大陆事项见 [Staging 验收准备](docs/STAGING-READINESS.md) 独立章节。
- 发布/迁移前须配对准备 Worker 制品、D1 可恢复点与离站 SQL dump、R2 对象备份、加密 Secret 备份、行业包/Schema 版本；EmDash JSON 备份不是整站恢复点。Worker 回退不等于 D1 回滚。

## 生命周期与文档索引

- [版本变更摘要 / Changelog](docs/CHANGELOG.md)：Node 24、字体离线构建、发布记录刷新、验证事实、未升级项与已知问题。
- [完整部署生命周期](docs/DEPLOYMENT-LIFECYCLE.md)：初始化、开发、测试、构建、预览、备份、恢复、升级与部署边界。
- [Staging 验收准备](docs/STAGING-READINESS.md)：隔离配置草案、Secrets 流程、APAC/Cron/缓存/媒体/备份/配对回滚检查表与中国大陆上线事项。
- [GitHub → Cloudflare 一键部署](docs/GITHUB-CLOUDFLARE-ONE-CLICK.md)：公开仓库 Deploy to Cloudflare 链接模板、`cf` 构建命令、D1/R2/DO 自动绑定、构建变量与运行时 Secret。
- `infra/README.md`：非 Secret 部署预检与本地约束；`infra/deployment-profile.json`：机器可读基线。

**未执行声明：** 未部署、未上线，未执行任何 wrangler/Cloudflare 远程资源、迁移、Cron、缓存、备份、恢复或 Secret 操作。
