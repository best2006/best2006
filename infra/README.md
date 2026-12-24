# VER-01 非 Secret 部署预检基线

本目录保存版本矩阵、Cloudflare 官方绑定映射、环境/Secret 清单、备份与回滚要求。它不包含真实凭据，也不代表 D2/D3 已执行或生产已获准发布。

## 本地预检

```sh
node scripts/validate-packs.mjs
node scripts/compose-seed.mjs
node scripts/generate-content-routes.mjs
node scripts/validate-deployment.mjs
node --test tests/deployment/*.test.mjs
./node_modules/.bin/tsc --noEmit --incremental false
```

- `infra/version-matrix.json`：Node/npm 约束、直接依赖锁版本、EmDash/Adapter 精确配对和 Advertising 包版本/`manifestHash`。项目包 `0.0.3` 不冒充通用主题发布版本；通用主题发布标签尚未指定，因此 `compatibility.theme` 仅保留范围声明，不宣称已验收。
- `infra/deployment-profile.json`：记录 `cloudflare.config.ts` 的官方 `cf/config` Worker/D1/R2/DO/Cron 结构与资源名，以及 Local/Preview/Staging/Production 隔离要求。
- `infra/env.example`：只列变量名且值为空。真实 `.env`、`.dev.vars` 由 `.gitignore` 排除，验证脚本不读取或输出其值。

## 区域与发布边界

- `APAC` 仅是 Cloudflare 的位置/性能提示，不等于中国大陆本地化、数据驻留、China Network 可达性或备案合规。
- 当前配置只有一组基线资源名，未提供命名环境隔离；不得直接将其当成生产配置发布。
- EmDash JSON 备份不是整站恢复点。发布或迁移前须配对保存应用制品、D1 可恢复点/离站 SQL dump、R2 对象备份、必要 Secret 的独立加密备份，以及行业包/Schema 版本。
- 回退 Worker 不等于回滚 D1。数据/Schema 不兼容时先停止写入，再按匹配版本成对恢复应用、D1、R2 与 Secret；不得把内部 `down()` 当运营回滚。
- 本任务不执行 `npm ci`、`npm run typecheck`、完整 `astro build`、Seed/Migration、远程查询、Cloudflare D1/R2/DO/Cron 操作或生产发布。
