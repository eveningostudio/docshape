# 5. Privacy: process in memory, store nothing, let users choose where data goes

Date: 2026-12-08 · Status: accepted

## Context

Invoices and receipts contain personal data (names, addresses, tax codes, IBANs, purchases). Under
the GDPR the company using docshape is the controller and the LLM provider is a processor. A
library can't make that compliant by itself, but it must not add risk, and it should make the
compliant setups easy.

## Decision

- docshape keeps documents and results in memory only. It writes nothing to disk except where the
  CLI user asks (`--out`), sends no telemetry and logs no document content. Errors carry the
  model's output (needed for review), never the document bytes.
- The provider is a choice the user makes explicitly, with three documented options:
  the Claude API directly; Claude through a cloud provider in an EU region (a Bedrock or Vertex
  client passed as `client`); or a local model through `@eveningostudio/docshape/openai` with Ollama, so documents
  never leave the user's network.
- The repository contains only fictional documents.

## Consequences

- The README explains the controller/processor roles and points to each provider's terms and
  data retention, rather than promising compliance.
- The Claude API's `inference_geo` setting offers `us` or `global`, not an EU-only option, so EU
  data residency means a cloud provider's EU region or a local model.
- Recorded test fixtures contain model outputs for fictional documents only, and a hash instead
  of the document bytes.
