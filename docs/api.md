# HTTP 与跨模块 API 约定 (Contract v3.0.0)

本接口同时由独立工作台（`packages/harness/src/http.ts`，根前缀 `/api`）与 `dsh` 宿主插件（`packages/harness/dsh/runtime.ts`，前缀 `/api/codegraph`）统一实现。所有接口仅监听本机回环地址，使用同源 JSON 传输，不在任何响应或错误中暴露模型密钥与数据库凭据。

## 1. 运行状态与图谱结构

- `GET /api/health`：返回 `{ status, ready, contractVersion: "3.0.0", runtime, graphMode, graphVersion, modelMode, modelName, skillVersion: "3.0.0", toolNames, retrievalMode, maxBatchQuestions: 30, limits, warnings }`。
- `GET /api/schema`：返回当前 `GraphSchema`（`nodeLabels`、`relationshipTypes`、`nodeProperties`、`relationshipPatterns`）。

## 2. 单题查询、候选消歧与异步任务会话

- `POST /api/query`（同步单题入口）：
  - 请求体：`{ "question": "...", "complexity"?: "simple"|"medium"|"hard", "entityId"?: "...", "selectedEntities"?: { "<mention>": "<nodeId>" } }`
  - 响应体：`QueryResponse`（当存在同名方法/类歧义时返回 `status: "needs_clarification"`、`ambiguousMention` 与 `candidates: GraphNode[]`；前端展示候选的全限定名与所属服务，用户选择后带 `entityId` / `selectedEntities` 重发即可完成查询）。
- `POST /api/query/async`（或 `POST /api/codegraph/query`，异步会话入口）：
  - 返回 HTTP `202` 与 `{ id, phase: "running"|"waiting"|"done"|"cancelled", trace, candidates, ambiguousMention, result }`。
  - `GET /api/query/:id`：轮询当前阶段进度与候选列表。
  - `POST /api/query/:id/confirm`：提交 `{ "entityId": "..." }` 在同一会话内恢复被挂起的查询。
  - `POST /api/query/:id/cancel`：取消正在运行或等待确认的查询任务。

## 3. 批量评测查询与可复核报告导出

- `POST /api/batch`：请求 `{ "questions": ["..."], "complexity"?: "simple"|"medium"|"hard" }`（支持 **1–30 题**，可直接一次性跑完课程 30 题测试集），返回 `{ "results": QueryResponse[] }`。
- `GET /api/runs/:id`：读取指定运行记录的完整 `QueryResponse`（含 `branchOutcomes`）。
- `GET /api/runs/:id/report`：下载 `text/markdown` 格式的可复核查询证据报告。

## 4. 查询示例知识库管理

- `GET /api/examples?q=...&category=...&mode=hybrid|semantic|lexical`：列出或混合检索示例（当前图谱模式下自动隔离 `fixture` 与 `neo4j` 知识库存储）。
- `POST /api/examples`：新增或编辑示例（保存后验证状态自动重置为 `unverified`）。
- `DELETE /api/examples/:id`：删除指定示例。
- `POST /api/examples/verify`：在当前连接的图谱上逐条校验并实测执行全部示例，仅语法合法且结果非空者标记为 `verified`。
