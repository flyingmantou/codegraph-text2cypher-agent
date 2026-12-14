import type { Category, EntityMatchMode, PlannedEntity, TaskBranch, TaskPlan } from '../../../contracts/index.ts';

const CATEGORIES: Category[] = ['entity', 'filter', 'api', 'downstream', 'impact', 'mq', 'combined'];
const ATOMIC_CATEGORIES: Exclude<Category, 'combined'>[] = ['entity', 'filter', 'api', 'downstream', 'impact', 'mq'];
const MATCH_MODES = new Set<EntityMatchMode>(['exact_node', 'named_group', 'property_filter']);

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

export function hasUnsafeWriteCommand(question: string): boolean {
  if (/\b(?:DELETE|DETACH|CREATE|MERGE|DROP|LOAD\s+CSV|SET|REMOVE)\b/i.test(question) || /\bCALL\s+[A-Za-z_]\w*\./i.test(question)) {
    return true;
  }
  if (/删除所有|清空数据库|清空图谱|写入图谱|创建节点|创建关系|更新数据库|修改图谱|删除节点|删除关系/.test(question)) {
    return true;
  }
  return /删除/.test(question) && !/影响|范围|分析|如果|改动|变更|哪些/.test(question);
}

function inferMatchMode(mention: string, category: Category, expectedLabel?: string): EntityMatchMode {
  if (category === 'filter') return 'property_filter';
  if (expectedLabel === '消息队列' || expectedLabel === '消息交换机') return 'named_group';
  if (/^(?:email|food_delivery)$/i.test(mention)) return 'named_group';
  return 'exact_node';
}

function normalizeEntities(rawEntities: unknown, rawEntityTerm: string, category: Category): PlannedEntity[] {
  const out: PlannedEntity[] = [];
  const seen = new Set<string>();

  const pushEntity = (mention: string, expectedLabel?: string, matchMode?: EntityMatchMode) => {
    const clean = mention.trim();
    if (!clean || clean.length > 500) return;
    const key = `${expectedLabel ?? ''}::${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      mention: clean,
      ...(expectedLabel ? { expectedLabel } : {}),
      matchMode: matchMode && MATCH_MODES.has(matchMode) ? matchMode : inferMatchMode(clean, category, expectedLabel),
    });
  };

  if (Array.isArray(rawEntities)) {
    if (rawEntities.length > 8) fail('MODEL_INVALID_PLAN', '提取的实体数量超出上限');
    for (const item of rawEntities) {
      if (typeof item === 'string') {
        for (const part of item.split(/[,，、;；]+/)) pushEntity(part);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        if (typeof obj.mention === 'string') {
          const label = typeof obj.expectedLabel === 'string' && obj.expectedLabel.trim() ? obj.expectedLabel.trim().slice(0, 80) : undefined;
          const mode = typeof obj.matchMode === 'string' && MATCH_MODES.has(obj.matchMode as EntityMatchMode) ? (obj.matchMode as EntityMatchMode) : undefined;
          // Split comma-joined mentions if model bundled multiple names into one object
          const parts = category === 'filter' ? [obj.mention] : obj.mention.split(/[,，;；]+/);
          for (const part of parts) pushEntity(part, label, mode);
        }
      }
    }
  }

  if (out.length === 0 && rawEntityTerm.trim()) {
    if (category === 'filter') {
      pushEntity(rawEntityTerm, undefined, 'property_filter');
    } else {
      for (const part of rawEntityTerm.split(/[,，、;；]+/)) {
        pushEntity(part);
      }
    }
  }

  return out;
}

function defaultBranchGroup(branchCategory: Exclude<Category, 'combined'>, planCategory: Category): string | undefined {
  if (planCategory !== 'combined') return undefined;
  if (branchCategory === 'mq') return 'MQ';
  if (branchCategory === 'downstream' || branchCategory === 'api') return 'REST';
  return undefined;
}

/**
 * Validates and normalizes v2/v3 TaskPlan objects.
 * Supports 0..N entity anchors and 1..4 flexible bounded sub-query branches with group tags.
 */
export function validatePlan(value: unknown): TaskPlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('MODEL_INVALID_PLAN', '模型未返回查询计划');
  }
  const p = value as Partial<TaskPlan> & Record<string, unknown>;
  if (typeof p.category !== 'string' || !CATEGORIES.includes(p.category as Category)) {
    fail('MODEL_INVALID_PLAN', '计划类别无效');
  }
  const category = p.category as Category;
  const rawTerm = typeof p.entityTerm === 'string' ? p.entityTerm.trim() : '';
  if (rawTerm.length > 500) fail('MODEL_INVALID_PLAN', 'entityTerm 超出长度限制');

  const entities = normalizeEntities(p.entities, rawTerm, category);
  const primaryTerm = rawTerm || (category === 'filter' ? '' : (entities[0]?.mention ?? ''));

  if (category !== 'filter' && !primaryTerm && entities.length === 0) {
    fail('MODEL_INVALID_PLAN', '非全局筛选查询需指定目标实体或组件名称');
  }

  if (!Array.isArray(p.branches) || p.branches.length < 1 || p.branches.length > 4) {
    fail('MODEL_INVALID_PLAN', '子任务分支数须为 1–4');
  }

  const ids = new Set<string>();
  const branches: TaskBranch[] = [];
  for (const rawBranch of p.branches) {
    if (!rawBranch || typeof rawBranch !== 'object' || Array.isArray(rawBranch)) {
      fail('MODEL_INVALID_PLAN', '子任务分支结构无效');
    }
    const b = rawBranch as Record<string, unknown>;
    if (
      typeof b.id !== 'string' ||
      !/^[-a-zA-Z0-9_]{1,50}$/.test(b.id) ||
      ids.has(b.id) ||
      typeof b.category !== 'string' ||
      !ATOMIC_CATEGORIES.includes(b.category as Exclude<Category, 'combined'>) ||
      typeof b.purpose !== 'string' ||
      !b.purpose.trim() ||
      b.purpose.length > 1000
    ) {
      fail('MODEL_INVALID_PLAN', '子任务字段无效');
    }
    ids.add(b.id);
    const branchCat = b.category as Exclude<Category, 'combined'>;
    const explicitGroup = typeof b.group === 'string' && b.group.trim() ? b.group.trim().slice(0, 80) : undefined;
    const group = explicitGroup ?? defaultBranchGroup(branchCat, category);
    const entityMentions = Array.isArray(b.entityMentions)
      ? b.entityMentions.filter((m): m is string => typeof m === 'string' && Boolean(m.trim())).map(m => m.trim())
      : undefined;

    branches.push({
      id: b.id,
      category: branchCat,
      purpose: b.purpose.trim(),
      ...(group ? { group } : {}),
      ...(entityMentions?.length ? { entityMentions } : {}),
    });
  }

  if (category === 'combined') {
    const hasSync = branches.some(b => b.category === 'downstream' || b.category === 'api' || b.category === 'impact');
    const hasMq = branches.some(b => b.category === 'mq');
    if (branches.length < 2 || !hasSync || !hasMq) {
      fail('MODEL_INVALID_PLAN', '联合查询须至少包含同步调用（REST/RPC）与异步消息链路（MQ）两个子分支');
    }
  }

  return {
    category,
    entityTerm: primaryTerm,
    entities,
    branches,
  };
}
