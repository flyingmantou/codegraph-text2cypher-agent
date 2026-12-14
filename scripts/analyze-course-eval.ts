import { readdir, readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Complexity } from '../contracts/index.ts';

export interface EvalGradeRecord {
  id: string;
  complexity: Complexity;
  question: string;
  decision: 'passed' | 'partial' | 'failed';
  status: string;
  executed: boolean;
  elapsedMs: number;
  modelCalls: number;
  promptTokens: number;
  completionTokens: number;
  examplesUsed: string[];
  missingExpected: string[];
  cyphers: string[];
  summary: string;
}

export interface EvalReportPayload {
  createdAt: string;
  model?: string;
  total: number;
  passed: number;
  partial: number;
  failed: number;
  courseGrade: 'A' | 'B' | 'C' | 'D';
  totalPromptTokens: number;
  totalCompletionTokens: number;
  exampleHits: number;
  grades: EvalGradeRecord[];
}

export interface TierBreakdown {
  complexity: Complexity;
  total: number;
  passed: number;
  partial: number;
  failed: number;
  passRatePct: number;
  avgElapsedMs: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  multiBranchCount: number;
}

export interface QuestionAuditDigest {
  id: string;
  complexity: Complexity;
  decision: 'passed' | 'partial' | 'failed';
  status: string;
  branchCount: number;
  modelCalls: number;
  elapsedMs: number;
  totalTokens: number;
  examplesUsed: string[];
  cyphers: string[];
  notes: string[];
}

export interface AnalyzedEvalSummary {
  sourceFile: string;
  createdAt: string;
  model: string;
  total: number;
  passed: number;
  partial: number;
  failed: number;
  passRatePct: number;
  courseGrade: 'A' | 'B' | 'C' | 'D';
  exampleHits: number;
  totalElapsedMs: number;
  avgElapsedMs: number;
  p50ElapsedMs: number;
  p95ElapsedMs: number;
  totalModelCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  tiers: Record<Complexity, TierBreakdown>;
  flaggedQuestions: QuestionAuditDigest[];
  audits: QuestionAuditDigest[];
}

function percentile(sortedValues: number[], p: number): number {
  if (!sortedValues.length) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return sortedValues[idx];
}

export function analyzeCourseEvaluationReport(report: EvalReportPayload, sourceFile = 'course-30-evaluation.json'): AnalyzedEvalSummary {
  const grades = report.grades ?? [];
  const total = grades.length || report.total || 0;
  const passed = grades.filter(g => g.decision === 'passed').length;
  const partial = grades.filter(g => g.decision === 'partial').length;
  const failed = total - passed - partial;
  const courseGrade: 'A' | 'B' | 'C' | 'D' = passed >= 27 ? 'A' : passed >= 24 ? 'B' : passed >= 20 ? 'C' : 'D';

  const latencies = grades.map(g => g.elapsedMs).sort((a, b) => a - b);
  const totalElapsedMs = latencies.reduce((s, v) => s + v, 0);
  const totalPromptTokens = grades.reduce((s, g) => s + g.promptTokens, 0);
  const totalCompletionTokens = grades.reduce((s, g) => s + g.completionTokens, 0);
  const totalModelCalls = grades.reduce((s, g) => s + g.modelCalls, 0);
  const exampleHits = grades.filter(g => (g.examplesUsed?.length ?? 0) > 0).length;

  const buildTier = (complexity: Complexity): TierBreakdown => {
    const items = grades.filter(g => g.complexity === complexity);
    const count = items.length;
    const tPassed = items.filter(g => g.decision === 'passed').length;
    const tPartial = items.filter(g => g.decision === 'partial').length;
    return {
      complexity,
      total: count,
      passed: tPassed,
      partial: tPartial,
      failed: count - tPassed - tPartial,
      passRatePct: count ? Number(((tPassed / count) * 100).toFixed(1)) : 0,
      avgElapsedMs: count ? Math.round(items.reduce((s, g) => s + g.elapsedMs, 0) / count) : 0,
      avgPromptTokens: count ? Math.round(items.reduce((s, g) => s + g.promptTokens, 0) / count) : 0,
      avgCompletionTokens: count ? Math.round(items.reduce((s, g) => s + g.completionTokens, 0) / count) : 0,
      multiBranchCount: items.filter(g => g.cyphers.length > 1).length,
    };
  };

  const audits: QuestionAuditDigest[] = grades.map(g => {
    const notes: string[] = [];
    if (g.decision !== 'passed') notes.push(`未满分(${g.decision})，缺失项：${g.missingExpected.join(', ') || '无'}`);
    if (g.complexity !== 'hard' && g.cyphers.length > 1) notes.push(`非复杂题拆出 ${g.cyphers.length} 条分支查询，建议核查是否可单分支聚合`);
    const expectedCalls = 1 + g.cyphers.length + 1; // plan + N*generate + summarize
    if (g.modelCalls > expectedCalls) notes.push(`触发了 ${g.modelCalls - expectedCalls} 次在线修复重试`);
    if (g.promptTokens >= 30000) notes.push(`Prompt Tokens 偏高(${g.promptTokens})，建议检查候选实体列表体积`);
    return {
      id: g.id,
      complexity: g.complexity,
      decision: g.decision,
      status: g.status,
      branchCount: g.cyphers.length,
      modelCalls: g.modelCalls,
      elapsedMs: g.elapsedMs,
      totalTokens: g.promptTokens + g.completionTokens,
      examplesUsed: g.examplesUsed ?? [],
      cyphers: g.cyphers ?? [],
      notes,
    };
  });

  return {
    sourceFile,
    createdAt: report.createdAt,
    model: report.model ?? 'unspecified',
    total,
    passed,
    partial,
    failed,
    passRatePct: total ? Number(((passed / total) * 100).toFixed(1)) : 0,
    courseGrade,
    exampleHits,
    totalElapsedMs,
    avgElapsedMs: total ? Math.round(totalElapsedMs / total) : 0,
    p50ElapsedMs: percentile(latencies, 50),
    p95ElapsedMs: percentile(latencies, 95),
    totalModelCalls,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens: totalPromptTokens + totalCompletionTokens,
    tiers: {
      simple: buildTier('simple'),
      medium: buildTier('medium'),
      hard: buildTier('hard'),
    },
    flaggedQuestions: audits.filter(a => a.notes.length > 0),
    audits,
  };
}

export function formatCourseEvaluationMarkdown(summary: AnalyzedEvalSummary): string {
  const lines: string[] = [
    `# 课程 30 题评测归因报告：${summary.sourceFile}`,
    '',
    `- 评测时间：${summary.createdAt}`,
    `- 模型标识：\`${summary.model}\``,
    `- 综合得分：**${summary.passed} / ${summary.total}**（通过率 ${summary.passRatePct}%，课程等级：**${summary.courseGrade}**，partial=${summary.partial}，failed=${summary.failed}）`,
    `- 示例检索命中：**${summary.exampleHits} / ${summary.total}**`,
    `- 耗时统计：总计 ${(summary.totalElapsedMs / 1000).toFixed(2)}s · 均耗 ${summary.avgElapsedMs}ms · P50 ${summary.p50ElapsedMs}ms · P95 ${summary.p95ElapsedMs}ms`,
    `- 模型调用与 Token：共 ${summary.totalModelCalls} 次调用 · Prompt ${summary.totalPromptTokens} + Completion ${summary.totalCompletionTokens} = **${summary.totalTokens}** Tokens`,
    '',
    '## 一、按难度分层统计（S / M / H）',
    '',
    '| 难度层级 | 通过 / 总数 | 通过率 | 均耗 (ms) | 平均 Prompt Tokens | 平均 Completion Tokens | 多分支题数 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  ];

  for (const key of ['simple', 'medium', 'hard'] as const) {
    const t = summary.tiers[key];
    lines.push(
      `| ${key.toUpperCase()} | ${t.passed} / ${t.total} | ${t.passRatePct}% | ${t.avgElapsedMs} | ${t.avgPromptTokens} | ${t.avgCompletionTokens} | ${t.multiBranchCount} |`,
    );
  }

  lines.push('', '## 二、需关注或可优化题目诊断', '');
  if (!summary.flaggedQuestions.length) {
    lines.push('- 全部 30 题均一次生成通过，无多分支异常或高 Token 告警。');
  } else {
    for (const item of summary.flaggedQuestions) {
      lines.push(`- **${item.id}** (${item.complexity}, ${item.decision}, ${item.elapsedMs}ms, calls=${item.modelCalls})：${item.notes.join('；')}`);
    }
  }

  lines.push('', '## 三、逐题 Cypher 核查摘要', '');
  for (const item of summary.audits) {
    const cypherOneLine = item.cyphers.map((c, idx) => (item.cyphers.length > 1 ? `[B${idx + 1}] ${c}` : c)).join(' | ');
    lines.push(
      `- **${item.id}** [${item.decision.toUpperCase()} · ${item.elapsedMs}ms · calls=${item.modelCalls} · examples=${item.examplesUsed.join(',') || 'none'}]：\`${cypherOneLine}\``,
    );
  }
  return lines.join('\n');
}

async function resolveEvalFiles(args: string[]): Promise<string[]> {
  const fileArgs = args.filter(a => !a.startsWith('--'));
  if (fileArgs.length > 0) return fileArgs.map(p => resolve(process.cwd(), p));
  const runtimeDir = resolve(process.cwd(), '.runtime');
  let entries: string[] = [];
  try {
    entries = await readdir(runtimeDir);
  } catch {
    throw new Error('未找到 .runtime 目录，请先执行 npm run evaluate:course 生成评测报告');
  }
  const matched = entries
    .filter(name => /^course-30-evaluation.*\.json$/i.test(name))
    .sort()
    .map(name => resolve(runtimeDir, name));
  if (!matched.length) {
    throw new Error('.runtime 目录下不存在 course-30-evaluation*.json 报告文件');
  }
  return matched;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  resolveEvalFiles(args)
    .then(async paths => {
      const summaries: AnalyzedEvalSummary[] = [];
      for (const filePath of paths) {
        const raw = JSON.parse(await readFile(filePath, 'utf8')) as EvalReportPayload;
        summaries.push(analyzeCourseEvaluationReport(raw, basename(filePath)));
      }
      if (asJson) {
        console.log(JSON.stringify(summaries.length === 1 ? summaries[0] : summaries, null, 2));
      } else {
        console.log(summaries.map(formatCourseEvaluationMarkdown).join('\n\n'));
      }
    })
    .catch(err => {
      console.error('Course evaluation analysis failed:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
