import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const workdir = await mkdtemp(join(tmpdir(), 'codegraph-dsh-'));
const live = process.env.CODEGRAPH_LIVE === '1';
const graph = process.env.CODEGRAPH_TEST_GRAPH ?? 'fixture';
const child = spawn('bash', ['packages/harness/dsh/start.sh'], {
  env: { ...process.env, CODEGRAPH_PORT: '0', DATA_DIR: join(workdir, 'data'),
    DSH_HOME: join(workdir, 'home'), CODEGRAPH_DSH_HOME: join(workdir, 'home'),
    GRAPH_MODE: graph, MODEL_MODE: live ? 'deepseek' : 'demo' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let bootOutput = '';
child.stdout.on('data', chunk => { bootOutput += chunk; });
child.stderr.on('data', chunk => { bootOutput += chunk; });
const signal = AbortSignal.timeout(150000);
let exitCode;
const exited = new Promise(resolve => child.once('exit', code => { exitCode = code; resolve(); }));

try {
  let entry;
  while (!entry) {
    if (exitCode !== undefined) throw Error('dsh startup failed: ' + bootOutput.replace(/token=[^\s]+/g, 'token=…'));
    const url = bootOutput.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0];
    if (url) entry = new URL(url);
    else await delay(75, null, { signal });
  }
  const boot = await fetch(entry, { redirect: 'manual', signal });
  const cookie = boot.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
  assert.ok(cookie, 'dsh owner session cookie');
  const endpoint = new URL('/api/codegraph/', entry);
  async function api(path, { input, method = input === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const res = await fetch(new URL(path, endpoint), {
      method, signal, headers: { Cookie: cookie, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    const json = await res.json();
    assert.equal(res.status, status, JSON.stringify(json));
    return json;
  }
  async function waitFor(id, ...phases) {
    while (true) {
      const task = await api('query/' + id);
      if (phases.includes(task.phase)) return task;
      await delay(75, null, { signal });
    }
  }
  const health = await api('health');
  assert.equal(health.runtime, 'dsh-codegraph');
  assert.equal(health.schema.source, graph);
  const start = question => api('query', { input: { question }, status: 202 });
  const initial = await start('getAllFood 方法调用了哪些下游服务？');
  const result = (await waitFor(initial.id, 'done')).result;
  assert.equal(result.id, initial.id);
  assert.equal(result.source.runtime, 'dsh-codegraph');
  assert.equal(result.status, 'success', JSON.stringify({ trace: result.trace, error: result.error, warnings: result.warnings }));
  assert.ok(result.evidenceIds?.length);
  assert.ok(result.result.graph.edges.length);
  const traceOrder = ['schema', 'plan', 'entities', 'examples', 'generate', 'validate', 'execute', 'merge', 'report'];
  let previous = -1;
  for (const stage of traceOrder) {
    const index = result.trace.findIndex(step => step.stage === stage && step.status === 'ok');
    assert.ok(index > previous, 'completed stage order: ' + stage);
    previous = index;
  }
  if (live) {
    if (graph === 'fixture') {
      const expected = ['ts-food-service', 'ts-foodmap-service', 'ts-order-service'];
      const names = (result.summary.match(/ts-[a-z-]+-service/g) ?? []);
      assert.deepEqual([...new Set(names)].sort(), expected);
    }
    assert.ok(result.trace.some(step => step.stage === 'answer' && step.status === 'ok'));
    assert.ok(result.usage.modelCalls >= 3);
    console.log(JSON.stringify({ question: result.question, source: result.source, rows: result.result.rows.length,
      edges: result.result.graph.edges.length, modelCalls: result.usage.modelCalls, answer: result.summary }));
    const next = await start('列出所有微服务');
    const list = (await waitFor(next.id, 'done')).result;
    assert.equal(list.plan?.category, 'filter', JSON.stringify({ error: list.error, plan: list.plan }));
    assert.equal(list.status, 'success', JSON.stringify({ trace: list.trace, error: list.error, plan: list.plan, queries: list.queries }));
    assert.ok(list.trace.some(step => step.stage === 'answer' && step.status === 'ok'));
    assert.equal(list.trace.some(step => step.stage === 'resolve_entities'), false);
    console.log(JSON.stringify({ question: list.question, rows: list.result.rows.length, modelCalls: list.usage.modelCalls }));
  } else {
    const same = await start('查询 getOrder 方法');
    const waiting = await waitFor(same.id, 'waiting', 'done');
    assert.equal(waiting.phase, 'waiting');
    assert.equal(waiting.candidates.length, 2);
    await api('query/' + same.id + '/confirm', { input: { entityId: 'method:getAllFood' }, status: 400 });
    await api('query/' + same.id + '/confirm', { input: { entityId: waiting.candidates[0].id }, status: 202 });
    const done = (await waitFor(same.id, 'done')).result;
    assert.equal(done.status, 'success');
    assert.equal(done.id, same.id);
    assert.equal(done.trace.filter(step => step.stage === 'plan').length, 1);

    const stop = await start('查询 getOrder 方法');
    assert.equal((await waitFor(stop.id, 'waiting', 'done')).phase, 'waiting');
    const cancelled = await api('query/' + stop.id + '/cancel', { method: 'POST' });
    assert.equal(cancelled.phase, 'cancelled');
    assert.equal(cancelled.result.queries.length, 0);
    console.log('dsh native host: fixture query, same-session clarification and cancellation passed.');
  }
} finally {
  child.kill('SIGTERM');
  await Promise.race([exited, delay(3000, null, { ref: false })]);
  if (exitCode === undefined) child.kill('SIGKILL');
  await exited;
  await rm(workdir, { recursive: true, force: true });
}
