import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan } from '../src/planner.ts';
import { createHarness } from '../src/runner.ts';
import { createQueryModel } from '../src/model.ts';
import type { AgentConfig, GraphNode, GraphSchema, Limits, SkillBundle, ToolService } from '../../../contracts/index.ts';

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

const limits: Limits = { maxRows: 100, maxDepth: 5, timeoutMs: 5000, maxRepairs: 2, maxModelCalls: 8, maxToolCalls: 40 };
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
        return { ok: true, data: [] } as any; // Simulate unmatched pre-lookup to test soft-fallback!
      }
      if (name === 'search_examples') return { ok: true, data: [] } as any;
      if (name === 'validate_query') return { ok: true, data: { valid: true, errors: [], warnings: [], ticket: 't-' + (++evidenceCounter) } } as any;
      if (name === 'execute_query') {
        const id = 'ev-' + evidenceCounter;
        if (args.ticket === 't-1') {
          // 41 microservices (S1)
          const rows = Array.from({ length: 41 }, (_, i) => ({ serviceName: `ts-service-${String(i + 1).padStart(2, '0')}` }));
          return { ok: true, data: { executionId: id, result: { columns: ['serviceName'], rows, graph: { nodes: [], edges: [] }, truncated: false, durationMs: 10 } } } as any;
        }
        if (args.ticket === 't-2') {
          return { ok: true, data: { executionId: id, result: { columns: ['answer'], rows: [{ answer: 'delivery.mq.RabbitReceive.process' }], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 8 } } } as any;
        }
        if (args.ticket === 't-3') {
          // H7 REST branch -> 0 rows
          return { ok: true, data: { executionId: id, result: { columns: ['answer'], rows: [], graph: { nodes: [], edges: [] }, truncated: false, durationMs: 5 } } } as any;
        }
        // H7 MQ branch -> 1 row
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

  const config: AgentConfig = { graphMode: 'neo4j', modelMode: 'deepseek', modelName: 'deepseek-chat', answerFromEvidence: true };
  const harness = await createHarness({ tools, skill, config, limits, model });

  // 1. S1: All 41 microservices reach summarize without 30-row truncation
  const s1 = await harness.run({ question: '列出图谱中登记的全部微服务名称。' });
  assert.equal(s1.status, 'success');
  assert.equal(observedSummarizePayload.isSampled, false);
  assert.equal(JSON.parse(observedSummarizePayload.observation).rows.length, 41);
  assert.equal(s1.summary, '共 41 条记录');

  // 2. M4: Logical queue group (2 `food_delivery` nodes) resolves without blocking on clarification
  const m4 = await harness.run({ question: 'food_delivery 队列有哪些直接消费方法？' });
  assert.equal(m4.status, 'success');
  assert.equal(m4.resolvedEntities?.[0]?.resolution, 'logical_group');

  // 3. H7: Unmatched entity soft-fallbacks to Cypher AND preserves both empty REST branch and non-empty MQ branch
  const h7 = await harness.run({ question: 'ts-notification-service 的 REST 与 MQ 外部服务依赖' });
  assert.equal(h7.status, 'success');
  assert.equal(h7.resolvedEntities?.[0]?.resolution, 'unmatched_fallback');
  assert.equal(h7.branchOutcomes?.length, 2);
  assert.equal(h7.branchOutcomes?.[0]?.group, 'REST');
  assert.equal(h7.branchOutcomes?.[0]?.status, 'empty');
  assert.equal(h7.branchOutcomes?.[1]?.group, 'MQ');
  assert.equal(h7.branchOutcomes?.[1]?.status, 'ok');
});
