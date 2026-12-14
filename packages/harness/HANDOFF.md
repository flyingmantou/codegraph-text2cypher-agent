# 易震宇：Harness 与集成交接

你负责 packages/harness/，以及根工程配置、contracts/、docs/、scripts/。精确清单由本包外层 HANDOFF-yi-zhenyu.json 和根 ownership.json 给出。先读根AGENTS和docs/module-plan.md。

## 中期交付

- 宿主源码调研与课题查询流程设计，梳理会话、模型、Skill、工具和原生 Web 的接入点。
- 插件入口、启动配置样例以及模拟宿主测试，覆盖 Skill 和工具注册、候选确认、超时与取消。
- 独立工作台原型、模型规划与 Cypher 生成适配、公共契约及集成脚本。

独立工作台使用人工图谱和规则模式演示。真实宿主加载、模型 API 和课程 Neo4j 的共同验收列入下一阶段。

## 接收与提交

1. 在完整四包合并目录运行 npm test、npm run check:integration、npm run verify:examples、npm run check:ownership。
2. 在已有GitHub仓库新建自己的功能分支，仅复制本人文件；先比较仓库README及他人修改，勿覆盖用户已有工作。
3. 公共contracts与根工程基础先合入集成分支；B/C/D模块随后接入；本模块runtime依赖B/C，完整运行须等模块齐全。
4. `node scripts/check-ownership.ts --owner yi-zhenyu --list` 获取文件，按明确路径暂存；`--staged`检查。包外HANDOFF JSON不提交。
5. 按本人身份和实际时间提交，不伪造开发或评审；让同学实际审查后合并。当前包没有执行Git写操作。

## 课题 dsh 联调

使用 [宿主接入说明](dsh/README.md) 启动课题查询服务。易震宇负责查询会话、Skill 与工具编排、模型接入和 Web 接口。严喆瀚接入课程 Neo4j 并核对返回路径，王雯迪根据接口接入课题页面。

联调题使用「`getAllFood` 方法调用了哪些下游服务？」和「列出所有微服务」，分别检查多跳路径与无指定实体查询。记录模型、Schema、Cypher 和执行证据。然后核对候选确认与取消，补齐批量、示例维护和页面集成。
