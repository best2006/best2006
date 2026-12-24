# GitHub → Cloudflare 一键部署

这个项目已经有 `cloudflare.config.ts`、`cf` 依赖，并且没有 Wrangler 配置文件，所以 Cloudflare 会把它识别为 **`cf` 仓库**。一键部署按钮不会读取 `cloudflare.config.ts` 里的绑定来要求用户手填 D1/R2 名称；首次执行 `npx cf deploy --prebuilt` 时会按配置自动创建并向 Worker 绑定缺失的资源。

参考官方说明：[Deploy to Cloudflare buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)。

## 1. 先满足 GitHub 条件

- 将当前项目根目录提交并推送到一个 **公开的** GitHub 仓库，确保 `package.json`、`cloudflare.config.ts`、`src/`、`seed/` 位于仓库根目录。
- 当前本地目录没有 `.git` remote，因此不能在这里替你生成真实的仓库链接。
- 假设仓库为 `https://github.com/OWNER/REPO`，一键部署链接是：

```text
https://deploy.workers.cloudflare.com/?url=https://github.com/OWNER/REPO
```

README 可以放以下按钮：

```md
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OWNER/REPO)
```

把 `OWNER/REPO` 替换成实际 GitHub 用户名和仓库名即可。仓库必须是公开的，Cloudflare 会在用户的 GitHub 账号中创建一份仓库副本。

## 2. Cloudflare 识别出的构建命令

由于仓库使用 `cf`，部署设置应为：

| 设置 | 命令 |
|---|---|
| Build command | `npx cf build` |
| Deploy command | `npx cf deploy --prebuilt` |
| Preview command | `npx cf previews deploy` |

不要改成单独的 `astro build` 或 `npx wrangler deploy`。

## 3. D1 / R2 / Durable Object 绑定

配置来自 `cloudflare.config.ts`：

| Worker 绑定 | 类型 | 默认资源名 |
|---|---|---|
| `DB` | D1 | `my-emdash-site` |
| `MEDIA` | R2 | `my-emdash-media` |
| `EMDASH_ROOMS` | Durable Object | Worker `my-emdash-site`，导出 `EmDashRoom` |

同时还声明了 `EmDashRoom` 导出、SQLite 存储和每分钟 Cron。

`astro.config.mjs` 对应读取：

```text
database: d1({ binding: "DB", session: "disabled", coalesce: false })
storage: r2({ binding: "MEDIA" })
```

对于这个 `cf` 仓库：

- 不需要提前在 Cloudflare 控制台手工创建同名 D1、R2 或 Durable Object。
- 不要往 `cloudflare.config.ts` 填入某个账户专属的数据库 ID / bucket ID；否则别的账户通过按钮部署时可能引用不存在的资源。
- 首次 `cf deploy --prebuilt` 会按配置自动创建缺失资源并绑定到 Worker。若账户里已经存在同名资源，先确认是否要复用；避免把测试数据库和正式数据库混用。
- 建议使用 Workers Paid 计划；EmDash 的 Sites 导入导出和媒体处理在文档中提示需要付费计划，免费计划的 CPU 限制可能不足。

## 4. 构建变量和运行时 Secret

### 构建变量

基础站点部署不需要构建时 Secret。

- 建议设置：`NODE_VERSION=24.22.0`，与 `.node-version` 保持一致。
- 不要设置 `PUBLIC_COMMERCIAL_PREVIEW=1` 或 `PUBLIC_SIGNED_DRAFT_PREVIEW=1`。这两个只用于本地预览和签名预览，不应进入正式构建。
- `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 只用于本地 CLI 或 API 操作，不要暴露为 `PUBLIC_*`，普通 Workers Builds 也不需要手工复制 API Token。

### 可选运行时 Secret

- `EMDASH_ENCRYPTION_KEY` 用于邮件设置或插件敏感配置加密。若需要，请在 Worker 的 **Settings → Variables and Secrets** 中添加为 Secret，不要写进仓库。
- 基础站点如果没有邮件或需要加密的插件配置，可以先不设置。

## 5. 部署后

1. 首次打开站点，等待 EmDash 完成数据库迁移。
2. 打开 `https://<worker>.<subdomain>.workers.dev/_emdash/admin` 创建管理员并检查内容。
3. 在 Cloudflare Dashboard → Worker → Settings → Bindings 确认 `DB`、`MEDIA`、`EMDASH_ROOMS` 均已绑定。
4. 如需要示例内容，可在本地用 EmDash CLI 对远程数据库导入手工 seed：

```powershell
npx emdash seed seed/site-admin.seed.json --database=<production-d1.sqlite> --on-conflict=update
npx emdash seed seed/cms-sample-content.seed.json --database=<production-d1.sqlite> --on-conflict=update
```

导入手工 seed 前请先完成数据库备份，并确认远程写入已获授权；不要把本地 D1 路径当作生产数据库直接连接。

## 6. 当前限制

- Deploy to Cloudflare 按钮要求 GitHub / GitLab 公开仓库，当前本地项目没有 remote，无法生成带真实仓库地址的最终链接。
- 远程部署、D1/R2 创建、迁移、Cron 和 Secrets 写入都应在正式环境获得明确授权后再执行；本地检查不等同于完成远程部署。
