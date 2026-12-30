import type { BlockId, CadratStore } from '@cadrat/core';
import { extractAgentContext } from './context.js';
import type { CadratProposalStore } from './proposal-store.js';
import type { AgentContextResult, Proposal, ProposalProvenance, ProposedBlockInput } from './types.js';

export type AiIntent = 'continue' | 'rewrite' | 'tighten' | 'expand_beat';

export interface AiCompletionRequest {
  intent: AiIntent;
  context: AgentContextResult;
  targetText?: string;
  instruction?: string;
  signal?: AiAbortSignalLike;
}

export interface AiStreamChunk {
  delta: string;
  done?: boolean;
}

export interface AiAbortSignalLike {
  readonly aborted: boolean;
  addEventListener?(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: 'abort', listener: () => void): void;
}

export interface ReadableStreamReaderLike<T> {
  read(): Promise<{ done: boolean; value?: T }>;
  cancel?(): Promise<unknown>;
}

export interface AiResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText?: string;
  text(): Promise<string>;
  readonly body: {
    getReader(): ReadableStreamReaderLike<Uint8Array>;
  } | null;
}

export type AiFetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AiAbortSignalLike;
  },
) => Promise<AiResponseLike>;

export interface CadratAiProvider {
  readonly id: string;
  readonly label: string;
  streamCompletion(request: AiCompletionRequest): AsyncIterable<AiStreamChunk>;
}

interface TextDecoderLike {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

const runtimeGlobals = globalThis as unknown as {
  fetch?: AiFetchLike;
  TextDecoder?: new () => TextDecoderLike;
  setTimeout: (cb: () => void, ms: number) => unknown;
};

function createUtf8Decoder(): TextDecoderLike {
  if (typeof runtimeGlobals.TextDecoder === 'function') {
    return new runtimeGlobals.TextDecoder();
  }
  throw new Error('TextDecoder is unavailable in this runtime.');
}

function getFetch(custom?: AiFetchLike): AiFetchLike {
  const fn = custom ?? runtimeGlobals.fetch;
  if (typeof fn !== 'function') {
    throw new Error('fetch is unavailable; provide a custom fetch implementation.');
  }
  return fn;
}

function buildSystemPrompt(intent: AiIntent): string {
  switch (intent) {
    case 'continue':
      return 'You are a literary co-author. Continue seamlessly in the same voice and language. Output only the continuation text.';
    case 'rewrite':
      return 'You are a precise fiction editor. Polish the selected passage for clarity and sensory specificity without altering canon facts. Output only the replacement text.';
    case 'tighten':
      return 'You are a concise editor. Tighten the selected passage while preserving all plot facts and character voice. Output only the replacement text.';
    case 'expand_beat':
      return 'You are a fiction writer. Expand the given scene beat into vivid prose paragraphs separated by blank lines. Output only the prose.';
  }
}

function buildUserPrompt(req: AiCompletionRequest): string {
  const parts = [`Context (Anchored Markdown):\n${req.context.anchoredMarkdown}`];
  if (req.context.shadowHints && req.context.shadowHints.length > 0) {
    parts.push(`Constraints:\n- ${req.context.shadowHints.join('\n- ')}`);
  }
  if (req.targetText) {
    parts.push(`Target passage:\n${req.targetText}`);
  }
  if (req.instruction) {
    parts.push(`Instruction:\n${req.instruction}`);
  }
  return parts.join('\n\n');
}

/**
 * Parses SSE `data:` payloads from a byte stream across arbitrary UTF-8 and frame boundaries.
 * Ignores SSE comment lines (`: ...`) and terminates cleanly on `[DONE]`.
 */
export async function* parseSseLines(
  reader: ReadableStreamReaderLike<Uint8Array>,
  signal?: AiAbortSignalLike,
): AsyncGenerator<string> {
  const decoder = createUtf8Decoder();
  let buffer = '';

  const extractFrames = (flushAll: boolean): { frames: string[]; doneToken: boolean } => {
    const frames: string[] = [];
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    if (flushAll) {
      buffer = '';
    } else {
      buffer = parts.pop() ?? '';
    }
    let doneToken = false;
    for (const part of parts) {
      const dataLines: string[] = [];
      for (const rawLine of part.split('\n')) {
        const line = rawLine.trimEnd();
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trimStart();
          if (payload === '[DONE]') {
            doneToken = true;
            break;
          }
          dataLines.push(payload);
        }
      }
      if (dataLines.length > 0) {
        frames.push(dataLines.join('\n'));
      }
      if (doneToken) break;
    }
    return { frames, doneToken };
  };

  while (true) {
    if (signal?.aborted) {
      await reader.cancel?.();
      return;
    }
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode(undefined, { stream: false });
      const { frames } = extractFrames(true);
      for (const f of frames) yield f;
      return;
    }
    if (value && value.byteLength > 0) {
      buffer += decoder.decode(value, { stream: true });
      const { frames, doneToken } = extractFrames(false);
      for (const f of frames) {
        yield f;
      }
      if (doneToken) return;
    }
  }
}

export interface OpenAICompatibleProviderOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetch?: AiFetchLike;
  label?: string;
}

export function createOpenAICompatibleProvider(
  options: OpenAICompatibleProviderOptions,
): CadratAiProvider {
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  return {
    id: `openai:${options.model}`,
    label: options.label ?? `OpenAI (${options.model})`,
    async *streamCompletion(request: AiCompletionRequest): AsyncIterable<AiStreamChunk> {
      const doFetch = getFetch(options.fetch);
      const res = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          model: options.model,
          stream: true,
          messages: [
            { role: 'system', content: buildSystemPrompt(request.intent) },
            { role: 'user', content: buildUserPrompt(request) },
          ],
        }),
        signal: request.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(
          `OpenAI-compatible request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''}): ${errBody.slice(0, 240)}`,
        );
      }
      if (!res.body) {
        throw new Error('OpenAI-compatible response missing body stream.');
      }

      const reader = res.body.getReader();
      for await (const data of parseSseLines(reader, request.signal)) {
        let parsed: { choices?: Array<{ delta?: { content?: string } }> };
        try {
          parsed = JSON.parse(data) as typeof parsed;
        } catch {
          continue;
        }
        const delta = parsed.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          yield { delta };
        }
      }
      yield { delta: '', done: true };
    },
  };
}

export interface AnthropicProviderOptions {
  baseUrl?: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  fetch?: AiFetchLike;
  label?: string;
}

export function createAnthropicProvider(options: AnthropicProviderOptions): CadratAiProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/v1/messages`;
  return {
    id: `anthropic:${options.model}`,
    label: options.label ?? `Anthropic (${options.model})`,
    async *streamCompletion(request: AiCompletionRequest): AsyncIterable<AiStreamChunk> {
      const doFetch = getFetch(options.fetch);
      const res = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': options.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: options.model,
          max_tokens: options.maxTokens ?? 1024,
          stream: true,
          system: buildSystemPrompt(request.intent),
          messages: [{ role: 'user', content: buildUserPrompt(request) }],
        }),
        signal: request.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(
          `Anthropic request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''}): ${errBody.slice(0, 240)}`,
        );
      }
      if (!res.body) {
        throw new Error('Anthropic response missing body stream.');
      }

      const reader = res.body.getReader();
      for await (const data of parseSseLines(reader, request.signal)) {
        let parsed: { type?: string; delta?: { type?: string; text?: string } };
        try {
          parsed = JSON.parse(data) as typeof parsed;
        } catch {
          continue;
        }
        if (parsed.type === 'content_block_delta' && typeof parsed.delta?.text === 'string') {
          yield { delta: parsed.delta.text };
        }
      }
      yield { delta: '', done: true };
    },
  };
}

function splitChunks(text: string, size = 4): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    out.push(text.slice(i, i + size));
  }
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => runtimeGlobals.setTimeout(resolve, ms));
}

export interface LocalDemoProviderOptions {
  chunkDelayMs?: number;
}

/**
 * Deterministic zero-key offline provider for demos, local previews, and E2E tests.
 */
export function createLocalDemoProvider(options: LocalDemoProviderOptions = {}): CadratAiProvider {
  const chunkDelayMs = options.chunkDelayMs ?? 12;
  return {
    id: 'local-demo',
    label: 'Local Demo (Offline)',
    async *streamCompletion(request: AiCompletionRequest): AsyncIterable<AiStreamChunk> {
      let text: string;
      switch (request.intent) {
        case 'continue':
          text = '檐角铜铃在寒风里轻晃一声，林渊屏息倾听着墙外渐近的脚步。';
          break;
        case 'rewrite':
          text = request.targetText
            ? `${request.targetText.trim()}（凝练润色：冷雨拍打残瓦，字字沉如铁石。）`
            : '冷雨拍打残瓦，字字沉如铁石。';
          break;
        case 'tighten': {
          const base = (request.targetText ?? '').trim();
          text = base.length > 6 ? `${base.slice(0, Math.ceil(base.length * 0.65))}。` : base || '精简定稿。';
          break;
        }
        case 'expand_beat':
          text =
            '“城南的暗桩，断了三日消息。”苏晚照垂下眼睫，指尖轻轻点过潮湿的香案。\n\n' +
            '林渊俯身察看供桌下的铁匣，铜锁旁果然留着一道北境短刃独有的斜痕。';
          break;
      }
      for (const piece of splitChunks(text, 4)) {
        if (request.signal?.aborted) return;
        if (chunkDelayMs > 0) await delay(chunkDelayMs);
        if (request.signal?.aborted) return;
        yield { delta: piece };
      }
      yield { delta: '', done: true };
    },
  };
}

export type StreamProposalOptions =
  | {
      kind: 'inline_ghost';
      targetBlockId: BlockId;
      offset: number;
      intent?: AiIntent;
      instruction?: string;
      shadowHints?: string[];
      reason: string;
      provenance?: Partial<ProposalProvenance>;
      signal?: AiAbortSignalLike;
    }
  | {
      kind: 'inline_patch';
      targetBlockId: BlockId;
      startOffset: number;
      endOffset: number;
      intent: 'rewrite' | 'tighten';
      instruction?: string;
      shadowHints?: string[];
      reason: string;
      provenance?: Partial<ProposalProvenance>;
      signal?: AiAbortSignalLike;
    }
  | {
      kind: 'block_patch';
      targetBlockId: BlockId;
      op?: 'replace' | 'insert_after';
      intent?: AiIntent;
      instruction?: string;
      shadowHints?: string[];
      reason: string;
      provenance?: Partial<ProposalProvenance>;
      signal?: AiAbortSignalLike;
    };

export interface StreamProposalResult {
  proposalId: string;
  status: 'ready' | 'conflict' | 'aborted';
  proposal: Proposal;
}

export async function streamProposalFromProvider(
  store: CadratStore,
  proposals: CadratProposalStore,
  provider: CadratAiProvider,
  options: StreamProposalOptions,
): Promise<StreamProposalResult> {
  const context = extractAgentContext(store, {
    targetBlockId: options.targetBlockId,
    shadowHints: options.shadowHints,
  });
  const block = store.getBlock(options.targetBlockId);
  const provenance: ProposalProvenance = {
    source: options.provenance?.source ?? provider.id,
    model: options.provenance?.model ?? provider.id,
    ruleId: options.provenance?.ruleId,
    promptSummary: options.provenance?.promptSummary ?? options.reason,
    citations: options.provenance?.citations,
  };

  let draft: Proposal;
  let intent: AiIntent;
  let targetText: string | undefined;

  if (options.kind === 'inline_ghost') {
    intent = options.intent ?? 'continue';
    draft = proposals.startInlineGhost({
      blockId: options.targetBlockId,
      offset: options.offset,
      reason: options.reason,
      provenance,
    });
  } else if (options.kind === 'inline_patch') {
    intent = options.intent;
    targetText = block?.text.slice(options.startOffset, options.endOffset);
    draft = proposals.startInlinePatch({
      blockId: options.targetBlockId,
      startOffset: options.startOffset,
      endOffset: options.endOffset,
      reason: options.reason,
      provenance,
    });
  } else {
    intent = options.intent ?? 'expand_beat';
    targetText = block?.text;
    draft = proposals.startBlockPatch({
      op: options.op ?? 'replace',
      targetBlockId: options.targetBlockId,
      blocks: [{ type: 'paragraph', text: '' }],
      reason: options.reason,
      provenance,
    });
  }

  let accumulated = '';
  for await (const chunk of provider.streamCompletion({
    intent,
    context,
    targetText,
    instruction: options.instruction,
    signal: options.signal,
  })) {
    if (options.signal?.aborted) {
      const rejected = proposals.reject(draft.id);
      return { proposalId: draft.id, status: 'aborted', proposal: rejected };
    }
    if (chunk.delta) {
      accumulated += chunk.delta;
      if (options.kind === 'block_patch') {
        const paragraphs: ProposedBlockInput[] = accumulated
          .split(/\n{2,}/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
          .map((text) => ({ type: 'paragraph', text }));
        proposals.updateBlockPatchBlocks(
          draft.id,
          paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph', text: accumulated }],
        );
      } else {
        proposals.appendChunk(draft.id, chunk.delta);
      }
    }
  }

  if (options.signal?.aborted) {
    const rejected = proposals.reject(draft.id);
    return { proposalId: draft.id, status: 'aborted', proposal: rejected };
  }

  const finished = proposals.finishStreaming(draft.id);
  return {
    proposalId: draft.id,
    status: finished.status === 'conflict' ? 'conflict' : 'ready',
    proposal: finished,
  };
}
