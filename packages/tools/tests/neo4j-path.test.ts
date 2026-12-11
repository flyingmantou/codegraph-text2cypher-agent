import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ExecutionEvidence, Subgraph, TicketValidation } from '../../../contracts/index.ts';
import { createNeo4jAdapter } from '../src/graph/neo4j.ts';
import { createToolService } from '../src/index.ts';
import { limits } from './helpers.ts';

const graphConfig = { mode: 'neo4j', uri: 'bolt://localhost:7687', user: 'mock', password: 'mock' } as const;
const query = {
  cypher: 'MATCH p=(a)-[:CALLS*0..4]-(b) RETURN p LIMIT $limit',
  parameters: { limit: 10 },
};

function node(elementId: string) {
  return { elementId, labels: ['Method'], properties: { name: elementId } };
}

function calls(start: ReturnType<typeof node>, end: ReturnType<typeof node>) {
  return {
    start,
    end,
    relationship: {
      elementId: `${start.elementId}->${end.elementId}`,
      startNodeElementId: start.elementId,
      endNodeElementId: end.elementId,
      type: 'CALLS',
      properties: {},
    },
  };
}

type Segment = ReturnType<typeof calls>;
type Path = { start?: Segment['start']; end?: Segment['end']; segments: Segment[] };

const a = node('A');
const b = node('B');
const c = node('C');
const d = node('D');
const ab = calls(a, b);
const bc = calls(b, c);
const twoHop = { start: a, end: c, segments: [ab, bc] };

function record(values: Record<string, unknown>) {
  return { keys: Object.keys(values), get: (key: string) => values[key] };
}

function createMockDriver(paths: Path[]) {
  async function run(cypher: string) {
    if (cypher.startsWith('CALL db.relationshipTypes()')) return { records: [record({ relationshipType: 'CALLS' })] };
    if (cypher.startsWith('EXPLAIN ')) return { records: [], summary: { queryType: 'r' } };
    if (cypher.startsWith('MATCH p=')) return { records: paths.map(p => record({ p })) };
    return { records: [] };
  }

  return {
    session: () => ({
      executeRead: <T>(work: (transaction: { run: typeof run }) => Promise<T>) => work({ run }),
      close: async () => {},
    }),
    close: async () => {},
  };
}

const mockNeo4j = {
  auth: { basic: () => ({}) },
  session: { READ: 'READ' },
  driver: () => createMockDriver([]),
  int: (value: number) => value,
  isInt: () => false,
};

// Serve the optional driver import from this test module without a database or an installed driver.
export default mockNeo4j;

function mockDriver(t: TestContext, paths: Path[]) {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'neo4j-driver') return { url: import.meta.url, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  t.mock.method(mockNeo4j, 'driver', () => createMockDriver(paths));
}

async function executePaths(t: TestContext, ...paths: Path[]) {
  mockDriver(t, paths);
  const graph = await createNeo4jAdapter(graphConfig);
  t.after(() => graph.close());
  return graph.execute(query, limits);
}

function assertPath(path: unknown, nodeIds: string[], edgeEndpoints: string[][]) {
  const { nodes, edges } = path as Subgraph;
  assert.deepEqual(nodes.map(node => node.id), nodeIds);
  assert.deepEqual(edges.map(edge => [edge.source, edge.target]), edgeEndpoints);
}

test('Neo4j preserves node and edge order in a two-hop path', async t => {
  const result = await executePaths(t, twoHop);
  assertPath(result.rows[0].p, ['A', 'B', 'C'], [['A', 'B'], ['B', 'C']]);
  assertPath(result.graph, ['A', 'B', 'C'], [['A', 'B'], ['B', 'C']]);
});

test('Neo4j preserves node and edge order in a three-hop path', async t => {
  const result = await executePaths(t, { start: a, end: d, segments: [ab, bc, calls(c, d)] });
  assertPath(result.rows[0].p, ['A', 'B', 'C', 'D'], [['A', 'B'], ['B', 'C'], ['C', 'D']]);
});

test('Neo4j preserves reverse traversal order and original relationship directions', async t => {
  const result = await executePaths(t, {
    start: c,
    end: a,
    segments: [
      { start: c, end: b, relationship: bc.relationship },
      { start: b, end: a, relationship: ab.relationship },
    ],
  });
  assertPath(result.rows[0].p, ['C', 'B', 'A'], [['B', 'C'], ['A', 'B']]);
});

test('Neo4j preserves repeated path nodes and deduplicates the subgraph across rows', async t => {
  const ba = calls(b, a);
  const result = await executePaths(t,
    { start: a, end: a, segments: [ab, ba] },
    { start: b, end: b, segments: [ba, ab] },
  );
  assertPath(result.rows[0].p, ['A', 'B', 'A'], [['A', 'B'], ['B', 'A']]);
  assertPath(result.rows[1].p, ['B', 'A', 'B'], [['B', 'A'], ['A', 'B']]);
  assertPath(result.graph, ['A', 'B'], [['A', 'B'], ['B', 'A']]);
  assert.deepEqual(result.graph.edges.map(edge => edge.id), ['A->B', 'B->A']);
});

test('Neo4j returns only the start node for zero-hop paths and handles an absent start', async t => {
  const result = await executePaths(t, { start: a, end: a, segments: [] }, { segments: [] });
  assertPath(result.rows[0].p, ['A'], []);
  assertPath(result.rows[1].p, [], []);
});

test('Markdown export preserves the Neo4j path traversal order', async t => {
  mockDriver(t, [twoHop]);
  const dataDir = await mkdtemp(join(tmpdir(), 'codegraph-neo4j-path-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const seedPath = join(dataDir, 'seed.json');
  const semanticLexiconPath = join(dataDir, 'concepts.json');
  await Promise.all([writeFile(seedPath, '[]'), writeFile(semanticLexiconPath, '{"concepts":[]}')]);
  const tools = await createToolService({ graph: graphConfig, dataDir, seedPath, semanticLexiconPath, limits });
  t.after(() => tools.close());

  const context = { sessionId: 'neo4j-path-report', limits };
  const checked = await tools.call<TicketValidation>('validate_query', { query }, context);
  assert.ok(checked.data?.ticket, JSON.stringify(checked));
  const executed = await tools.call<ExecutionEvidence>('execute_query', { ticket: checked.data.ticket }, context);
  assert.ok(executed.data, JSON.stringify(executed));
  const report = await tools.call<{ markdown: string }>('export_report', {
    question: 'What is the two-hop call path?',
    executionIds: [executed.data.executionId],
  }, context);
  assert.ok(report.data, JSON.stringify(report));

  const rowsJson = report.data.markdown.match(/```json\n(\[[\s\S]*?\])\n```/)?.[1];
  assert.ok(rowsJson, 'expected a JSON result table in the report');
  const [row] = JSON.parse(rowsJson) as { p: Subgraph }[];
  assertPath(row.p, ['A', 'B', 'C'], [['A', 'B'], ['B', 'C']]);
});
