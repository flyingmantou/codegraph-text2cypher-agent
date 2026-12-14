# Harness 模块

负责人：易震宇。负责课题查询会话、阶段控制和四模块集成。

## 中期进展

- 完成宿主源码和接口调研，梳理会话、模型调度、Skill 与工具加载，以及原生 Web 的接入位置。
- 准备 `dsh/` 中的插件入口与启动配置，在模拟宿主中验证注册、候选确认、超时与取消。
- `src/runner.ts` 和 `src/http.ts` 提供独立工作台原型，`src/model.ts` 提供模型的规划与 Cypher 生成适配。

## 课题查询流程

课题 dsh 加载 Skill 和图谱工具，通过宿主模型服务完成查询规划和 Cypher 生成。Harness 读取 Schema、安排实体消歧和示例检索，校验通过后凭票据执行，最后把实际结果交给模型解读。Web 通过查询接口查看进度、确认候选并展示同一任务的结果。

启动方式、接口和 dsh 实测命令见 [宿主接入说明](dsh/README.md)。原有模块测试可运行 `node --test packages/harness/tests/*.test.ts packages/harness/dsh/tests/*.test.ts`。
