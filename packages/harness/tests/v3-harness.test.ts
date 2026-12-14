import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.ts';
import { validatePlan } from '../src/planner.ts';
import { resolvePlannedEntities } from '../src/entity-resolver.ts';
import { createHarness, detectReversedRelationshipHint } from '../src/runner.ts';
import { computeBranchSetComparison, compactEntityProperties, createModelClient, createQueryModel } from '../src/model.ts';
import { createApplication } from '../src/http.ts';
import { invoke } from './http-harness.ts';
import { parseDshExampleInput, parseDshQueryRequest, RequestError } from '../dsh/runtime.ts';
import { analyzeCourseEvaluationReport } from '../../../scripts/analyze-course-eval.ts';
import type { AgentConfig, BranchOutcome, GraphNode, GraphSchema, Limits, QueryResponse, SkillBundle, ToolService } from '../../../contracts/index.ts';

const courseSchema: GraphSchema = {
  version: 'neo4j-schema-9a5336a81216',
  source: 'neo4j',
  nodeLabels: ['微服务', '类', '方法', '上游API', '下游API', '消息交换机', '消息队列'],
  relationshipTypes: ['归属于', '调用', '目标服务', '消息流'],
  nodeProperties: {
    微服务: ['nodeId', '服务名称'],
    类: ['nodeId', '全限定名'],
    方法: ['nodeId', '全限定名', '方法名', '所属类名', 'serviceContexts'],
    上游API: ['nodeId', 'API路径', 'HTTP方法'],
    下游API: ['nodeId', 'API路径'],
    消息交换机: ['nodeId', '交换机名称'],
    消息队列: ['nodeId', '队列名称', '所属服务名'],
  },
  relationshipPatterns: [
    { from: '方法', type: '归属于', to: '类' },
    { from: '上游API', type: '归属于', to: '方法' },
    { from: '方法', type: '调用', to: '方法' },
    { from: '方法', type: '调用', to: '下游API' },
    { from: '下游API', type: '目标服务', to: '微服务' },
    { from: '方法', type: '消息流', to: '消息交换机' },
    { from: '消息交换机', type: '消息流', to: '消息队列' },
    { from: '消息队列', type: '消息流', to: '方法' },
  ],
};

const skill: SkillBundle = {
  id: 'codegraph-text2cypher',
  version: '3.0.0',
  instructions: '遵循真实 Schema 生成只读查询。',
  stages: ['schema', 'plan', 'entities', 'examples', 'generate', 'validate', 'execute', 'merge', 'report'],
  planDemo: () => ({ category: 'filter', entityTerm: '', branches: [{ id: 'b1', category: 'filter', purpose: 'demo' }] }),
  seedPath: '',
  semanticLexiconPath: '',
};

test('planner splits comma-joined multi-entities and permits 2-branch MQ service comparison', () => {
  const plan = validatePlan({
    category: 'mq',
    entityTerm: 'ts-food-service, ts-preserve-service',
    branches: [
      { id: 'svc-a', category: 'mq', group: 'ts-food-service', purpose: '查询 ts-food-service MQ 队列', entityMentions: ['ts-food-service'] },
      { id: 'svc-b', category: 'mq', group: 'ts-preserve-service', purpose: '查询 ts-preserve-service MQ 队列', entityMentions: ['ts-preserve-service'] },
    ],
  });
  assert.equal(plan.entities?.length, 2);
  assert.deepEqual(plan.entities?.map(e => e.mention), ['ts-food-service', 'ts-preserve-service']);
  assert.equal(plan.branches.length, 2);
  assert.equal(plan.branches[0].group, 'ts-food-service');
});

test('Harness v3 solves S1 41-row lossless summary, logical queue groups, unmatched soft-fallback and H7 empty REST branch', async () => {
  const limits: Limits = { maxRows: 100, maxDepth: 5, timeoutMs: 5000, maxRepairs: 2, maxModelCalls: 10, maxToolCalls: 40 };
  const queueNodes: GraphNode[] = [
    { id: '4:q:1', label: '消息队列', name: 'food_delivery', properties: { 队列名称: 'food_delivery', 所属服务名: 'ts-food-service' } },
    { id: '4:q:2', label: '消息队列', name: 'food_delivery', properties: { 队列名称: 'food_delivery', 所属服务名: 'ts-delivery-service' } },
  ];
  let evidenceCounter = 0;
  const tools: ToolService = {
    definitions: [],
    fixtureTemplates: {} as ToolService['fixtureTemplates'],
    examples: { list: async () => [], search: async () => [], upsert: async x => ({ ...x, verification: { status: 'unverified' } }), delete: async () => false, verify: async () => ({ total: 0, verified: 0, failed: 0, graphVersion: courseSchema.version, source: 'neo4j', results: [] }) },
    async call(name, args) {
      if (name === 'get_schema') return { ok: true, data: courseSchema } as any;
      if (name === 'resolve_entities') {
        if (args.term === 'food_delivery') return { ok: true, data: queueNodes } as any;
        return { ok: true, data: [] } as any;
      }
      if (name === 'search_examples') return { ok: true, data: [] } as any;
      if (name === 'validate_query') return { ok: true, data: { valid: true, errors: [], warnings: [], ticket: 't-' + (++evidenceCounter) } } as any;
      if (name === 'execute_query') {
        const id = 'ev-' + evidenceCounter;
        if (args.ticket === 't-1') {
          const rows = Array.from({ length: 41 }, (_, i) => ({ serviceName: `ts-service-${String(i + 1).padStart(2, '0')}` }));
          return { ok: true, data: { executionId: id, result: { columns: ['serviceName'], rows, graph: { nodes: [], edges: [] }, truncated: false, durationMs: 10 } } } as any;
        }
        if (args.ticket === 't-2') {
          return { ok: true, data: { executionId: id, result: { columns: ['answer'], rows: [{ answer: 'delivery.mq.RabbitReceive.process' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 8 } } } as any;
        }
        if (args.ticket === 't-3') {
          return { ok: true, data: { executionId: id, result: { columns: ['answer'], rows: [], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 5 } } } as any;
        }
        return { ok: true, data: { executionId: id, result: { columns: ['answer'], rows: [{ answer: 'ts-delivery-service' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 6 } } } as any;
      }
      if (name === 'merge_results') {
        return { ok: true, data: { executionId: 'ev-merged', result: { columns: ['_group', 'answer'], rows: [{ _group: 'MQ', answer: 'ts-delivery-service' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 11 } } } as any;
      }
      if (name === 'export_report') return { ok: true, data: { markdown: '# Course Neo4j Report' } } as any;
      throw new Error('unexpected tool: ' + name);
    },
    async close() {},
  };

  let observedSummarizePayload: any;
  const usage = { promptTokens: 10, completionTokens: 10, complete: true };
  const model = createQueryModel(async (_sys, data: any) => {
    if (data.schemaSource) {
      if (data.question.includes('全部微服务')) {
        return { value: { category: 'filter', entityTerm: '', entities: [], branches: [{ id: 'b1', category: 'filter', purpose: 'all services' }] }, usage };
      }
      if (data.question.includes('food_delivery')) {
        return { value: { category: 'mq', entityTerm: 'food_delivery', entities: [{ mention: 'food_delivery', expectedLabel: '消息队列' }], branches: [{ id: 'b1', category: 'mq', purpose: 'queue consumers' }] }, usage };
      }
      return {
        value: {
          category: 'combined',
          entityTerm: 'ts-notification-service',
          entities: [{ mention: 'ts-notification-service', expectedLabel: '微服务' }],
          branches: [
            { id: 'rest', category: 'downstream', group: 'REST', purpose: 'REST downstream' },
            { id: 'mq', category: 'mq', group: 'MQ', purpose: 'MQ downstream' },
          ],
        },
        usage,
      };
    }
    if (data.branch) {
      return { value: { cypher: 'MATCH (n:微服务) RETURN n.服务名称 AS answer LIMIT $limit', parameters: { limit: 100 } }, usage };
    }
    observedSummarizePayload = data;
    const parsedObs = JSON.parse(data.observation);
    return {
      value: {
        answer: `共 ${parsedObs.rows.length} 条记录`,
        evidenceIds: [data.evidenceIds[0]],
      },
      usage,
    };
  }, true);

  const config: AgentConfig = { graphMode: 'neo4j', modelMode: 'deepseek', modelName: 'deepseek-flash', answerFromEvidence: true };
  const harness = await createHarness({ tools, skill, config, limits, model });

  const s1 = await harness.run({ question: '列出图谱中登记的全部微服务名称。' });
  assert.equal(s1.status, 'success');
  assert.equal(observedSummarizePayload.isSampled, false);
  assert.equal(JSON.parse(observedSummarizePayload.observation).rows.length, 41);
  assert.equal(s1.summary, '共 41 条记录');

  const m4 = await harness.run({ question: 'food_delivery 队列有哪些直接消费方法？' });
  assert.equal(m4.status, 'success');
  assert.equal(m4.resolvedEntities?.[0]?.resolution, 'logical_group');

  const h7 = await harness.run({ question: 'ts-notification-service 的 REST 与 MQ 外部服务依赖' });
  assert.equal(h7.status, 'success');
  assert.equal(h7.resolvedEntities?.[0]?.resolution, 'unmatched_fallback');
  assert.equal(h7.branchOutcomes?.length, 2);
  assert.equal(h7.branchOutcomes?.[0]?.group, 'REST');
  assert.equal(h7.branchOutcomes?.[0]?.status, 'empty');
  assert.equal(h7.branchOutcomes?.[1]?.group, 'MQ');
  assert.equal(h7.branchOutcomes?.[1]?.status, 'ok');
});

test('Neo4j default MAX_MODEL_CALLS=10 and DeepSeek default deepseek-flash complete 2-branch + 2+1 repairs + summarize, and support Kimi', async () => {
  const dsCfg = readConfig({ MODEL_MODE: 'deepseek', DEEPSEEK_API_KEY: 'DS_TEST_TOKEN' });
  assert.equal(dsCfg.agent.modelName, 'deepseek-flash');

  const neoCfg = readConfig({
    GRAPH_MODE: 'neo4j',
    NEO4J_URI: 'bolt://127.0.0.1:7687',
    NEO4J_USER: 'neo4j',
    NEO4J_PASSWORD: 'placeholder_password',
    MODEL_MODE: 'kimi',
    KIMI_API_KEY: 'KIMI_TEST_TOKEN',
  });
  assert.equal(neoCfg.limits.maxModelCalls, 10);
  assert.equal(neoCfg.agent.modelMode, 'kimi');
  assert.equal(neoCfg.agent.apiBaseUrl, 'https://api.moonshot.cn/v1');

  const sentBodies: Record<string, unknown>[] = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    sentBodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '{"category":"filter","entityTerm":"","branches":[{"id":"b1","category":"filter","purpose":"list"}]}' } }],
      usage: { prompt_tokens: 12, completion_tokens: 8 },
    });
  };
  await createModelClient(neoCfg.agent, fakeFetch).plan('列出全部微服务', courseSchema, skill, AbortSignal.timeout(3000));
  assert.equal('thinking' in sentBodies[0], false);
  await createModelClient({ ...neoCfg.agent, modelMode: 'glm', modelName: 'glm-5.3' }, fakeFetch).plan('列出全部微服务', courseSchema, skill, AbortSignal.timeout(3000));
  assert.equal('thinking' in sentBodies[1], true);

  const branchAttempts: Record<string, number> = {};
  let ticketSeq = 0;
  const tools: ToolService = {
    definitions: [],
    fixtureTemplates: {} as ToolService['fixtureTemplates'],
    examples: { list: async () => [], search: async () => [], upsert: async x => ({ ...x, verification: { status: 'unverified' } }), delete: async () => false, verify: async () => ({ total: 0, verified: 0, failed: 0, graphVersion: courseSchema.version, source: 'neo4j', results: [] }) },
    async call(name, args: any) {
      if (name === 'get_schema') return { ok: true, data: courseSchema } as any;
      if (name === 'resolve_entities') return { ok: true, data: [] } as any;
      if (name === 'search_examples') return { ok: true, data: [] } as any;
      if (name === 'validate_query') {
        const bid = args.query.branchId as string;
        branchAttempts[bid] = (branchAttempts[bid] ?? 0) + 1;
        const requiredAttempts = bid === 'rest' ? 3 : 2;
        if (branchAttempts[bid] < requiredAttempts) {
          return { ok: true, data: { valid: false, errors: [{ code: 'UNKNOWN_SCHEMA', message: '标签或方向错误' }], warnings: [] } } as any;
        }
        return { ok: true, data: { valid: true, errors: [], warnings: [], ticket: `tk-${++ticketSeq}` } } as any;
      }
      if (name === 'execute_query') {
        return {
          ok: true,
          data: {
            executionId: `ev-${args.ticket}`,
            result: { columns: ['answer'], rows: [{ answer: `svc-${args.ticket}` }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 4 },
          },
        } as any;
      }
      if (name === 'merge_results') {
        return {
          ok: true,
          data: {
            executionId: 'ev-merged-2b',
            result: { columns: ['_group', 'answer'], rows: [{ _group: 'REST', answer: 'svc-tk-1' }, { _group: 'MQ', answer: 'svc-tk-2' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 5 },
          },
        } as any;
      }
      if (name === 'export_report') return { ok: true, data: { markdown: '# OK' } } as any;
      throw new Error('unexpected tool: ' + name);
    },
    async close() {},
  };

  const usage = { promptTokens: 15, completionTokens: 10, complete: true };
  const model = createQueryModel(async (_sys, data: any) => {
    if (data.schemaSource) {
      return {
        value: {
          category: 'combined',
          entityTerm: 'ts-preserve-service',
          entities: [{ mention: 'ts-preserve-service', expectedLabel: '微服务' }],
          branches: [
            { id: 'rest', category: 'downstream', group: 'REST', purpose: 'REST 依赖' },
            { id: 'mq', category: 'mq', group: 'MQ', purpose: 'MQ 依赖' },
          ],
        },
        usage,
      };
    }
    if (data.branch) {
      return { value: { cypher: 'MATCH (s:微服务) RETURN s.服务名称 AS answer LIMIT $limit', parameters: { limit: 100 } }, usage };
    }
    return { value: { answer: 'REST 下游：svc-tk-1；MQ 消费下游：svc-tk-2', evidenceIds: [data.evidenceIds[0]] }, usage };
  }, true);

  const harness = await createHarness({ tools, skill, config: neoCfg.agent, limits: neoCfg.limits, model });
  const res = await harness.run({ question: 'ts-preserve-service 的 REST 与 MQ 跨服务依赖' });
  assert.equal(res.status, 'success');
  assert.equal(res.error, undefined);
  assert.equal(res.usage.modelCalls, 7);
  assert.ok(res.summary.includes('svc-tk-1') && res.summary.includes('svc-tk-2'));
});

test('deterministic setComparison precomputes intersection and difference for two-service comparison branches and omits on REST/MQ branches', async () => {
  const mqCompareBranches: BranchOutcome[] = [
    {
      branchId: 'b1',
      group: 'ts-food-service',
      category: 'mq',
      purpose: 'food queues',
      status: 'ok',
      rowCount: 2,
      rows: [{ _group: 'ts-food-service', queue: 'email' }, { _group: 'ts-food-service', queue: 'food_delivery' }],
    },
    {
      branchId: 'b2',
      group: 'ts-other-service',
      category: 'mq',
      purpose: 'other queues',
      status: 'ok',
      rowCount: 2,
      rows: [{ _group: 'ts-other-service', queue: 'email' }, { _group: 'ts-other-service', queue: 'order_cancel' }],
    },
  ];
  const cmp = computeBranchSetComparison(mqCompareBranches);
  assert.deepEqual(cmp, {
    groups: ['ts-food-service', 'ts-other-service'],
    firstItems: ['email', 'food_delivery'],
    secondItems: ['email', 'order_cancel'],
    intersection: ['email'],
    onlyInFirst: ['food_delivery'],
    onlyInSecond: ['order_cancel'],
  });

  // REST + MQ have different categories (`downstream` vs `mq`) -> must NOT produce setComparison
  const restMqBranches: BranchOutcome[] = [
    { branchId: 'b1', group: 'REST', category: 'downstream', purpose: 'rest', status: 'ok', rowCount: 1, rows: [{ answer: 'svc-a' }] },
    { branchId: 'b2', group: 'MQ', category: 'mq', purpose: 'mq', status: 'ok', rowCount: 1, rows: [{ answer: 'svc-b' }] },
  ];
  assert.equal(computeBranchSetComparison(restMqBranches), undefined);

  // Verify model.summarize injects `setComparison` into the prompt payload AND plan prompt contains M11/M5 rules
  let planSystemPrompt = '';
  let summarizeUserPayload: any;
  const usage = { promptTokens: 5, completionTokens: 5, complete: true };
  const queryModel = createQueryModel(async (sys, data: any) => {
    if (data.schemaSource) {
      planSystemPrompt = sys;
      return { value: { category: 'mq', entityTerm: 'food_delivery', branches: [{ id: 'b1', category: 'mq', purpose: 'count' }] }, usage };
    }
    summarizeUserPayload = data;
    return { value: { answer: '交集 email，仅后者 order_cancel', evidenceIds: ['ev-1'] }, usage };
  }, true);

  await queryModel.plan('food_delivery 和 email 连到多少不同消费方法', courseSchema, skill, AbortSignal.timeout(2000));
  assert.ok(planSystemPrompt.includes('IN $queues') && planSystemPrompt.includes('严禁拆成 2 个分支'));
  assert.ok(planSystemPrompt.includes('"downstream"') && planSystemPrompt.includes('严禁设为 `"entity"`'));

  await queryModel.summarize!(
    {
      question: '比较两个服务的队列',
      result: { columns: ['queue'], rows: [{ queue: 'email' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 5 },
      evidenceIds: ['ev-1'],
      status: 'success',
      branchOutcomes: mqCompareBranches,
    },
    AbortSignal.timeout(2000),
  );
  assert.deepEqual(summarizeUserPayload.setComparison, cmp);

  // Verify analyzeCourseEvaluationReport summarizes S/M/H tiers and flags multi-branch medium items
  const analyzed = analyzeCourseEvaluationReport(
    {
      createdAt: '2026-12-14T06:08:14.057Z',
      model: 'deepseek/deepseek-flash',
      total: 3,
      passed: 3,
      partial: 0,
      failed: 0,
      courseGrade: 'D',
      totalPromptTokens: 300,
      totalCompletionTokens: 60,
      exampleHits: 3,
      grades: [
        { id: 'S1', complexity: 'simple', question: 'q1', decision: 'passed', status: 'success', executed: true, elapsedMs: 1000, modelCalls: 3, promptTokens: 100, completionTokens: 20, examplesUsed: ['e1'], missingExpected: [], cyphers: ['MATCH (n) RETURN n LIMIT 10'], summary: 'ok' },
        { id: 'M11', complexity: 'medium', question: 'q2', decision: 'passed', status: 'success', executed: true, elapsedMs: 2000, modelCalls: 4, promptTokens: 100, completionTokens: 20, examplesUsed: ['e2'], missingExpected: [], cyphers: ['c1', 'c2'], summary: 'ok' },
        { id: 'H1', complexity: 'hard', question: 'q3', decision: 'passed', status: 'success', executed: true, elapsedMs: 3000, modelCalls: 4, promptTokens: 100, completionTokens: 20, examplesUsed: ['e3'], missingExpected: [], cyphers: ['c1', 'c2'], summary: 'ok' },
      ],
    },
    'sample-eval.json',
  );
  assert.equal(analyzed.tiers.simple.passed, 1);
  assert.equal(analyzed.tiers.medium.multiBranchCount, 1);
  assert.equal(analyzed.flaggedQuestions.length, 1);
  assert.equal(analyzed.flaggedQuestions[0].id, 'M11');
});

test('chosenId does not lock global lockedEntityId on multi-entity or 微服务 queries, and detectReversedRelationshipHint catches <-[:rel]-', async () => {
  const svcA: GraphNode = { id: '4:svc:food', label: '微服务', name: 'ts-food-service', properties: { 服务名称: 'ts-food-service' } };
  const svcB: GraphNode = { id: '4:svc:pres', label: '微服务', name: 'ts-preserve-service', properties: { 服务名称: 'ts-preserve-service' } };
  const methodA: GraphNode = { id: '4:m:1', label: '方法', name: 'order.service.OrderServiceImpl.payOrder', properties: { 全限定名: 'order.service.OrderServiceImpl.payOrder' } };
  const methodB: GraphNode = { id: '4:m:2', label: '方法', name: 'other.service.OrderOtherServiceImpl.payOrder', properties: { 全限定名: 'other.service.OrderOtherServiceImpl.payOrder' } };

  const dummyResponse = () => ({ status: 'failed', summary: '', candidates: [], warnings: [] } as unknown as QueryResponse);

  const singleServiceGate = await resolvePlannedEntities({
    plan: {
      category: 'combined',
      entityTerm: 'ts-food-service',
      entities: [{ mention: 'ts-food-service', expectedLabel: '微服务' }],
      branches: [{ id: 'b1', category: 'mq', purpose: 'mq' }],
    },
    request: { question: 'ts-food-service 依赖', entityId: svcA.id, selectedEntities: { 'ts-food-service': svcA.id } },
    schema: courseSchema,
    modelMode: 'deepseek',
    response: dummyResponse(),
    signal: AbortSignal.timeout(2000),
    callbacks: { resolveTool: async () => [svcA, svcB] },
  });
  assert.equal(singleServiceGate.stopped, false);
  assert.equal(singleServiceGate.primaryEntity?.id, svcA.id);
  assert.equal(singleServiceGate.lockedEntityId, undefined);

  const multiEntityGate = await resolvePlannedEntities({
    plan: {
      category: 'impact',
      entityTerm: 'payOrder',
      entities: [{ mention: 'payOrderA', expectedLabel: '方法' }, { mention: 'payOrderB', expectedLabel: '方法' }],
      branches: [{ id: 'b1', category: 'impact', purpose: 'compare' }],
    },
    request: {
      question: '比较两个 payOrder',
      entityId: methodA.id,
      selectedEntities: { payOrderA: methodA.id, payOrderB: methodB.id },
    },
    schema: courseSchema,
    modelMode: 'deepseek',
    response: dummyResponse(),
    signal: AbortSignal.timeout(2000),
    callbacks: { resolveTool: async () => [methodA, methodB] },
  });
  assert.equal(multiEntityGate.stopped, false);
  assert.equal(multiEntityGate.resolved.length, 2);
  assert.equal(multiEntityGate.lockedEntityId, undefined);

  const singleMethodGate = await resolvePlannedEntities({
    plan: {
      category: 'entity',
      entityTerm: 'payOrder',
      entities: [{ mention: 'payOrder', expectedLabel: '方法' }],
      branches: [{ id: 'b1', category: 'entity', purpose: 'class' }],
    },
    request: { question: 'payOrder 所属类', entityId: methodA.id, selectedEntities: { payOrder: methodA.id } },
    schema: courseSchema,
    modelMode: 'deepseek',
    response: dummyResponse(),
    signal: AbortSignal.timeout(2000),
    callbacks: { resolveTool: async () => [methodA, methodB] },
  });
  assert.equal(singleMethodGate.lockedEntityId, methodA.id);

  const backwardReversed = detectReversedRelationshipHint('MATCH (m:方法)<-[:归属于]-(c:类) RETURN c LIMIT 10', courseSchema);
  assert.ok(backwardReversed?.includes('(方法)-[:归属于]->(类)'), backwardReversed);
  const backwardValid = detectReversedRelationshipHint('MATCH (c:类)<-[:归属于]-(m:方法) RETURN c LIMIT 10', courseSchema);
  assert.equal(backwardValid, undefined);
});

test('dsh runtime preserves selectedEntities, validates ExampleInput, and /api/batch does not misreport outer 408 past single timeoutMs', async () => {
  const parsed = parseDshQueryRequest({
    question: ' 比较两个同名方法 ',
    complexity: 'hard',
    entityId: '4:m:1',
    selectedEntities: { m1: '4:m:1', m2: '4:m:2' },
  });
  assert.deepEqual(parsed, {
    question: '比较两个同名方法',
    complexity: 'hard',
    entityId: '4:m:1',
    selectedEntities: { m1: '4:m:1', m2: '4:m:2' },
  });
  assert.throws(() => parseDshQueryRequest({ question: 'q', selectedEntities: ['bad'] }), (err: unknown) => err instanceof RequestError && err.code === 'INVALID_ENTITY');
  assert.throws(() => parseDshExampleInput({ id: 'bad id spaces', question: 'q', category: 'mq', complexity: 'simple', cypher: 'MATCH (n) RETURN n LIMIT 1', parameters: {}, description: '' }), (err: unknown) => err instanceof RequestError && err.code === 'INVALID_EXAMPLE');
  const validEx = parseDshExampleInput({
    id: 'valid-ex-1',
    question: '列出微服务',
    category: 'filter',
    complexity: 'simple',
    cypher: 'MATCH (s:微服务) RETURN s.服务名称 LIMIT $limit',
    parameters: { limit: 10 },
    description: 'ok',
  });
  assert.equal(validEx.id, 'valid-ex-1');

  const cfg = readConfig({ TIMEOUT_MS: '100' });
  let callIdx = 0;
  const app = await createApplication(cfg, {
    skill,
    tools: {
      definitions: [],
      fixtureTemplates: {} as ToolService['fixtureTemplates'],
      examples: { list: async () => [], search: async () => [], upsert: async x => ({ ...x, verification: { status: 'unverified' } }), delete: async () => false, verify: async () => ({ total: 0, verified: 0, failed: 0, graphVersion: 'v', source: 'fixture', results: [] }) },
      call: async () => ({ ok: true, data: courseSchema } as any),
      close: async () => {},
    },
    agent: {
      run: async req => {
        callIdx++;
        await new Promise(r => setTimeout(r, 45));
        if (req.question === 'boom') throw new Error('UNEXPECTED_AGENT_CRASH');
        return {
          id: `r-${callIdx}`,
          question: req.question,
          status: 'success',
          summary: 'ok',
          createdAt: new Date().toISOString(),
          source: { graph: 'fixture', model: 'demo', graphVersion: 'v', modelName: 'demo' },
          queries: [],
          result: { columns: [], rows: [], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 45 },
          trace: [],
          usage: { modelCalls: 0, promptTokens: 0, completionTokens: 0, estimatedCostCny: 0 },
          examplesUsed: [],
          candidates: [],
          warnings: [],
        };
      },
      listExamples: async () => [],
      searchExamples: async () => [],
      upsertExample: async x => ({ ...x, verification: { status: 'unverified' } }),
      deleteExample: async () => false,
      verifyExamples: async () => ({ total: 0, verified: 0, failed: 0, graphVersion: 'v', source: 'fixture', results: [] }),
    },
  });
  try {
    const okBatch = await invoke(app.server, '/api/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questions: ['q1', 'q2', 'q3'], complexity: 'simple' }),
    });
    assert.equal(okBatch.status, 200);
    assert.equal((await okBatch.json()).results.length, 3);

    const crashBatch = await invoke(app.server, '/api/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questions: ['q1', 'q2', 'boom'], complexity: 'simple' }),
    });
    assert.equal(crashBatch.status, 500);
    assert.equal((await crashBatch.json()).error.code, 'INTERNAL_ERROR');
  } finally {
    await app.close();
  }
});

test('compactEntityProperties strips verbose Neo4j bytecode/source-location metadata from generate prompt payloads', async () => {
  const bloatedProps = {
    nodeId: 'm:order:1',
    全限定名: 'order.service.OrderServiceImpl.payOrder',
    方法名: 'payOrder',
    所属类名: 'order.service.OrderServiceImpl',
    serviceContexts: ['ts-order-service'],
    声明源码位置: 'src/main/java/order/service/OrderServiceImpl.java:142:5',
    编译产物: 'target/classes/order/service/OrderServiceImpl.class',
    definitionScope: 'PUBLIC_INSTANCE_METHOD',
    未解析调用证据: '[{"bytecodeOffset":44,"rawTarget":"..."}]'.repeat(20),
    moduleId: 'ts-order-service',
  };

  const trimmed = compactEntityProperties(bloatedProps);
  assert.deepEqual(trimmed, {
    nodeId: 'm:order:1',
    全限定名: 'order.service.OrderServiceImpl.payOrder',
    方法名: 'payOrder',
    所属类名: 'order.service.OrderServiceImpl',
    serviceContexts: ['ts-order-service'],
  });

  const bloatedNode: GraphNode = {
    id: '4:abc:101',
    label: '方法',
    name: 'order.service.OrderServiceImpl.payOrder',
    properties: bloatedProps,
  };

  let capturedGeneratePayload: any;
  const usage = { promptTokens: 20, completionTokens: 10, complete: true };
  const queryModel = createQueryModel(async (_sys, data: any) => {
    capturedGeneratePayload = data;
    return {
      value: {
        cypher: 'MATCH (m:方法)-[:归属于]->(c:类) WHERE m.全限定名 = $method RETURN c.全限定名 AS answer LIMIT $limit',
        parameters: { method: bloatedNode.name, limit: 100 },
      },
      usage,
    };
  }, false);

  await queryModel.generate(
    {
      question: 'payOrder 归属于哪个类？',
      schema: courseSchema,
      skill,
      branch: { id: 'b1', category: 'entity', purpose: '查询所属类' },
      entity: bloatedNode,
      resolvedEntities: [
        {
          mention: 'payOrder',
          expectedLabel: '方法',
          resolution: 'unique',
          selected: bloatedNode,
          candidates: [bloatedNode],
        },
      ],
      entityTerm: 'payOrder',
      examples: [],
      limits: { maxRows: 100, maxDepth: 5, timeoutMs: 5000, maxRepairs: 2, maxModelCalls: 10 },
    },
    AbortSignal.timeout(2000),
  );

  const serializedPromptData = JSON.stringify(capturedGeneratePayload);
  for (const forbiddenMeta of ['声明源码位置', '编译产物', 'definitionScope', '未解析调用证据', 'bytecodeOffset', 'moduleId']) {
    assert.equal(serializedPromptData.includes(forbiddenMeta), false, `${forbiddenMeta} leaked into generate prompt`);
  }
  assert.deepEqual(capturedGeneratePayload.selectedEntity.properties, trimmed);
  assert.deepEqual(capturedGeneratePayload.resolvedEntities[0].selected.properties, trimmed);
  assert.deepEqual(capturedGeneratePayload.resolvedEntities[0].candidatePreview[0].properties, trimmed);
});
