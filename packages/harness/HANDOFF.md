# 易震宇：Harness 与集成模块说明与交接规范 (v3.0 Final)

本模块由 **易震宇 (`yi-zhenyu`)** 负责，独占 `packages/harness/` 以及根工程公共契约 `contracts/index.ts`、集成与诊断脚本 `scripts/` 与工程文档 `docs/`。

## 一、真实课程 Neo4j + `deepseek-flash` 30 题实测里程碑

本工程已完成与课程真实 Train Ticket Neo4j 图谱及 `deepseek-flash` 模型的端到端联调验收（可通过 `npm run analyze:course` 复核 `.runtime/course-30-evaluation*.json`）：

- **中期基线（v0.2.0）**：`5 / 30` 通过（1 题 `S1` 因 30 行硬截断得 `partial`，24 题因预检索 0 命中提前终止得 `failed`，示例命中 `0 / 30`）。
- **重构后实测（v3.0 + `deepseek-flash`）**：**`30 / 30` 全部通过（课程等级 A 档，`0 partial`，`0 failed`，示例检索命中 `30 / 30`）**，其中 Simple `10 / 10`、Medium `12 / 12`、Hard `8 / 8`；30 题总耗时约 `156.5s`（均耗 `5.22s/题`），累计 Prompt Tokens `577,758`、Completion Tokens `19,891`。切换 `deepseek-chat` 复测亦稳定达到 A 档（`29 / 30`，并已针对唯一分类偏移题 `M5` 固化正向多跳 `downstream` 规划规则）。

## 二、v3.0 核心重构与冲刺收口成果

1. **公共契约升级（`contracts/index.ts` v3.0.0）**
   - 引入 `PlannedEntity`、`ResolvedEntityGroup`、`BranchOutcome`、`selectedEntities` 与 `courseSeedPath`，支持国产大模型 `deepseek`（默认 `deepseek-flash`）/ `glm` / `kimi`，完全向后兼容 v2 接口。
2. **多实体与语义精准分支规划（`packages/harness/src/planner.ts` + `src/model.ts`）**
   - 自动拆分多实体提及，支持 $1 \sim 4$ 个带 `group` 标签（`REST` / `MQ` / 服务名）的子查询分支；
   - 明确约束**多同类实体联合去重计数**（如 `M11` 双队列联合统计不同消费方法数）保持单分支 `IN $queues` 一次聚合，不误拆双分支；约束**正向多跳方法调用遍历**（如 `M5`）统一归入 `downstream` 以稳定命中对应课程种子。
3. **四态智能实体消歧网关与作用域防误杀（`packages/harness/src/entity-resolver.ts`）**
   - 精准区分 `unique`、`logical_group`（跨服务同名消息队列免弹窗聚合）、`ambiguous`（同名代码符号挂起澄清）与 `unmatched_fallback`（预检索未命中软回退至 Schema 属性查询）；
   - 仅在单实体且目标非 `微服务` 节点（或 `fixture` 模式）时锁定 `lockedEntityId`，消除多实体对比与 `serviceContexts` 查询的作用域误杀。
4. **预算保障、双向箭头自愈纠错与确定性集合预计算（`src/config.ts` + `src/runner.ts` + `src/model.ts`）**
   - Neo4j 模式默认 `MAX_MODEL_CALLS = 10`；仅对 `glm` 发送 `thinking` 字段；
   - Level-1 修复回传校验器与 Neo4j `EXPLAIN` 错误明细；Level-2 零行自检同时覆盖正向 `-[:关系]->` 与反向 `<-[:关系]-` 箭头写反；
   - 解除 `summarize` 30 行硬截断；对双分支同类别对比题（如 `H2`/`H8`）在代码层确定性预计算 `setComparison`（`intersection` / `onlyInFirst` / `onlyInSecond`）注入汇总上下文，彻底消除模型集合心算波动。
5. **统一网关、防评测污染机制与 30 题归因分析脚本（`src/http.ts` + `dsh/runtime.ts` + `scripts/analyze-course-eval.ts`）**
   - 统一 Web 与 `dsh` 宿主的同步、异步会话、30 题批量与报告接口；**不在查询或评测运行期将模型生成查询自动回写知识库**，杜绝评测污染；
   - 新增 `npm run analyze:course` 一键输出 S/M/H 分层通过率、P50/P95 延迟、Token 消耗及逐题 Cypher 诊断摘要。

## 三、与其他三位成员的接口边界与可独立认领进阶任务清单

其他三位成员模块仅做了保障 30/30 端到端跑通的最小必要修复，以下进阶工作留给各负责人独立认领完善：

- **严喆瀚（`packages/tools/` · 领域工具与图谱访问）**
  1. 扩展 `validation.ts` 对列表推导 `[x IN list WHERE ...]`、`CASE WHEN` 复合投影及 `EXISTS { MATCH ... }` 只读子查询的精细词法支持；
  2. 为 `resolve_entities` 增加节点出度/入度中心性排序权重与会话内高频实体缓存；
  3. 在 `export_report` 导出的 Markdown 报告中补充各分支耗时占比与子图拓扑统计摘要。
- **徐家乐（`packages/skills/` · Skill 规范、知识库与评测）**
  1. 在严守与 30 道评测题零重合的前提下，按 7 类查询继续丰富边界场景（如多跳同类过滤、多交换机扇出）的已验证种子样本；
  2. 优化 `semantic-concepts.json` 中英混合代码术语的同义词覆盖度，提升混合检索区分度；
  3. 扩展 `evaluate-course.ts` 支持多模型（`deepseek-flash` / `deepseek-chat` / `glm` / `kimi`）横向对比评测模式。
- **王雯迪（`apps/web/` · 前端查询工作台）**
  1. 在查询框上方增加多实体澄清“已选候选标签芯片栏”，支持单独移除或重选某一歧义实体；
  2. 为 30 题批量查询面板增加实时执行进度条、状态过滤标签以及一键下载批量汇总表格；
  3. 补充 `Kimi` 模型徽章展示与大规模子图（$>40$ 节点）的折叠/聚焦交互。

## 四、分步提交与联调检查命令

```sh
# 1. 检查本人归属范围与全量单测
node scripts/check-ownership.ts --owner yi-zhenyu --list
npm test

# 2. 真库验证 35 条种子、跑 30 题评测并生成归因诊断报告
npm run verify:examples
npm run evaluate:course
npm run analyze:course
```
