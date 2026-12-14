import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Complexity, GraphNode, QueryRequest, QueryResponse } from '../../../contracts/index.ts';
import { loadSkillBundle } from '../../skills/src/index.ts';
import { createToolService } from '../../tools/src/index.ts';
import { readConfig } from '../src/config.ts';
import { createHarness } from '../src/runner.ts';
import { createNativeModel, type NativeLlm } from './native-model.ts';

export const name = 'codegraph-runtime';
export const inject = ['llm', 'webServer'];

const apiPath = '/api/codegraph';
const runtime = 'dsh-codegraph';
const complexities = new Set(['simple', 'medium', 'hard']);

interface HostContext {
  llm: NativeLlm;
  webServer: { register(route: {
    kind: 'prefix'; path: string; auth: 'required';
    handler(req: IncomingMessage, res: ServerResponse): Promise<void>;
  }): () => void };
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

class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'JSON_REQUIRED');
  }
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += data.length;
    if (length > 8192) throw new RequestError(413, 'BODY_TOO_LARGE');
    parts.push(data);
  }
  let input: unknown;
  try { input = JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new RequestError(400, 'INVALID_JSON'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RequestError(400, 'INVALID_INPUT');
  return input as Record<string, unknown>;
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
    result: task.phase === 'done' || task.phase === 'cancelled' ? result ?? null : null,
  };
}

/** Mounts the course query service on dsh and exposes its task lifecycle over HTTP. */
export async function apply(ctx: HostContext): Promise<void> {
  const config = readConfig({ ...process.env, MODEL_MODE: process.env.MODEL_MODE ?? 'deepseek' });
  if (config.agent.modelMode === 'glm') throw new Error('The dsh course runtime supports DeepSeek and demo mode.');
  const skill = await loadSkillBundle();
  const tools = await createToolService({
    graph: config.graph, dataDir: config.dataDir, limits: config.limits,
    seedPath: skill.seedPath, semanticLexiconPath: skill.semanticLexiconPath,
  });
  const tasks = new Map<string, Task>();
  let active = 0;
  let closing = false;

  try {
    if (config.graph.mode === 'fixture') await tools.examples.verify();
    const model = config.agent.modelMode === 'deepseek' ? createNativeModel(ctx.llm, config.agent.modelName) : undefined;
    const agent = await createHarness({ tools, skill, config: config.agent, limits: config.limits, model, runtime });

    function start(request: QueryRequest): Task {
      if (closing || active >= 2) throw new RequestError(429, 'BUSY');
      while (tasks.size >= 100) {
        const finished = Array.from(tasks.values()).find(task => task.phase === 'done' || task.phase === 'cancelled');
        if (!finished) throw new RequestError(429, 'BUSY');
        tasks.delete(finished.id);
      }
      const task: Task = { id: randomUUID(), phase: 'running', abort: new AbortController() };
      tasks.set(task.id, task);
      active++;
      task.finished = agent.runSession(request, task.abort.signal, {
        id: task.id,
        progress: response => { task.snapshot = response; },
        select: (candidates, signal) => select(task, candidates, signal),
      }).then(result => { task.snapshot = result; }).finally(() => {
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
        if (req.method === 'GET' && url.pathname === apiPath + '/health') {
          const schema = await tools.call('get_schema', {}, {
            sessionId: randomUUID(), limits: config.limits, signal: AbortSignal.timeout(config.limits.timeoutMs),
          });
          return send(res, schema.ok ? 200 : 503, {
            ready: schema.ok, runtime, graphMode: config.graph.mode, modelMode: config.agent.modelMode,
            modelName: config.agent.modelName, skillVersion: skill.version,
            ...(schema.ok ? { schema: schema.data } : { error: { code: schema.error?.code ?? 'GRAPH_UNAVAILABLE' } }),
          });
        }
        if (req.method === 'POST' && url.pathname === apiPath + '/query') {
          const input = await body(req);
          const question = typeof input.question === 'string' ? input.question.trim() : '';
          if (!question || question.length > 2000) throw new RequestError(400, 'INVALID_QUESTION');
          const complexity = input.complexity;
          if (complexity !== undefined && (typeof complexity !== 'string' || !complexities.has(complexity))) throw new RequestError(400, 'INVALID_COMPLEXITY');
          return send(res, 202, view(start({ question, complexity: complexity as Complexity | undefined })));
        }

        const match = url.pathname.slice(apiPath.length).match(/^\/query\/([0-9a-f-]{36})(?:\/(confirm|cancel))?$/);
        const task = match && tasks.get(match[1]);
        if (!task) throw new RequestError(404, 'TASK_NOT_FOUND');
        if (!match[2] && req.method === 'GET') return send(res, 200, view(task));
        if (match[2] === 'cancel' && req.method === 'POST') {
          if (task.phase === 'running' || task.phase === 'waiting') task.abort.abort();
          await task.finished?.catch(() => undefined);
          return send(res, 200, view(task));
        }
        if (match[2] === 'confirm' && req.method === 'POST') {
          const { entityId } = await body(req);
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
        send(res, e.status, { error: { code: e.code } });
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
