# 1. A small provider interface; SDKs are optional

Date: 2026-12-08 · Status: accepted

## Context

docshape must work with Claude by default, but users may need another provider: a company that
already pays for OpenAI, an EU provider such as Mistral, or a local model so that documents never
leave their network. Each SDK is large and changes often. Frameworks that abstract every LLM
feature exist, but extraction needs very little of them.

## Decision

The core talks to models only through `Provider` (in `src/types.ts`):

- `startSession(init)` receives the system prompt, the document, the instructions and the Zod
  schema, and returns a session.
- `session.send(feedback?)` returns one normalised turn: `complete` (raw JSON text), `truncated` or
  `refused`, with token usage and the model that answered.
- Transport failures are thrown as `ProviderError` with a `retryable` flag.

Each provider keeps its own message history, so it can echo its previous answer in whatever form
its API needs (Claude needs the assistant content blocks unchanged, thinking included).

Providers live in separate entry points (`@eveningostudio/docshape/anthropic`, `@eveningostudio/docshape/openai`). Their SDKs
are optional peer dependencies. `extract` without a provider imports `@eveningostudio/docshape/anthropic` lazily,
so code that passes its own provider never loads `@anthropic-ai/sdk`.

## Consequences

- Validation, repairs, error types and cost reporting are written once, in the core.
- Adding a provider is one file; a custom provider (an internal gateway, a test double) is a plain
  object.
- Features that only one API has (Claude's server-side refusal fallback, OpenAI's PDF file parts)
  stay inside that provider, behind its options.
- Each provider converts the Zod schema with its SDK's own helper (`zodOutputFormat`,
  `zodResponseFormat`), which knows which JSON Schema keywords that API accepts.
