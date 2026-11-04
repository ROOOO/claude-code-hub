# Downstream Changes

This index records changes still maintained on `dev` relative to the consumed
upstream baseline, including features, fixes, and compatibility adjustments.
It tracks current semantic differences, not historical changes. Keep each
change's implementation, tests, and documentation together.

## Baseline

- Consumed upstream: `ding113/claude-code-hub`, `main` at
  `0c508eaac7e1f3c3717eb6a965b466e719f92b1e` (v0.9.8).
- Upstream PR target: `ding113/claude-code-hub`, `dev`.
- Fork: `ROOOO/claude-code-hub`, local development branch `dev`.

## Current Changes

| ID | Change | Upstream PR / Status |
| --- | --- | --- |
| [FIX-001](#fix-001-exclusive-responses-websocket-upgrades) | Exclusive Responses WebSocket upgrades | — / Local |
| [FIX-002](#fix-002-connection-local-responses-continuation) | Connection-local Responses continuation | — / Local |
| [FIX-003](#fix-003-consistent-codex-websocket-session-headers) | Consistent Codex WebSocket session headers | — / Local |
| [FIX-004](#fix-004-responses-websocket-compaction-error-accounting) | Responses WebSocket compaction error accounting | Local; production errors and offline before/after replay verified |
| [FIX-005](#fix-005-bounded-large-responses-websocket-response-forwarding) | Bounded large Responses WebSocket response forwarding | — / Local |
| [FIX-006](#fix-006-bounded-responses-websocket-request-reception) | Bounded Responses WebSocket request reception | Local candidate; reception verified, original conversation pending |

## Maintenance

- Keep independently upstreamable behaviors in separate entries. Corrective changes
  and regression tests for the same behavior belong to the existing entry.
- Attribute a correction to an existing FIX only after identifying its deployed
  version, reproducing the target failure, and verifying recovery in the same
  scenario. Unit tests and deployment health alone cannot establish that result.
  Keep untriggered candidates pending and limit work to observed failures.
- Keep entry IDs stable. Do not renumber or reuse IDs after deleting an entry. Git
  and PR history retain removed entries; no historical archive is maintained here.
- Use `Local` before submitting a PR. Add its link and set `PR open` when submitted;
  if it closes without merging, return the entry to `Local` and retain the link.
- After upstream merges the change, set `Merged upstream, pending sync`. A merged PR
  or refreshed remote reference alone does not remove the downstream difference.
- Update the consumed baseline only after integrating that upstream revision.
  Compare final behavior and regression coverage, including equivalent changes
  implemented independently upstream; commit identity is not proof of equivalence,
  especially after squash or rebase.
- Once the consumed upstream baseline includes equivalent semantics, remove both
  the index row and the detailed entry. If upstream absorbs only part of a change,
  keep its ID and describe only the remaining difference, updating PR links and
  status to match that remaining work.
- Removing an entry does not mean reverting its original commits or deleting
  equivalent upstream code and regression tests.
- Update this index with related implementation, PR-state, or upstream-sync changes.
  Do not record local commit hashes: the document can be part of those commits.

## FIX-001: Exclusive Responses WebSocket upgrades

Code: [server.js](../server.js).
Tests: [server-helpers.test.ts](../src/app/v1/_lib/responses-ws/__tests__/server-helpers.test.ts),
[server-ws-upgrade-routing.test.ts](../tests/unit/server-ws-upgrade-routing.test.ts).

### Symptoms

Responses WebSocket connections can close immediately after a successful `101`
handshake. Clients report a reset without a closing handshake and reconnect.
Different worker initialization orders can produce alternating successful and
failed connections.

### Cause

CCH and Next.js can both handle the same HTTP server `upgrade` event. CCH accepts
the socket, then a Next.js listener closes it. Next.js can register that listener
after the worker's first ordinary HTTP request.

### Solution

Route `/v1/responses` upgrades exclusively to CCH before invoking ordinary
upgrade listeners. Keep normal listener dispatch for other paths, and reject
upgrades when no ordinary listener is registered. Preserve each worker's private
HTTP loopback target, payload limits, and shutdown cleanup.

## FIX-002: Connection-local Responses continuation

Code: [continuation.ts](../src/app/v1/_lib/responses-ws/continuation.ts),
[upstream-adapter.ts](../src/app/v1/_lib/responses-ws/upstream-adapter.ts),
[forwarder.ts](../src/app/v1/_lib/proxy/forwarder.ts),
[provider-selector.ts](../src/app/v1/_lib/proxy/provider-selector.ts),
[response-handler.ts](../src/app/v1/_lib/proxy/response-handler.ts),
[server.js](../server.js).
Tests: [upstream-adapter.test.ts](../src/app/v1/_lib/responses-ws/__tests__/upstream-adapter.test.ts),
[server-ws-continuation.test.ts](../tests/unit/server-ws-continuation.test.ts),
[response-handler-stream-terminal.test.ts](../tests/unit/proxy/response-handler-stream-terminal.test.ts).

### Symptoms

A client can receive `previous_response_not_found` while its WebSocket is still
open. An incremental turn can reach a new upstream connection without the prior
response's connection-local context. Remote Compaction v2 can also appear as a
successful request when its WebSocket stream ends with this error.

### Cause

Logical session affinity does not guarantee reuse of the same physical upstream
WebSocket. Route or credential changes, an upstream disconnect, a busy or evicted
retained connection, or HTTP fallback can lose connection-local state. Replaying
an incremental body on another connection cannot recover that state. The raw
response policy used by compaction also skips general response-body diagnostics.

### Solution

Bind connection-local continuations to a live upstream connection and its
Provider, endpoint, generation, and complete header fingerprint. Recheck the
binding immediately before dispatch, respect current access and availability
rules, and reject changes instead of creating a replacement connection or
retrying the incremental input over HTTP or another Provider.

Keep only the prior response's storage mode on each downstream connection and
pass it through authenticated internal metadata. The immediately preceding
local result protects the following request even when it sets `store:true`.
Exclude connection-local chains
from Replay and fake streaming; complete initial input can still use normal
routing and HTTP fallback.

When context is unavailable, return the structured `previous_response_not_found`
error and close normally after the terminal frame is acknowledged. The client
must resend the full context without the old ID; CCH never drops the ID and
retries an incomplete conversation itself. Retain a downstream connection only
when its last connection-local result came from the matching reusable upstream
WebSocket, and discard queued frames when resetting it.

Carry the exact structured WebSocket continuation failure into attempt-scoped
finalization so compaction cannot record it as a successful HTTP 200. Preserve
ordinary opaque HTTP handling and release request resources once, without
penalizing Provider health for a lost continuation context.

## FIX-003: Consistent Codex WebSocket session headers

Code: [forwarder.ts](../src/app/v1/_lib/proxy/forwarder.ts).
Tests: [proxy-forwarder.test.ts](../tests/unit/proxy/proxy-forwarder.test.ts),
[responses-ws-session-header-continuation.test.ts](../tests/unit/proxy/responses-ws-session-header-continuation.test.ts).

### Symptoms

A normal Codex WebSocket turn and a later raw compaction turn can produce
different outbound headers from the same handshake. Connection-local continuation
protection then rejects compaction because its complete header fingerprint has
changed.

### Cause

Normal session completion supplies both `session_id` and `x-session-id`, while
raw compaction skips that preprocessing. A handshake carrying only one valid
alias therefore produces inconsistent outbound headers. When both handshake
aliases are absent, normal completion can also derive both headers from a valid
body `prompt_cache_key`, while raw compaction omits them. The mismatch also exists
in the consumed upstream baseline, where it can replace the upstream connection.

### Solution

For authenticated internal Codex WebSocket requests, copy a valid outbound
session identifier into its missing header alias. Only when both outbound aliases
are absent, use a valid body `prompt_cache_key` to supply both headers. Preserve
explicitly supplied values, the request body, and the original request headers.
Do not generate identifiers or substitute logical session or connection IDs when
these sources are unavailable. Keep complete fingerprint checks for route,
credential, and other header changes. This fix can be submitted independently of
FIX-002 and FIX-004.


## FIX-004: Responses WebSocket compaction error accounting

Code: [continuation.ts](../src/app/v1/_lib/responses-ws/continuation.ts),
[upstream-adapter.ts](../src/app/v1/_lib/responses-ws/upstream-adapter.ts),
[response-handler.ts](../src/app/v1/_lib/proxy/response-handler.ts).
Tests: [continuation.test.ts](../src/app/v1/_lib/responses-ws/__tests__/continuation.test.ts),
[upstream-adapter.test.ts](../src/app/v1/_lib/responses-ws/__tests__/upstream-adapter.test.ts),
[response-handler-endpoint-circuit-isolation.test.ts](../tests/unit/proxy/response-handler-endpoint-circuit-isolation.test.ts),
[response-handler-stream-terminal.test.ts](../tests/unit/proxy/response-handler-stream-terminal.test.ts).

### Symptoms

A genuine upstream WebSocket `error` or `response.failed` event can be recorded
as a successful HTTP 200 during Remote Compaction v2, even though the client
receives the upstream error.

### Cause

Compaction's raw response policy skips general body diagnostics. The upstream
WebSocket adapter presents a streaming HTTP 200 response, so finalization needs
trusted transport metadata to distinguish an upstream terminal error from
success. This accounting defect also exists in the consumed upstream baseline;
it was not introduced by FIX-002.

### Solution

Extend [FIX-002](#fix-002-connection-local-responses-continuation)'s shared outcome
with the first genuine upstream terminal error's code and status. Raw compaction
finalization uses that result to record failure, suppress successful completion
side effects, and release request resources once. Preserve early capture of
`previous_response_not_found`, its 400/409 status, and its exemption from Provider
health penalties. Keep ordinary HTTP raw responses opaque and leave normal
response diagnostics and adapter-generated disconnect errors unchanged.

FIX-004 depends on FIX-002's trusted outcome mechanism, which is already present
on the fork's remote `dev`. It can be submitted independently of the request
reception changes. Temporary observation instrumentation is excluded from this fix.

### Verification evidence

The deployed fix handled nine genuine upstream compaction errors between
2026-11-14 09:24 and 2026-11-19 00:50 (Asia/Shanghai): eight
`websocket_connection_limit_reached` errors with status 400 and one
`upstream_websocket_lost` error with status 502. For every request, observation
logs linked the upstream error to the trusted outcome, failed finalization, and
durable commit. Database rows retained the matching error code and status with
a `retry_failed` chain entry instead of a successful attempt. Representative
request IDs are 1034076 for status 400 and 992256 for status 502.

An offline regression reconstructs these recorded error codes and statuses
using a local WebSocket server, the real upstream adapter, and the response
handler. Without this fix, both cases reproduce an incorrectly persisted HTTP
200 and `request_success`. With the fix, they persist 400/502 failures, preserve
the forwarded error events, and release resources once. The regression does
not depend on observation instrumentation. It reconstructs error events rather
than replaying retained production request bodies.

## FIX-005: Bounded large Responses WebSocket response forwarding

Code: [server.js](../server.js),
[responses-ws-output.js](../server-lib/responses-ws-output.js).
Tests: [server-ws-output.test.ts](../tests/unit/server-ws-output.test.ts),
[server-response-write-backpressure.test.ts](../tests/unit/server-response-write-backpressure.test.ts).

### Symptoms

A valid Responses request can finish upstream while the client loses its
WebSocket before receiving the terminal event. A large SSE response event triggers
`internal_sse_event_too_large`, and the client can repeatedly submit the same
conversation even when CCH has already recorded an upstream success.

### Cause

The custom server ties its internal SSE-event and JSON-response limits to a
1 MiB outbound queue budget. This is smaller than the upstream WebSocket
adapter's 8 MiB message limit. Raising only the SSE parser limit still leaves
the send queue unable to accept a legitimate large event. The internal HTTP
bridge must also stop reading when its downstream writer is under pressure.

### Solution

Bound each raw SSE event and each serialized outbound WebSocket message
independently to 8 MiB of UTF-8 bytes. The SSE budget includes its `data:` and
other framing lines but excludes the event delimiter; JSON-response wrapping
must also fit the final WebSocket message budget. Retain a separate 16 MiB
UTF-8 bound on the gross SSE buffer. Apply bounded parsing to fragmented LF
and CRLF events and preserve complete JSON payloads and terminal events.
Release consumed event data rather than retaining already-forwarded history
in the aggregation buffer.

Pause producers under send pressure and resume internal HTTP response reads
after the corresponding WebSocket send callback succeeds. Acknowledge terminal
completion only after its WebSocket send callback succeeds. Keep queued bytes
bounded and release request ownership on send errors, timeouts, client closure,
and oversized responses.

This fix is independent of FIX-004's compaction error accounting and temporary
observation hooks. Keep the FIX-005 implementation and regression tests separate
from FIX-004.

## FIX-006: Bounded Responses WebSocket request reception

Complete, reassembled UTF-8 client messages previously hit a fixed 32 MiB
receiver limit before CCH could explain the failure. Accept requests up to
100 MiB, leave a 128 MiB receiver envelope for a localized structured 413,
and close with code 1009 only after the error send callback. Rejecting a
message aborts active work and discards queued requests. The pending budget
is 128 MiB with a separate 64-message bound.

The three `CCH_RESPONSES_WS_*_MIB` reception settings in `.env.example` are read
at startup. Positive fractional MiB is supported. Invalid or oversized values
use defaults. Application limits cannot exceed 100 MiB, and receiver/queue
limits cannot exceed 128 MiB. Normalization preserves absolute <= hard <= pending.
The standalone copy step packages the five error dictionaries and translator
runtime. HTTP and deployment body limits are configured separately.

PR #1484 provides the reception configuration names and design reference.
The reception implementation and its tests can be proposed separately against
upstream `dev`. PR #1484 remains open pending a separate disposition.
[PR #1484](https://github.com/ding113/claude-code-hub/pull/1484)

Full initial requests use the existing upstream eligibility rules. A recognized
size error received as the first upstream WS event triggers HTTP fallback on the
same provider through the already merged PR #1483.
[PR #1483](https://github.com/ding113/claude-code-hub/pull/1483)

The combined regression sends a valid 33 MiB request through the client WS
receiver, internal HTTP bridge, forwarder, and actual upstream WS adapter. A local
mock upstream rejects its first WS event with 413, then completes the HTTP retry.
The test checks input integrity and delivery of `response.completed`, and cleans
up its own client connection. Existing FIX-002 continuation regressions run
separately from reception coverage.

Regression coverage covers payload configuration, multibyte and fragmented messages,
application/receiver boundaries, error acknowledgment before close, active/queued
request cleanup, and translation resources in an isolated standalone artifact.

### Verification evidence

The production review on 2026-11-05 UTC found 23 `ws_client_error` events with
`Max payload size exceeded` since 2026-10-28. A controlled 33 MiB reception probe
closed with 1009 on `claude-code-hub-fix005-release-20261028T082848Z`. On
`claude-code-hub-responses-ws-a-only-release-20261105T073907Z`, the same probe
reached JSON parsing, and a 101 MiB probe received structured 413 before close 1009.
These probes used malformed JSON and establish reception behavior.

The valid 33 MiB regression establishes the local mock upstream's WS-to-HTTP
fallback path. Successful completion of the original conversation and a real
upstream request above 32 MiB still require business verification.

The reception patch was also validated on an isolated upstream `dev` checkout
at the consumed `v0.9.8` baseline. Production build, lint, type checking, reception
coverage, and upstream fallback regressions passed using that baseline's existing
transport implementation.
