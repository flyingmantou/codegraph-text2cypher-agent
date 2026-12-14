# 易震宇：Harness 与集成模块说明与交接规范 (v3.0)

本模块由 **易震宇** 负责，独占 `packages/harness/` 以及根工程公共契约 `contracts/index.ts`、集成脚本 `scripts/` 与工程文档 `docs/`。

## 一、v3.0 核心重构成果

1. **公共契约升级（`contracts/index.ts` v3.0.0）**
   - 引入 `PlannedEntity`、`ResolvedEntityGroup`、`BranchOutcome`、`selectedEntities` 与 `courseSeedPath`，在完全向后兼容 v2 接口的前提下，解除了单实体字符串与固定双分支硬编码限制。
2. **多实体与灵活有界多分支规划器（`packages/harness/src/planner.ts`）**
   - 自动拆分多实体提及（如 `food_delivery, email` 或双微服务对比），支持 $1 \sim 4$ 个携带 `group` 标签（`REST` / `MQ` / 服务名）的子查询分支。
3. **四态智能实体消歧网关（`packages/harness/src/entity-resolver.ts`）**
   - 精准区分：① 唯一精确节点绑定（`unique`）；② 跨服务同名基础设施组件逻辑组（`logical_group`，如多服务下的 `email`、`food_delivery` 消息队列，免弹窗直接按名称聚合）；③ 真同名代码符号歧义（`ambiguous`，挂起会话返回全限定名候选供用户确认）；④ 预检索未命中软回退（`unmatched_fallback`，在真实模型模式下继续推进 Schema 属性参数化查询，彻底消除“未命中即提前终止”的故障）。
4. **两级自愈纠错与无损证据总结（`packages/harness/src/runner.ts` + `src/model.ts`）**
   - 默认切换至 `deepseek-chat`，自动生成包含有向边三元组与 `方法.serviceContexts` 定律的 Schema 结构摘要；
   - Level-1 修复将校验器与 Neo4j `EXPLAIN` 的详细错误原因回传给生成模型；Level-2 自检在 0 行结果时自动检测是否写反了 Schema 中的有向关系边；
   - 解除 `summarize` 阶段 30 行采样硬截断，对 $\le \text{maxRows}$（100 行）的结果全量紧凑投影，并基于 `branchOutcomes` 准确输出空分支（如 `REST：无结果`）与双服务交集/差集结论。
5. **统一 Web 与 `dsh` 宿主 HTTP 网关（`src/http.ts` + `dsh/runtime.ts`）**
   - 统一暴露单题同步查询、异步任务轮询/候选确认/取消、最多 **30 题**批量查询、知识库增删改验与 Markdown 报告下载接口。

## 二、与其他三位成员的接口边界

- **对严喆瀚（`packages/tools/`）**：仅通过 `ToolService` 调用 7 个受控工具（`get_schema`、`resolve_entities`、`search_examples`、`validate_query`、`execute_query`、`merge_results`、`export_report`），不直接接触 `neo4j-driver`。
- **对徐家乐（`packages/skills/`）**：通过 `loadSkillBundle()` 读取 `SKILL.md` v3.0、阶段契约以及离线/真实双源示例库路径（`seedPath` / `courseSeedPath`），向 `evaluate-course.ts` 输出标准 `QueryResponse`。
- **对王雯迪（`apps/web/`）**：提供同源 `/api/*` REST JSON 接口与 `apps/web/public/` 静态资源服务。

## 三、分步提交检查命令

```sh
# 仅列出本人负责的文件清单
node scripts/check-ownership.ts --owner yi-zhenyu --list

# 暂存本人改动后执行归属门禁检查
git add contracts packages/harness docs scripts README.md package.json ownership.json
node scripts/check-ownership.ts --owner yi-zhenyu --staged
```
