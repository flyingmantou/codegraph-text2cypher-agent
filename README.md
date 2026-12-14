# 面向代码图谱的 Text2Cypher 查询智能体 (v1.0.0 · Contract v3.0.0)

国科大《高级软件工程》课程项目。围绕 Train Ticket 微服务系统的 Neo4j 代码图谱，由四个严格解耦的模块按公共契约 `contracts/index.ts` (v3.0.0) 协同实现自然语言到只读 Cypher 的理解、消歧、受控票据执行、多分支归并与可视化分析。

在课程真实 Train Ticket Neo4j 图谱 + `deepseek-flash` 实测中，30 道课程基准评测题（10 Simple / 12 Medium / 8 Hard）达到 **30 / 30 全部通过（A 档，0 partial，0 failed，30/30 示例检索命中）**。

## 1. 四人模块分工与目录边界

| 负责人 | 负责模块 | 独占目录范围 | 核心工程职责 |
| :--- | :--- | :--- | :--- |
| **易震宇** | **Harness 与集成** | `packages/harness/`、`contracts/`、`docs/`、`scripts/`、根配置 | 公共契约 v3.0、九阶段有界自适应状态机、四态实体消歧网关、双向箭头 EXPLAIN 自愈修复、确定性集合对比与无损证据解读、统一 Web / `dsh` 宿主网关与 30 题归因脚本 |
| **徐家乐** | **Skill 与查询示例** | `packages/skills/` | 真实课程图谱 `SKILL.md` v3.0、双源七类 35 组示例库（含 35/35 真库可验证中文 Schema 示例 `examples.course.seed.json`）、领域同义词概念表、30 题自动评分器 |
| **严喆瀚** | **领域工具与图谱访问** | `packages/tools/` | Neo4j 只读驱动与去外键污染的分层中文实体检索、受控只读 Cypher 校验器（支持 `UNWIND`/`WITH`/`any`/`*..N`）、一次性执行票据、分组结果与子图归并、MCP 服务 |
| **王雯迪** | **Web 查询界面** | `apps/web/` | 三档难度查询入口、最多 30 题批量测试上传、多实体连续消歧状态累积、同名候选全限定名卡片、分支分组状态、SVG 关系子图、示例库 CRUD 与 Markdown 报告导出 |

## 2. 快速运行与测试验证

使用 Node.js `>= 24.22.3`（若本机使用上级目录内置运行时，可将 `../deepseek-harness/.course-node/bin` 加入 `PATH`）：

```sh
# 1. 全量单元测试（覆盖 Harness v3、Tools 真实课程 Cypher、Skills 双源知识库、Web 30题客户端）
npm test

# 2. 模块归属与跨模块集成检查
npm run check:ownership
npm run check:integration

# 3. 四模块独立分包与 SHA-256 字节级重组校验（输出目录须位于仓库外）
python3 scripts/release.py --output-dir /tmp/release-check

# 4. 启动本地 Web 查询工作台（默认离线 fixture/demo，配置 .env 后直连真实课程 Neo4j + DeepSeek/GLM/Kimi）
npm start
```

## 3. 连接真实课程 Neo4j 与国产大模型（默认 `deepseek-flash`）

在项目根目录创建 `.env`（已被 `.gitignore` 严格排除，切勿提交密钥）：

```ini
GRAPH_MODE=neo4j
NEO4J_URI=bolt://62.234.93.223:30005
NEO4J_USER=neo4j
NEO4J_PASSWORD=admin123
NEO4J_DATABASE=neo4j
GRAPH_VERSION=course-train-ticket-v1

# MODEL_MODE 支持 deepseek（默认 deepseek-flash）、glm 或 kimi
MODEL_MODE=deepseek
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_API_KEY=在此填入你的密钥
```

在真实课程 Neo4j 上完成全部 35 组课程知识库在线验证、30 题自动评测及分层归因分析：

```sh
npm install neo4j-driver@6
npm run verify:examples
npm start
# 另开终端一键跑完 30 题基准评测并输出 S/M/H 分层归因报告：
npm run evaluate:course
npm run analyze:course
```

## 4. 挂载到 DeepSeek Harness (`dsh`) 原生宿主

`packages/harness/dsh/start.sh` 会自动探测平级 `../deepseek-harness` 构建产物与内置 Node 运行时：

```sh
bash packages/harness/dsh/start.sh
# 运行真实 dsh 宿主进程冒烟测试：
node packages/harness/dsh/tests/host-smoke.mjs
```
