import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CONTRACT_VERSION, type Category, type Complexity, type ExampleInput, type GraphNode, type QueryRequest, type QueryResponse } from '../../../contracts/index.ts';
import { loadSkillBundle } from '../../skills/src/index.ts';
import { createToolService } from '../../tools/src/index.ts';
import { readConfig } from '../src/config.ts';
import { MAX_BATCH_QUESTIONS, reportFor } from '../src/http.ts';
import { createHarness } from '../src/runner.ts';
import { createNativeModel, type NativeLlm } from './native-model.ts';

export const name = 'codegraph-runtime';
export const inject = ['llm', 'webServer'];

const apiPath = '/api/codegraph';
const runtime = 'dsh-codegraph';
const complexities = new Set(['simple', 'medium', 'hard']);
const categories = new Set(['entity', 'filter', 'api', 'downstream', 'impact', 'mq', 'combined']);

interface HostContext {
  llm: NativeLlm;
  webServer: {
    register(route: {
      kind: 'prefix';
      path: string;
      auth: 'required';
      handler(req: IncomingMessage, res: ServerResponse): Promise<void>;
    }): () => void;
  };
  effect(register: () => () => void, name: string): void;
  on(event: 'dispose', callback: () => Promise<void>): void;
}

interface Task {
  id: string;
  phase: 'running' | 'waiting' | 'done' | 'cancelled';
  abort: AbortController;
  snapshot?: QueryResponse;
  selection?: { candidates: ReadonlySet<string>; resolve(id: string): void };
  finished?: Promise<void>;
}

export class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function asPlainRecord(value: unknown, code = 'INVALID_INPUT', message = '请求体须为 JSON 对象'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(400, code, message);
  }
  return value as Record<string, unknown>;
}

function parseSelectedEntities(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const obj = asPlainRecord(value, 'INVALID_ENTITY', 'selectedEntities 必须是键值对象');
  const entries = Object.entries(obj);
  if (entries.length > 10) throw new RequestError(400, 'INVALID_ENTITY', 'selectedEntities 数量超限');
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!k.trim() || typeof v !== 'string' || !v.trim() || v.length > 500) {
      throw new RequestError(400, 'INVALID_ENTITY', 'selectedEntities 包含无效条目');
    }
    out[k.trim()] = v.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export function parseDshQueryRequest(input: Record<string, unknown>): QueryRequest {
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question || question.length > 2000) throw new RequestError(400, 'INVALID_QUESTION');
  const comp = input.complexity;
  if (comp !== undefined && (typeof comp !== 'string' || !complexities.has(comp))) {
    throw new RequestError(400, 'INVALID_COMPLEXITY');
  }
  const entityId = input.entityId;
  if (entityId !== undefined && (typeof entityId !== 'string' || !entityId.trim() || entityId.length > 500)) {
    throw new RequestError(400, 'INVALID_ENTITY');
  }
  const sessionId = input.sessionId;
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 200)) {
    throw new RequestError(400, 'INVALID_INPUT');
  }
  const selectedEntities = parseSelectedEntities(input.selectedEntities);
  return {
    question,
    ...(comp !== undefined ? { complexity: comp as Complexity } : {}),
    ...(entityId !== undefined ? { entityId: (entityId as string).trim() } : {}),
    ...(selectedEntities ? { selectedEntities } : {}),
    ...(sessionId !== undefined ? { sessionId: (sessionId as string).trim() } : {}),
  };
}

export function parseDshExampleInput(value: unknown): ExampleInput {
  const o = asPlainRecord(value, 'INVALID_EXAMPLE', '示例请求体须为 JSON 对象');
  for (const key of ['id', 'question', 'category', 'complexity', 'cypher', 'description']) {
    if (typeof o[key] !== 'string') throw new RequestError(400, 'INVALID_EXAMPLE', `${key} 必须是字符串`);
  }
  if (
    !/^[a-zA-Z0-9_-]{1,64}$/.test(o.id as string) ||
    !categories.has(o.category as string) ||
    !complexities.has(o.complexity as string) ||
    !(o.question as string).trim() ||
    (o.question as string).length > 2000 ||
    !(o.cypher as string).trim() ||
    (o.cypher as string).length > 20000 ||
    (o.description as string).length > 4000
  ) {
    throw new RequestError(400, 'INVALID_EXAMPLE', '示例字段值不符合约定');
  }
  const parameters = asPlainRecord(o.parameters, 'INVALID_EXAMPLE', 'parameters 须为 JSON 对象');
  return {
    id: o.id as string,
    question: o.question as string,
    category: o.category as Category,
    complexity: o.complexity as Complexity,
    cypher: o.cypher as string,
    parameters,
    description: o.description as string,
  };
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage, maxBytes = 65536): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'JSON_REQUIRED', '请使用 application/json');
  }
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += data.length;
    if (length > maxBytes) throw new RequestError(413, 'BODY_TOO_LARGE', '请求体超出限制');
    parts.push(data);
  }
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new RequestError(400, 'INVALID_JSON', 'JSON 格式无效');
  }
  return asPlainRecord(input);
}

function select(task: Task, candidates: readonly GraphNode[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const options = new Set(candidates.map(candidate => candidate.id));
  task.phase = 'waiting';
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      task.selection = undefined;
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    task.selection = {
      candidates: options,
      resolve: id => {
        signal.removeEventListener('abort', onAbort);
        task.selection = undefined;
        task.phase = 'running';
        resolve(id);
      },
    };
  });
}

function view(task: Task) {
  const result = task.snapshot;
  return {
    id: task.id,
    phase: task.phase,
    trace: result?.trace ?? [],
    candidates: task.phase === 'waiting' ? result?.candidates ?? [] : [],
    ambiguousMention: task.phase === 'waiting' ? result?.ambiguousMention : undefined,
    result: task.phase === 'done' || task.phase === 'cancelled' ? result ?? null : null,
  };
}

/** Mounts the unified course query service on dsh and exposes full task, batch, example and report routes. */
export async function apply(ctx: HostContext): Promise<void> {
  const config = readConfig({ ...process.env, MODEL_MODE: process.env.MODEL_MODE ?? 'deepseek' });
  if (config.agent.modelMode !== 'deepseek' && config.agent.modelMode !== 'demo') {
    throw new Error('The dsh course runtime supports DeepSeek and demo mode.');
  }
  const skill = await loadSkillBundle();
  const tools = await createToolService({
    graph: config.graph,
    dataDir: config.dataDir,
    limits: config.limits,
    seedPath: skill.seedPath,
    courseSeedPath: skill.courseSeedPath,
    semanticLexiconPath: skill.semanticLexiconPath,
  });
  const tasks = new Map<string, Task>();
  const runs = new Map<string, QueryResponse>();
  let active = 0;
  let closing = false;

  const remember = (res: QueryResponse) => {
    runs.set(res.id, res);
    while (runs.size > 150) runs.delete(runs.keys().next().value!);
    return res;
  };

  try {
    if (config.graph.mode === 'fixture') await tools.examples.verify();
    const model = config.agent.modelMode === 'deepseek' ? createNativeModel(ctx.llm, config.agent.modelName) : undefined;
    const agent = await createHarness({ tools, skill, config: config.agent, limits: config.limits, model, runtime });

    function start(request: QueryRequest): Task {
      if (closing || active >= 2) throw new RequestError(429, 'BUSY', '当前并发查询已满，请稍后重试');
      while (tasks.size >= 100) {
        const finished = Array.from(tasks.values()).find(task => task.phase === 'done' || task.phase === 'cancelled');
        if (!finished) throw new RequestError(429, 'BUSY');
        tasks.delete(finished.id);
      }
      const task: Task = { id: randomUUID(), phase: 'running', abort: new AbortController() };
      tasks.set(task.id, task);
      active++;
      task.finished = agent
        .runSession(request, task.abort.signal, {
          id: task.id,
          progress: response => { task.snapshot = response; },
          select: (candidates, signal) => select(task, candidates, signal),
        })
        .then(result => { task.snapshot = remember(result); })
        .finally(() => {
          task.phase = task.abort.signal.aborted ? 'cancelled' : 'done';
          task.selection = undefined;
          active--;
        });
      void task.finished.catch(() => { task.snapshot = undefined; });
      return task;
    }

    async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const origin = req.headers.origin;
        if (origin && origin !== 'http://' + req.headers.host) throw new RequestError(403, 'ORIGIN_REJECTED');
        const subPath = url.pathname.slice(apiPath.length);

        if (req.method === 'GET' && subPath === '/health') {
          const schema = await tools.call('get_schema', {}, {
            sessionId: randomUUID(),
            limits: config.limits,
            signal: AbortSignal.timeout(config.limits.timeoutMs),
          });
          return send(res, schema.ok ? 200 : 503, {
            contractVersion: CONTRACT_VERSION,
            status: schema.ok ? 'ok' : 'unavailable',
            ready: schema.ok,
            runtime,
            graphMode: config.graph.mode,
            graphVersion: schema.ok ? (schema.data as { version: string }).version : null,
            modelMode: config.agent.modelMode,
            modelName: config.agent.modelName,
            skillVersion: skill.version,
            toolNames: tools.definitions.map(t => t.name),
            retrievalMode: 'domain-semantic-hybrid',
            maxBatchQuestions: MAX_BATCH_QUESTIONS,
            limits: config.limits,
            ...(schema.ok ? { schema: schema.data } : { error: { code: schema.error?.code ?? 'GRAPH_UNAVAILABLE' } }),
          });
        }

        if (req.method === 'GET' && subPath === '/schema') {
          const schema = await tools.call('get_schema', {}, {
            sessionId: randomUUID(),
            limits: config.limits,
            signal: AbortSignal.timeout(config.limits.timeoutMs),
          });
          if (!schema.ok) throw new RequestError(503, schema.error?.code ?? 'GRAPH_UNAVAILABLE');
          return send(res, 200, schema.data);
        }

        if (req.method === 'POST' && subPath === '/query') {
          const input = await body(req, 8192);
          return send(res, 202, view(start(parseDshQueryRequest(input))));
        }

        if (req.method === 'POST' && subPath === '/query/sync') {
          if (closing || active >= 2) throw new RequestError(429, 'BUSY');
          active++;
          try {
            const input = await body(req, 8192);
            const result = remember(await agent.run(parseDshQueryRequest(input), AbortSignal.timeout(config.limits.timeoutMs)));
            return send(res, 200, result);
          } finally {
            active--;
          }
        }

        if (req.method === 'POST' && subPath === '/batch') {
          if (closing || active >= 2) throw new RequestError(429, 'BUSY');
          active++;
          try {
            const input = await body(req, 65536);
            const comp = input.complexity;
            if (comp !== undefined && (typeof comp !== 'string' || !complexities.has(comp))) {
              throw new RequestError(400, 'INVALID_COMPLEXITY');
            }
            if (!Array.isArray(input.questions) || !input.questions.length || input.questions.length > MAX_BATCH_QUESTIONS) {
              throw new RequestError(400, 'INVALID_BATCH');
            }
            const results: QueryResponse[] = [];
            for (const q of input.questions) {
              const reqItem = parseDshQueryRequest({ question: q, complexity: comp });
              results.push(remember(await agent.run(reqItem, AbortSignal.timeout(config.limits.timeoutMs))));
            }
            return send(res, 200, { results });
          } finally {
            active--;
          }
        }

        if (req.method === 'GET' && subPath === '/examples') {
          const q = url.searchParams.get('q') ?? '';
          const category = url.searchParams.get('category') ?? '';
          const mode = url.searchParams.get('mode') ?? 'hybrid';
          if (category && !categories.has(category)) throw new RequestError(400, 'INVALID_CATEGORY');
          if (!['hybrid', 'semantic', 'lexical'].includes(mode)) throw new RequestError(400, 'INVALID_SEARCH_MODE');
          if (q) {
            const reply = await tools.call<{ example: unknown; score: number }[]>(
              'search_examples',
              { question: q, ...(category ? { category } : {}), mode, verifiedOnly: false },
              { sessionId: randomUUID(), limits: config.limits, signal: AbortSignal.timeout(config.limits.timeoutMs) },
            );
            if (!reply.ok) throw new RequestError(503, 'TOOL_UNAVAILABLE');
            return send(res, 200, { examples: reply.data!.map(x => x.example), matches: reply.data, mode });
          }
          const list = await tools.examples.list(AbortSignal.timeout(config.limits.timeoutMs));
          return send(res, 200, { examples: list.filter(x => !category || x.category === category), mode });
        }

        if (req.method === 'POST' && subPath === '/examples') {
          const input = parseDshExampleInput(await body(req));
          const saved = await tools.examples.upsert(input, AbortSignal.timeout(config.limits.timeoutMs));
          return send(res, 200, saved);
        }

        if (req.method === 'POST' && subPath === '/examples/verify') {
          await body(req);
          const report = await tools.examples.verify(AbortSignal.timeout(config.limits.timeoutMs));
          return send(res, 200, report);
        }

        if (req.method === 'DELETE' && /^\/examples\/[a-zA-Z0-9_-]{1,64}$/.test(subPath)) {
          const id = decodeURIComponent(subPath.split('/')[2]);
          return send(res, 200, { deleted: await tools.examples.delete(id, AbortSignal.timeout(config.limits.timeoutMs)) });
        }

        const runMatch = subPath.match(/^\/runs\/([^/]+)(?:\/(report))?$/);
        if (runMatch && req.method === 'GET') {
          const id = decodeURIComponent(runMatch[1]);
          const saved = runs.get(id);
          if (!saved) throw new RequestError(404, 'RUN_NOT_FOUND');
          if (!runMatch[2]) return send(res, 200, saved);
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': `attachment; filename="query-${saved.id.replace(/[^a-zA-Z0-9-]/g, '')}.md"`,
          });
          res.end(reportFor(saved));
          return;
        }

        const match = subPath.match(/^\/query\/([0-9a-f-]{36})(?:\/(confirm|cancel))?$/);
        const task = match && tasks.get(match[1]);
        if (!task) throw new RequestError(404, 'TASK_NOT_FOUND');
        if (!match[2] && req.method === 'GET') return send(res, 200, view(task));
        if (match[2] === 'cancel' && req.method === 'POST') {
          if (task.phase === 'running' || task.phase === 'waiting') task.abort.abort();
          await task.finished?.catch(() => undefined);
          return send(res, 200, view(task));
        }
        if (match[2] === 'confirm' && req.method === 'POST') {
          const { entityId } = await body(req, 8192);
          const selection = task.selection;
          if (!selection) throw new RequestError(409, 'NO_PENDING_SELECTION');
          if (typeof entityId !== 'string' || !selection.candidates.has(entityId)) throw new RequestError(400, 'INVALID_ENTITY');
          selection.resolve(entityId);
          return send(res, 202, view(task));
        }
        throw new RequestError(405, 'METHOD_NOT_ALLOWED');
      } catch (error) {
        if (res.destroyed || res.writableEnded) return;
        const e = error instanceof RequestError ? error : new RequestError(500, 'CODEGRAPH_REQUEST_FAILED');
        send(res, e.status, { error: { code: e.code, message: e.message } });
      }
    }

    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: apiPath, auth: 'required', handler }), 'codegraph HTTP tasks');
    ctx.on('dispose', async () => {
      closing = true;
      for (const task of tasks.values()) task.abort.abort();
      await Promise.allSettled(Array.from(tasks.values(), task => task.finished));
      await tools.close();
    });
  } catch (error) {
    await tools.close();
    throw error;
  }
}
