# Public conversation-history pagination contract

Status: implementation contract for Phase 05B.1. Public entrypoint is the Platform API Gateway. The Gateway remains the only public path to AI Platform Memory.

## Compatibility

Both list routes remain the same. A request without the new pagination parameters keeps its current envelope and behavior: 20 conversations ordered by `updatedAt` descending, and 50 messages ordered by `sequenceNumber` ascending. Existing `total`, `hasMore`, message/conversation fields and error envelopes are retained. Public message items add a bounded `tokenEstimate` and a sanitized `metadata` projection; the existing response fields and ordering remain unchanged. Page continuation metadata is added only when pagination is explicitly requested. No contract-version change is needed.

Pagination is opt-in: conversations use `limit` and/or `cursor`; messages use `latest=true` with optional `beforeSequence` and `limit`. Unsupported, duplicated, empty, malformed, conflicting, or out-of-range pagination values return the Gateway `400 VALIDATION_FAILED` envelope (downstream Memory validation retains its existing `INVALID_REQUEST` error). There are no client-controlled tenant or user query parameters. Authenticated identity is always derived from the Gateway token and propagated in trusted internal headers.

## Conversation pages

`GET /api/v1/ai/conversations?limit=20[&cursor=<cursor>]`

- `limit`: positive base-10 integer, 1–100; default 20 when pagination is active.
- `cursor`: unpadded base64url JSON cursor, maximum decoded size 256 bytes. Version 1 payload is `{ "v": 1, "kind": "conversations", "updatedAt": "<UTC timestamp with microsecond precision>", "id": "<conversation id>" }`.
- Order: `updatedAt DESC, id DESC`. Cursor is exclusive: only rows with `(updated_at,id) < (cursor.updatedAt,cursor.id)` are eligible.
- Default status filtering continues to exclude soft-deleted conversations. Ownership and tenant predicates are applied before cursor filtering.
- When pagination is active, existing `total` and `hasMore` remain, with additive `page: { limit, nextCursor }`. `nextCursor` is null when exhausted. Otherwise it identifies the last returned row.

Example: `GET /api/v1/ai/conversations?limit=20&cursor=eyJ2IjoxLCJraW5kIjoiY29udmVyc2F0aW9ucyIsInVwZGF0ZWRBdCI6IjIwMjYtMTEtMjhUMTI6MDA6MDAuMTIzNDU2WiIsImlkIjoiY29udl8wMSJ9`

```json
{
  "success": true,
  "data": {
    "conversations": [
      { "id": "conv_01", "title": "Example", "updatedAt": "2026-11-28T12:00:00.123Z" }
    ],
    "total": 27,
    "hasMore": true,
    "page": {
      "limit": 20,
      "nextCursor": "eyJ2IjoxLCJraW5kIjoiY29udmVyc2F0aW9ucyIsInVwZGF0ZWRBdCI6IjIwMjYtMTEtMjhUMTI6MDA6MDAuMTIzNDU2WiIsImlkIjoiY29udl8wMSJ9"
    }
  }
}
```

The cursor is an ordering boundary, not an authorization token. It is validated again by Memory; every page independently applies authenticated tenant and user ownership. A cursor copied from another resource fails its `kind` check. A structurally valid cursor never grants access to another user's data.

## Message pages

Latest page: `GET /api/v1/ai/conversations/{conversationId}/messages?latest=true[&limit=50]`

Earlier page: `GET /api/v1/ai/conversations/{conversationId}/messages?latest=true&beforeSequence=101[&limit=50]`

- `limit`: positive base-10 integer, 1–100; default 50 when pagination is active.
- `latest`: only the literal `true`; explicitly selects latest-first pagination. It is required on the public route and may be combined with `beforeSequence` on earlier pages. `beforeSequence` without `latest=true` remains an internal Memory legacy query and is not accepted by the public Gateway.
- `beforeSequence`: positive base-10 safe integer; an exclusive sequence boundary returned from the previous page.
- Results are returned in `sequenceNumber ASC` order for direct chronological display. The database selects page candidates in descending sequence order, then the bounded page is reversed.
- Message rows retain the existing public identifiers/content fields and add `tokenEstimate` only when it is a safe integer in the range 0–10,000,000. The public `name` is null for assistant/tool messages and is included only for a bounded user-authored name. `metadata` is an explicit allowlist: bounded opaque `completionId`, a canonical `oicunt.model.*` ID, and a known `finishReason`. Provider IDs/names, request IDs, credentials, reasoning, usage/cost/latency data, tenant fields, nested metadata, and unknown keys are omitted. Internal tenant identifiers are not exposed.
- `hasMore` means older rows exist before the returned page. `page: { limit, nextBeforeSequence }` is additive in paginated mode. The next boundary is the actual first returned sequence, or null when exhausted; it is not computed by subtracting one, so sequence gaps are supported.
- A conversation with no messages returns an empty page, `hasMore: false`, and null continuation. Existing conversation ownership checks run before message retrieval.

Example: `GET /api/v1/ai/conversations/conv_01/messages?latest=true&limit=50`

```json
{
  "success": true,
  "data": {
    "messages": [
      {
        "id": "msg_101",
        "turnId": "turn_8",
        "sequenceNumber": 101,
        "role": "assistant",
        "content": "Done"
      }
    ],
    "hasMore": true,
    "page": { "limit": 50, "nextBeforeSequence": 101 }
  }
}
```

If a page has `hasMore: true` but contains no rows, no continuation is issued and the response is treated as exhausted; this protects against malformed/non-progressing cursors. Message sequence numbers are unique per conversation but may have gaps. Exclusive boundaries avoid duplicates, and inserts with newer sequence numbers do not move the earlier-page boundary. Page completeness describes that query result only; absence from one page does not prove a turn was not persisted.

## Error and security behavior

Conversation path IDs must decode to 1–64 ASCII letters, digits, `_` or `-`. Malformed IDs, invalid cursor syntax/version/kind/timestamp, duplicate pagination keys, unknown query keys on these list routes, conflicting message parameters, and limits outside 1–100 use the Gateway `400 VALIDATION_FAILED` envelope. Authentication failures retain existing `401` behavior. Cross-tenant or non-owned conversation access retains the existing not-found/forbidden normalization and reveals no message contents. Internal services ignore client-supplied identity query fields; only Gateway-authenticated identity is forwarded.

Gateway and Orchestrator normalize and forward only the allowlisted pagination fields. They preserve request ID, correlation ID, deadline, abort signal, tenant, user, actor, and internal service authentication. Cursors are not signed: tampering can change a page boundary, but cannot bypass per-request identity/resource authorization.

## Consistency and reconciliation

Message sequence cursors are stable under later appends: a later insert has a larger sequence and cannot shift rows before an exclusive `beforeSequence` boundary. Deletes can shorten later pages. Do not infer that sequence values are contiguous.

Conversation pages use a deterministic `(updated_at,id)` keyset order, not a snapshot. An update or pin operation can move a row across an already-issued cursor: clients should deduplicate by conversation ID and refresh the first page after mutations. A concurrent delete can remove a row from a later page; a newly created or updated row may appear in the first page and be absent from a continuation. `total` is a count at query time, not a snapshot-wide promise. No snapshot-consistency guarantee is made.

Message IDs, turn IDs, sequence values, roles, content, and metadata remain authoritative persistence identifiers. Current completion persistence does not expose a guaranteed client correlation ID linking an ambiguous SSE disconnect to a committed message. This contract improves retrieval of recent persisted turns but does not resolve that correlation gap. Client cancellation does not guarantee provider cancellation, zero usage, or rollback.

## Deployment and rollback

Roll out Memory, AI Orchestrator, Platform Gateway, then BILLY. Older clients omit pagination fields and keep the old shape/order with all versions. Mixed backend versions in this order are safe; a new Gateway against old Orchestrator/Memory must not enable the new query until downstream support is confirmed. No database migration is expected: existing sequence uniqueness and conversation indexes support bounded keyset queries. If an additional composite index is required by query-plan evidence, deploy that additive index before enabling pagination. Rolling back a backend after BILLY adopts pagination makes paginated calls unavailable; BILLY must retain legacy fallback or rollout must be reversed in dependency order. No public contract version bump is required because the change is opt-in and additive.
