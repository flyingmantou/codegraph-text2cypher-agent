/**
 * Public cross-module contracts v3.0.0.
 * Managed by Yi Zhenyu (Harness & Integration). Additive upgrades preserve v2 compatibility.
 */
export const CONTRACT_VERSION = '3.0.0';
export type GraphMode = 'fixture' | 'neo4j';
export type ModelMode = 'demo' | 'deepseek' | 'glm' | 'kimi';
export type Category = 'entity' | 'filter' | 'api' | 'downstream' | 'impact' | 'mq' | 'combined';
export type Complexity = 'simple' | 'medium' | 'hard';

export interface GraphNode {
  id: string;
  label: string;
  name: string;
  properties: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  properties?: Record<string, unknown>;
}

export interface Subgraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphSchema {
  version: string;
  source: GraphMode;
  nodeLabels: string[];
  relationshipTypes: string[];
  nodeProperties: Record<string, string[]>;
  relationshipPatterns: { from: string; type: string; to: string }[];
  notes?: string[];
}

export interface QuerySpec {
  cypher: string;
  parameters: Record<string, unknown>;
  label?: string;
  branchId?: string;
  group?: string;
}

export interface Limits {
  maxRows: number;
  maxDepth: number;
  timeoutMs: number;
  maxRepairs: number;
  maxModelCalls: number;
  maxToolCalls?: number;
}

export interface ValidationResult {
  valid: boolean;
  errors: { code: string; message: string }[];
  warnings: string[];
}

export interface ExecutionResult {
  columns: string[];
  rows: Record<string, unknown>[];
  graph: Subgraph;
  truncated: boolean;
  durationMs: number;
}

export interface GraphPort {
  getSchema(signal?: AbortSignal): Promise<GraphSchema>;
  resolveEntities(term: string, signal?: AbortSignal, expectedLabel?: string): Promise<GraphNode[]>;
  validate(spec: QuerySpec, limits: Limits, signal?: AbortSignal): Promise<ValidationResult>;
  execute(spec: QuerySpec, limits: Limits, signal?: AbortSignal): Promise<ExecutionResult>;
  close(): Promise<void>;
}

export interface GraphConfig {
  mode: GraphMode;
  uri?: string;
  user?: string;
  password?: string;
  database?: string;
  fixturePath?: string;
  graphVersion?: string;
}

/** Match strategy for an extracted entity mention during planning. */
export type EntityMatchMode = 'exact_node' | 'named_group' | 'property_filter';

/** Single entity anchor extracted by the planner (supports 0..N mentions per question). */
export interface PlannedEntity {
  mention: string;
  expectedLabel?: string;
  matchMode?: EntityMatchMode;
}

/** Four-state resolution decision produced by the Harness entity gate. */
export type EntityResolutionKind = 'unique' | 'logical_group' | 'ambiguous' | 'unmatched_fallback';

export interface ResolvedEntityGroup {
  mention: string;
  expectedLabel?: string;
  resolution: EntityResolutionKind;
  selected?: GraphNode;
  candidates: GraphNode[];
}

export interface TaskBranch {
  id: string;
  category: Exclude<Category, 'combined'>;
  purpose: string;
  group?: string;
  entityMentions?: string[];
}

export interface TaskPlan {
  category: Category;
  entityTerm: string;
  entities?: PlannedEntity[];
  branches: TaskBranch[];
}

export interface BranchOutcome {
  branchId: string;
  group?: string;
  category: Exclude<Category, 'combined'>;
  purpose: string;
  status: 'ok' | 'empty' | 'error';
  executionId?: string;
  query?: QuerySpec;
  rowCount: number;
  rows: Record<string, unknown>[];
  error?: { code: string; message: string };
}

export interface QueryRequest {
  question: string;
  entityId?: string;
  selectedEntities?: Record<string, string>;
  complexity?: Complexity;
  sessionId?: string;
}

export type QueryStatus = 'success' | 'empty' | 'needs_clarification' | 'rejected' | 'failed' | 'partial';

export interface TraceStep {
  stage: string;
  status: 'ok' | 'error' | 'skipped';
  message: string;
  durationMs: number;
}

export interface Usage {
  modelCalls: number;
  toolCalls?: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostCny: number | null;
}

export interface QueryResponse {
  id: string;
  question: string;
  status: QueryStatus;
  summary: string;
  createdAt: string;
  source: {
    graph: GraphMode;
    model: ModelMode;
    graphVersion: string;
    modelName: string;
    skillVersion?: string;
    runtime?: string;
  };
  queries: QuerySpec[];
  result: ExecutionResult;
  trace: TraceStep[];
  usage: Usage;
  examplesUsed: string[];
  candidates: GraphNode[];
  ambiguousMention?: string;
  resolvedEntities?: ResolvedEntityGroup[];
  branchOutcomes?: BranchOutcome[];
  warnings: string[];
  plan?: TaskPlan;
  evidenceIds?: string[];
  reportMarkdown?: string;
  error?: { code: string; message: string };
}

export interface QueryExample {
  id: string;
  question: string;
  category: Category;
  complexity: Complexity;
  cypher: string;
  parameters: Record<string, unknown>;
  description: string;
  verification: {
    status: 'unverified' | 'verified' | 'failed';
    graphVersion?: string;
    source?: GraphMode;
    verifiedAt?: string;
    rowCount?: number;
    error?: string;
  };
}

export type ExampleInput = Omit<QueryExample, 'verification'>;

export interface ExampleSearchResult {
  example: QueryExample;
  score: number;
}

export interface VerificationReport {
  total: number;
  verified: number;
  failed: number;
  graphVersion: string;
  source: GraphMode;
  results: { id: string; status: string; rowCount: number; error?: string }[];
}

export interface AgentConfig {
  graphMode: GraphMode;
  modelMode: ModelMode;
  modelName: string;
  apiKey?: string;
  apiBaseUrl?: string;
  inputPriceCnyPerMillion?: number;
  outputPriceCnyPerMillion?: number;
  enableRagExamples?: boolean;
  answerFromEvidence?: boolean;
}

export interface AgentPort {
  run(request: QueryRequest, signal?: AbortSignal): Promise<QueryResponse>;
  listExamples(): Promise<QueryExample[]>;
  searchExamples(query: string, category?: Category): Promise<ExampleSearchResult[]>;
  upsertExample(input: ExampleInput): Promise<QueryExample>;
  deleteExample(id: string): Promise<boolean>;
  verifyExamples(): Promise<VerificationReport>;
}

export interface SkillBundle {
  id: string;
  version: string;
  instructions: string;
  stages: string[];
  planDemo(question: string): TaskPlan;
  seedPath: string;
  courseSeedPath?: string;
  semanticLexiconPath: string;
}

export interface SemanticConcept {
  id: string;
  terms: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolContext {
  sessionId: string;
  limits: Limits;
  signal?: AbortSignal;
  selectedEntityId?: string;
}

export interface ToolReply<T = unknown> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; retryable?: boolean };
}

export interface ExecutionEvidence {
  executionId: string;
  query?: QuerySpec;
  result: ExecutionResult;
  sourceExecutionIds?: string[];
}

export interface TicketValidation extends ValidationResult {
  ticket?: string;
}

export interface ExampleRepository {
  list(signal?: AbortSignal): Promise<QueryExample[]>;
  search(question: string, category?: Category, verifiedOnly?: boolean, signal?: AbortSignal): Promise<ExampleSearchResult[]>;
  upsert(input: ExampleInput, signal?: AbortSignal): Promise<QueryExample>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
  verify(signal?: AbortSignal): Promise<VerificationReport>;
}

export interface ToolService {
  definitions: ToolDefinition[];
  fixtureTemplates: Record<Category, string>;
  examples: ExampleRepository;
  call<T = unknown>(name: string, args: Record<string, unknown>, context: ToolContext): Promise<ToolReply<T>>;
  close(): Promise<void>;
}

export interface ToolServiceConfig {
  graph: GraphConfig;
  dataDir: string;
  seedPath: string;
  courseSeedPath?: string;
  semanticLexiconPath: string;
  limits: Limits;
}
