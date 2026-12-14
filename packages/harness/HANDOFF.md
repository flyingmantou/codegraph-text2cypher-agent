# 易震宇：Harness 与集成模块说明与交接规范 (v3.0)

本模块由 **易震宇 (`yi-zhenyu`)** 负责，独占 `packages/harness/` 以及根工程公共契约 `contracts/index.ts`、集成脚本 `scripts/` 与工程文档 `docs/`。

## 一、v3.0 核心重构与加固成果

1. **公共契约升级（`contracts/index.ts` v3.0.0）**
   - 引入 `PlannedEntity`、`ResolvedEntityGroup`、`BranchOutcome`、`selectedEntities` 与 `courseSeedPath`，支持国产大模型 `deepseek` / `glm` / `kimi`，在完全向后兼容 v2 接口的前提下解除单实体字符串与固定双分支硬编码限制。
2. **多实体与灵活有界多分支规划器（`packages/harness/src/planner.ts`）**
   - 自动拆分多实体提及（如 `food_delivery, email` 或双微服务对比），支持 $1 \sim 4$ 个携带 `group` 标签（`REST` / `MQ` / 服务名）的子查询分支。
3. **四态智能实体消歧网关与作用域防误杀（`packages/harness/src/entity-resolver.ts`）**
   - 精准区分：① 唯一精确节点绑定（`unique`）；② 跨服务同名基础设施组件逻辑组（`logical_group`，如多服务下的 `email`、`food_delivery` 消息队列，免弹窗直接按名称聚合）；③ 真同名代码符号歧义（`ambiguous`，挂起会话返回全限定名候选供用户确认）；④ 预检索未命中软回退（`unmatched_fallback`，在真实模型模式下继续推进 Schema 属性参数化查询）。
   - 作用域锁定约束：无论是用户携带 `chosenId` / `selectedEntities` 重发还是异步会话交互选人，仅在**单实体查询且目标非 `微服务` 节点（或处于 `fixture` 模式）**时锁定全局 `lockedEntityId`，避免双微服务对比题（`H2`/`H8`）或基于 `方法.serviceContexts` 的微服务级查询被 `ENTITY_SCOPE_MISMATCH` 误拦截。
4. **预算保障、双向箭头自愈纠错与无损证据总结（`packages/harness/src/config.ts` + `src/runner.ts` + `src/model.ts`）**
   - Neo4j 真实图谱模式下默认 `MAX_MODEL_CALLS = 10`（`fixture` 模式保持 `6`），确保双分支复杂题在经历最多 `maxRepairs = 2` 次修复后仍有充足模型调用预算完成 `summarize` 回答生成；
   - 对非 `glm` 模型（`deepseek` / `kimi` 及 OpenAI 兼容网关）不发送非标准 `thinking` 字段，消除第三方兼容端点 HTTP 400 风险；
   - Level-1 修复回传校验器与 Neo4j `EXPLAIN` 错误明细；Level-2 零行自检同时覆盖正向 `-[:关系]->` 与反向 `<-[:关系]-` 箭头写反场景；
   - 解除 `summarize` 阶段 30 行硬截断，对 $\le \max(\text{maxRows}, 120)$ 的结果无损紧凑投影，并依据 `branchOutcomes` 准确报告空分支与双服务交集/差集。
5. **统一 Web 与 `dsh` 宿主 HTTP 网关及防评测污染机制（`src/http.ts` + `dsh/runtime.ts`）**
   - 统一暴露单题同步查询、异步任务轮询/候选确认/取消、最多 **30 题**批量查询（外层请求超时按批量规模自动放宽，单题保持独立 `timeoutMs`）、知识库增删改验与 Markdown 报告下载接口；`dsh/runtime.ts` 与 `http.ts` 对齐 `selectedEntities` 和 `ExampleInput` 参数校验。
   - **防评测污染策略**：系统**不在查询或评测运行期将 LLM 生成的查询自动回写进知识库**，仅提供受控/手动示例维护与在线校验接口（`POST /api/examples`、`POST /api/examples/verify`），确保 30 题基准评测客观可复现。

## 二、与其他三位成员的接口边界与后续待完善 TODO 清单

为保留清晰的四人工程协作分工，其他三位成员的模块当前仅完成了联调必需的最小适配，以下进阶优化留交对应负责人继续演进：

- **对严喆瀚（`packages/tools/` · 领域工具与图谱访问）**
  - 接口边界：Harness 仅通过 `ToolService` 调用 7 个受控工具，不直接依赖 `neo4j-driver`。
  - **待严喆瀚进一步完善 TODO**：
    1. 支持更丰富的合法只读 Cypher 语法（如 `CASE WHEN` 复杂表达式、列表推导 `[x IN list WHERE ...]`、`EXISTS { MATCH ... }` 子查询）的细粒度 AST/词法校验；
    2. 为 `resolve_entities` 增加基于节点度或包路径前缀的启发式权重排序及高频实体 LRU 缓存；
    3. 丰富 `export_report` 的子图统计指标与执行耗时分布摘要。
- **对徐家乐（`packages/skills/` · Skill 规范、知识库与评测）**
  - 接口边界：Harness 通过 `loadSkillBundle()` 读取 `SKILL.md`、阶段契约与双源种子库路径（`seedPath` / `courseSeedPath`）。
  - **待徐家乐进一步完善 TODO**：
    1. 在保证与 30 道测试题零重合的前提下，按错误分析继续扩充多跳回溯、空结果边界与跨服务交差集的代表性种子示例；
    2. 细化 `semantic-concepts.json` 中的代码图谱同义词权重，并在真实 Neo4j 上执行 `npm run verify:examples` 固化已验证样本状态；
    3. 在 `evaluate-course.ts` 中补充按题型（`entity/filter/api/downstream/impact/mq/combined`）与难度分层的详细准确率、延迟及 Token 成本诊断报表。
- **对王雯迪（`apps/web/` · 前端查询工作台）**
  - 接口边界：前端仅通过同源 `/api/*` JSON 接口交互。
  - **待王雯迪进一步完善 TODO**：
    1. 在前端展示多实体连续澄清时的“已锁定实体标签栏”，支持用户单独撤销某一个已选候选；
    2. 为批量 30 题运行面板增加逐题进度条、按状态（成功/空/需澄清/失败）筛选以及一键导出批量评测汇总 CSV/JSON；
    3. 优化大规模子图（节点数 $> 40$）时的 SVG 力导向或分层布局可读性，并在界面补充 `Kimi` 模型来源徽章显示。

## 三、分步提交检查命令

```sh
# 仅列出本人负责的文件清单
node scripts/check-ownership.ts --owner yi-zhenyu --list

# 暂存本人改动后执行归属门禁检查
git add contracts packages/harness docs scripts README.md package.json ownership.json
node scripts/check-ownership.ts --owner yi-zhenyu --staged
```
