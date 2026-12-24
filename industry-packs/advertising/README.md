# Advertising V1.0 行业包（`industry-packs/advertising`）

> 状态：BE-01 后端实施制品（真实接口输入 + 可执行测试）。本包不是运行时 CMS，不直接写数据库，也不包含已发布企业事实。

## 唯一真源与文件结构

| 路径 | 用途 |
|---|---|
| `pack.json` | Advertising V1.0 唯一 Manifest 真源（id/version/schemaVersion/status/compatibility/各段索引/relations 公开性声明/locales） |
| `seed.fragment.json` | EmDash Seed schema 片段：6 Collections、8 Relations、6 Taxonomies；无 `content`/`menus`/`settings`，不覆盖现有 Pages/Posts |
| `content-types/*.json` | 六类 Collections 输入（含 governance / publishPolicy 声明）以及与 `seed.fragment.json` 一致的 `collection` 定义 |
| `taxonomies/*.json` | 六类 Taxonomy 输入（`seed` 段与 `seed.fragment.json` 一致；另含治理说明） |
| `attributes/attributes.json` | 属性词典：稳定 ID、数据类型、单位、枚举、筛选/比较/公开状态、标量存储映射 |
| `modules/*.json` | P01–P10 模块定义（DEMO 基准正式键、core/conditional/optional、四态、依赖、关闭行为、责任边界） |
| `content-centers/*.json` | 五个公开内容中心（不含 projects）的显式路由、模板、可筛选字段与索引策略 |
| `mappings/routes.json`、`mappings/components.json` | 显式路由表、保留/禁用路由、实体到通用模板与逻辑组件的映射 |
| `dictionaries/*.json` | 枚举、单位、五语言输入、P01 显示别名、标签同义词 |
| `templates/enterprise-drafts.json` | 只生成 `draft` 的企业草稿骨架；DEMO/AI/模板不是已发布事实 |
| `governance/*.json` | Project 服务端权限/审计、Case 来源策略、发布策略、AI/DEMO 策略、唯一性约束、分类治理 |
| `migrations/*.json` | 旧模块键迁移别名（只读）与迁移计划声明（未执行） |
| `tests/*.test.mjs` | Node 内置测试（无新增依赖） |

## 关键约定

- **正式模块键**（DEMO 基准）：`storefront`(P01, core)、`letters`(P02, core)、`lightbox`(P03, core)、`wayfinding`(P04, core)、`facility`(P05, conditional)、`printing`(P06, core)、`landscape`(P07, optional)、`metal`(P08, conditional)、`display`(P09, optional)、`site-pack`(P10, core)。
- **旧键仅作迁移别名**：`outdoor-facility→facility`、`metal-facade→metal`、`digital-display→display`；不得作为正式模块 ID、路由或映射键。
- **Project 永不公开**：`projects.routable=false`，无 `urlPattern`/公开搜索/Sitemap/内容中心/组件映射；`hidden` 不是权限，服务端权限、私有证据存储与审计见 `governance/projects-access.json`。
- **Case 与 Project 分离**：`project_cases` 关系 parent=`projects`、child=`cases`、`maxChildrenPerParent:null`、`maxParentsPerChild:1`；发布前必须经 `content:beforePublish`/`beforeSchedule` 校验“有效 Project 关联 XOR 批准的独立来源策略 + 证据”。
- **产品图片**：`main_images`、`detail_images` 为独立 Repeater + image，`maxItems` 分别 4/10；保存时不设 required/minItems（草稿允许不完整），发布时由 `beforePublish` 校验主图 1–4 张、详情图最多 10 张及内容规则。
- **Taxonomy**：`product_category` 层级、`case_category` 单层、`solution_category` 单层、`knowledge_category` 层级（首期七类）、可选 `service_category`、共享扁平 `tag`。EmDash 1.8.0 中 taxonomy 定义始终应用，`terms` 仅在 `includeContent` 时应用（`apply.ts`）；因此词条同时保存在 `taxonomies/*.json`（规范词典）与 `seed.fragment.json`（显式受控初始化输入）。
- **多语言**：`zh-cn`（默认、无前缀）、`en`、`es`、`ru`、`ar`（RTL）。动态内容翻译归 EmDash；缺译保持待验证/未翻译，不写成已翻译。Astro i18n 配置未由 BE-01 修改，交接给前端任务。
- **兼容性**：`compatibility.emdash` 仅 `"1.8.0"`。

## 验证

在工程根目录运行：

```bash
node --test industry-packs/advertising/tests/*.test.mjs
```

测试只用 Node 内置 `node:test` / `node:assert`，不安装依赖、不写 CMS 数据、不执行 Seed/Migration/远程操作。
