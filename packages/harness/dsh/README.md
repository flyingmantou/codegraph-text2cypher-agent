# 课题专用 dsh

`runtime.ts` 由 dsh 的 Cordis 配置加载。它通过公开入口装载课题 Skill 和图谱工具，通过 dsh 的 `deepseek-official` 模型服务规划、生成 Cypher、解读结果，并通过 dsh 的 HTTP 服务提供查询接口。Web 模块可以通过这些接口开始查询、读取进度、确认候选和显示结果。

## 启动

在课题项目根目录执行。上游使用 DeepSeek Harness `0.2.3-alpha.2`，验证提交为 `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。准备该版本的源码，在 dsh 目录执行 `pnpm install --frozen-lockfile` 和 `pnpm run build:artifacts`。已有构建好的目录可直接使用。

```sh
export CODEGRAPH_DSH_ROOT="/path/to/deepseek-harness"
export CODEGRAPH_ENV_FILE="/path/to/local-codegraph.env"
bash packages/harness/dsh/start.sh
```

服务默认监听 `127.0.0.1:3441`。终端打印 dsh 入口地址，打开可建立本机 dsh 登录会话。`CODEGRAPH_PORT` 可指定另一端口。`CODEGRAPH_NODE` 可指定 Node 路径。默认读取课题根目录的 `.env`，文件中设置 `MODEL_MODE=deepseek`、`DEEPSEEK_API_KEY` 和 `GRAPH_MODE`。使用课程图谱时，在课题目录安装 `neo4j-driver@6`，设置 `GRAPH_MODE=neo4j`、`NEO4J_URI`、`NEO4J_USER` 和 `NEO4J_PASSWORD`，必要时也设置 `NEO4J_DATABASE` 和 `GRAPH_VERSION`。只验证会话和工具流程时可选 `GRAPH_MODE=fixture MODEL_MODE=demo`。

## Web 接入

接口使用 dsh 的登录会话。Web 通过同源请求访问；单独运行的 Web 开发服务可使用同源代理。页面显示和交互由 Web 模块实现。

| 方法 | 路径 | 约定 |
| --- | --- | --- |
| GET | `/api/codegraph/health` | 返回宿主、模型、Skill 和图谱 Schema。 |
| POST | `/api/codegraph/query` | JSON 提交 `question` 和可选的 `complexity`，返回 HTTP 202 和任务 ID。 |
| GET | `/api/codegraph/query/:id` | 读取任务的 `phase`、`trace`、`candidates` 和 `result`。 |
| POST | `/api/codegraph/query/:id/confirm` | 提交 `{"entityId":"候选ID"}`，继续同一任务。 |
| POST | `/api/codegraph/query/:id/cancel` | 取消执行或等候中的任务。可重复调用。 |

任务从 `running` 进入 `waiting`、`done` 或 `cancelled`。候选确认沿用任务 ID 和已完成的查询阶段。任务时间上限包括等待确认的时间。完成后的 `result` 提供状态、答案、Cypher、路径、用量、证据编号和 Markdown 报告。任务记录保存在宿主进程内。

## 验证

```sh
node packages/harness/dsh/tests/host-smoke.mjs
CODEGRAPH_LIVE=1 node packages/harness/dsh/tests/host-smoke.mjs
CODEGRAPH_LIVE=1 CODEGRAPH_TEST_GRAPH=neo4j node packages/harness/dsh/tests/host-smoke.mjs
```

第一条检查真实 dsh 进程里的工具执行、同名候选确认与取消。第二条使用真实 DeepSeek 和人工图谱，检查下游路径及无实体的查询。第三条读取本地课程 Neo4j 配置。

`index.ts` 和 `plugin.ts` 保留通用工具注册适配和契约测试。课题运行入口使用 `runtime.patch.yml` 和 `runtime.ts`。
