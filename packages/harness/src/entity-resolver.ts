import type { GraphNode, GraphSchema, ModelMode, PlannedEntity, QueryRequest, QueryResponse, ResolvedEntityGroup, TaskPlan } from '../../../contracts/index.ts';

const LOGICAL_GROUP_LABELS = new Set(['消息队列', '消息交换机', '下游API']);

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function normalizedPrimaryName(node: GraphNode): string {
  const props = node.properties ?? {};
  for (const key of ['队列名称', '交换机名称', 'API路径', '服务名称', '全限定名', '名称']) {
    const val = props[key];
    if (typeof val === 'string' && val.trim()) return val.trim().toLowerCase();
  }
  return node.name.trim().toLowerCase();
}

/**
 * Determines whether multiple candidate nodes represent the same logical component across services
 * (e.g. two `消息队列` nodes both named `food_delivery`, or three `消息队列` nodes named `email`),
 * which should be queried by component name rather than interrupting the user with disambiguation.
 */
export function isLogicalComponentGroup(
  entity: PlannedEntity,
  candidates: GraphNode[],
  schema: GraphSchema,
): boolean {
  if (candidates.length <= 1) return false;
  if (schema.source !== 'neo4j') return false;
  const labels = new Set(candidates.map(c => c.label));
  if (labels.size !== 1) return false;
  const onlyLabel = [...labels][0];
  if (!LOGICAL_GROUP_LABELS.has(onlyLabel)) return false;
  const target = entity.mention.trim().toLowerCase();
  return candidates.every(c => normalizedPrimaryName(c) === target);
}

export interface EntityGateCallbacks {
  resolveTool(term: string, expectedLabel?: string): Promise<GraphNode[]>;
  selectInteractive?(candidates: readonly GraphNode[], signal: AbortSignal): Promise<string>;
}

export interface EntityGateResult {
  stopped: boolean;
  resolved: ResolvedEntityGroup[];
  primaryEntity?: GraphNode;
  lockedEntityId?: string;
}

/**
 * Four-state entity resolution gate:
 * 1. Unique exact node -> binds node metadata.
 * 2. Logical component group (e.g. cross-service MQ queue name) -> binds group without blocking.
 * 3. True code-symbol homonym ambiguity -> triggers `needs_clarification` or interactive selection.
 * 4. Unmatched mention -> stops in offline `demo` mode, or soft-fallbacks to Schema attribute query in live LLM mode.
 */
export async function resolvePlannedEntities(options: {
  plan: TaskPlan;
  request: QueryRequest;
  schema: GraphSchema;
  modelMode: ModelMode;
  response: QueryResponse;
  signal: AbortSignal;
  callbacks: EntityGateCallbacks;
}): Promise<EntityGateResult> {
  const { plan, request, schema, modelMode, response, signal, callbacks } = options;

  if (plan.category === 'filter') {
    if (request.entityId) fail('INVALID_ENTITY', '筛选任务不接收选定实体');
    return { stopped: false, resolved: [] };
  }

  const planned: PlannedEntity[] =
    plan.entities && plan.entities.length > 0
      ? plan.entities.filter(e => e.matchMode !== 'property_filter')
      : plan.entityTerm
        ? [{ mention: plan.entityTerm, matchMode: 'exact_node' }]
        : [];

  if (planned.length === 0) {
    return { stopped: false, resolved: [] };
  }

  const resolved: ResolvedEntityGroup[] = [];
  let primaryEntity: GraphNode | undefined;
  let lockedEntityId: string | undefined;

  for (let index = 0; index < planned.length; index++) {
    signal.throwIfAborted();
    const item = planned[index];
    const candidates = await callbacks.resolveTool(item.mention, item.expectedLabel);
    const chosenId = request.selectedEntities?.[item.mention] ?? (index === 0 ? request.entityId : undefined);

    if (candidates.length === 0) {
      if (chosenId) fail('INVALID_ENTITY', '所选实体不属于本次候选');
      if (modelMode === 'demo' || schema.source === 'fixture') {
        response.status = 'empty';
        response.summary = '未找到匹配实体，请检查名称或使用更明确的实体标识。';
        return { stopped: true, resolved };
      }
      resolved.push({
        mention: item.mention,
        expectedLabel: item.expectedLabel,
        resolution: 'unmatched_fallback',
        candidates: [],
      });
      response.warnings.push(`实体预检索未直接命中“${item.mention}”，已回退为按图谱 Schema 属性精确查询。`);
      continue;
    }

    if (chosenId) {
      const selected = candidates.find(c => c.id === chosenId);
      if (!selected) fail('INVALID_ENTITY', '实体不是本问题候选');
      resolved.push({
        mention: item.mention,
        expectedLabel: item.expectedLabel,
        resolution: 'unique',
        selected,
        candidates,
      });
      if (index === 0) {
        primaryEntity = selected;
        if (planned.length === 1 && (schema.source === 'fixture' || selected.label !== '微服务')) {
          lockedEntityId = selected.id;
        }
      }
      continue;
    }

    if (candidates.length === 1) {
      const selected = candidates[0];
      resolved.push({
        mention: item.mention,
        expectedLabel: item.expectedLabel,
        resolution: 'unique',
        selected,
        candidates,
      });
      if (index === 0) {
        primaryEntity = selected;
        // Lock ToolContext.selectedEntityId on single-entity fixture mode so canonical fixture templates bind entityId.
        if (planned.length === 1 && schema.source === 'fixture') lockedEntityId = selected.id;
      }
      continue;
    }

    if (isLogicalComponentGroup(item, candidates, schema)) {
      resolved.push({
        mention: item.mention,
        expectedLabel: candidates[0].label,
        resolution: 'logical_group',
        candidates,
      });
      continue;
    }

    // Genuine homonym ambiguity (e.g. multiple methods named getAllFood / getOrder / payOrder)
    response.status = 'needs_clarification';
    response.ambiguousMention = item.mention;
    response.candidates = candidates;
    response.summary = `存在 ${candidates.length} 个与“${item.mention}”匹配的同名实体，请选择目标实体后继续。`;

    if (!callbacks.selectInteractive) {
      return { stopped: true, resolved };
    }

    const interactiveId = await callbacks.selectInteractive(candidates, signal);
    signal.throwIfAborted();
    const selected = candidates.find(c => c.id === interactiveId);
    if (!selected) fail('INVALID_ENTITY', '实体不是本问题候选');

    response.status = 'failed';
    response.ambiguousMention = undefined;
    response.candidates = [];
    response.summary = '';

    resolved.push({
      mention: item.mention,
      expectedLabel: item.expectedLabel,
      resolution: 'unique',
      selected,
      candidates,
    });
    if (index === 0) {
      primaryEntity = selected;
      // Lock ToolContext.selectedEntityId only for single-entity queries on non-service nodes (or fixture mode)
      // so multi-entity comparisons and `serviceContexts`-based microservice queries are not falsely blocked.
      if (planned.length === 1 && (schema.source === 'fixture' || selected.label !== '微服务')) {
        lockedEntityId = selected.id;
      }
    }
  }

  return { stopped: false, resolved, primaryEntity, lockedEntityId };
}
