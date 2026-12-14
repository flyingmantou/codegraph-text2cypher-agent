import { createQueryModel, type ModelUsage } from '../src/model.ts';

type Chunk =
  | { type: 'text-delta'; text: string }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; totalTokens?: number } }
  | { type: 'finish'; reason: { kind: string; failure?: { code: string } } }
  | { type: 'block-start' | 'block-end' | 'reasoning-delta' | 'tool-call-delta' };

interface ModelRequest {
  provider: string;
  model: string;
  system: string;
  messages: { role: 'user'; content: { type: 'text'; text: string }[] }[];
  signal: AbortSignal;
  maxTokens: number;
  temperature: number;
}

export interface NativeLlm {
  stream(options: ModelRequest): AsyncIterable<Chunk>;
}

/** Uses the selected dsh model adapter for course planning, generation and answers. */
export function createNativeModel(llm: NativeLlm, model: string) {
  return createQueryModel(async (system, data, signal) => {
    let text = '';
    let finish: string | undefined;
    let usage: ModelUsage = { promptTokens: 0, completionTokens: 0, complete: false };
    const failure = (code: string) => Object.assign(new Error(code), { code, usage });

    for await (const chunk of llm.stream({
      provider: 'deepseek-official',
      model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(data) }] }],
      signal,
      maxTokens: 4096,
      temperature: 0,
    })) {
      signal.throwIfAborted();
      if (chunk.type === 'text-delta') text += chunk.text;
      if (chunk.type === 'finish') finish = chunk.reason.kind;
      if (chunk.type === 'usage') {
        const u = chunk.usage;
        usage = {
          promptTokens: u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0),
          completionTokens: u.outputTokens,
          complete: u.totalTokens !== undefined,
        };
      }
    }
    signal.throwIfAborted();
    if (finish === 'max-tokens') throw failure('MODEL_TRUNCATED_OUTPUT');
    if (finish !== 'stop') throw failure('MODEL_INVALID_RESPONSE');
    if (!text.trim()) throw failure('MODEL_EMPTY_OUTPUT');
    const output = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
    let value: unknown;
    try { value = JSON.parse(output); }
    catch { throw failure('MODEL_INVALID_JSON'); }
    return { value, usage };
  }, true);
}
