# 6. No prompt caching by default

Date: 2026-12-08 · Status: accepted

## Context

Prompt caching makes repeated prompt prefixes cheaper to read (on Claude, a cache read costs a
small fraction of the input price), but writing the cache costs more than a normal input token
(1.25x for the 5-minute cache). It pays off only when the same prefix is read again.

In docshape the prefix is the system prompt, the schema and the document. Each document is
different, and most extractions finish in one call. The prefix is reused only by a repair turn.

## Decision

docshape sets no `cache_control`. With the default `maxRepairs: 1`, caching would add the write
premium to every extraction to save on the few that need a repair.

## Consequences

- The cost of a successful first attempt is the plain input and output price.
- Users who extract several schemas from the same document, or allow many repairs, can enable
  caching in a custom provider; the provider interface doesn't prevent it.
- For large batches, the Message Batches API (half price, asynchronous) is a better saving; it is
  on the roadmap.
