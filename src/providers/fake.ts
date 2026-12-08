import type {
  Provider,
  ProviderSession,
  ProviderTurn,
  SessionInit,
  Usage,
} from '../types.js';

/** A scripted reply for `fakeProvider`. */
export type FakeReply =
  | { readonly json: unknown }
  | { readonly text: string }
  | { readonly refuse: true; readonly category?: string | null }
  | { readonly truncate: string }
  | { readonly throw: Error };

/** What a fake session received, for assertions in tests. */
export interface FakeCall {
  readonly init: SessionInit;
  readonly feedback: readonly (string | undefined)[];
}

export interface FakeProvider extends Provider {
  readonly calls: readonly FakeCall[];
}

const USAGE: Usage = {
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/**
 * A provider that replays scripted replies in order, across all sessions.
 * For unit tests of code that uses docshape: no network, no API key.
 */
export function fakeProvider(
  replies: readonly FakeReply[],
  options: { model?: string; costPerCall?: number } = {},
): FakeProvider {
  const model = options.model ?? 'fake-model';
  const queue = [...replies];
  const calls: FakeCall[] = [];

  const toTurn = (reply: FakeReply): ProviderTurn => {
    if ('throw' in reply) throw reply.throw;
    if ('refuse' in reply) {
      return {
        status: 'refused',
        usage: USAGE,
        model,
        category: reply.category ?? null,
        explanation: null,
      };
    }
    if ('truncate' in reply)
      return { status: 'truncated', text: reply.truncate, usage: USAGE, model };
    const text = 'text' in reply ? reply.text : JSON.stringify(reply.json);
    return { status: 'complete', text, usage: USAGE, model };
  };

  return {
    name: 'fake',
    model,
    calls,
    startSession(init: SessionInit): ProviderSession {
      const call = { init, feedback: [] as (string | undefined)[] };
      calls.push(call);
      return {
        send(feedback?: string): Promise<ProviderTurn> {
          call.feedback.push(feedback);
          const reply = queue.shift();
          if (!reply)
            return Promise.reject(
              new Error('fakeProvider: no scripted reply left'),
            );
          try {
            return Promise.resolve(toTurn(reply));
          } catch (error) {
            return Promise.reject(error as Error);
          }
        },
      };
    },
    estimateCostUsd: (usage) =>
      options.costPerCall === undefined
        ? undefined
        : (options.costPerCall * usage.inputTokens) / USAGE.inputTokens,
  };
}
