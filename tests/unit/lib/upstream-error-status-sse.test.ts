import { describe, expect, it } from "vitest";
import {
  detectUpstreamErrorFromSseOrJsonText,
  inferUpstreamErrorStatusCodeFromText,
} from "@/lib/utils/upstream-error-detection";

function frame(data: unknown, event?: string): string {
  return `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`;
}

const prelude =
  frame({
    type: "response.created",
    response: { status: 401, instructions: "Resolve any conflict and avoid rate limit errors." },
  }) + frame({ type: "response.output_text.delta", delta: "HTTP/1.1 403: access denied" });

describe("SSE error status attribution", () => {
  it.each([400, 409, 429, 503])(
    "keeps explicit error status %s despite unrelated content",
    (status) => {
      const body =
        prelude +
        frame({
          type: "error",
          status,
          error: {
            type: "invalid_request_error",
            code: "websocket_connection_limit_reached",
            message: "Responses websocket connection limit reached (60 minutes).",
          },
        });

      expect(detectUpstreamErrorFromSseOrJsonText(body).isError).toBe(true);
      expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
        statusCode: status,
        matcherId: "structured_status",
      });
    }
  );

  it.each([
    { status_code: "422" },
    { error: { statusCode: " 422 " } },
    { response: { error: { code: 422 } } },
    { response: { status: 422, error: { type: "invalid_request_error" } } },
  ])("reads nested numeric statuses: %j", (fields) => {
    const body = frame({ type: "error", error: "unknown failure", ...fields });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 422,
      matcherId: "structured_status",
    });
  });

  it.each([
    { error: { type: "invalid_request_error" } },
    { error: { code: "cyber_policy" } },
    { error: { code: "context_length_exceeded" } },
    { message: "error: invalid input", code: "invalid_prompt" },
  ])("keeps structured client-error semantics: %j", (fields) => {
    expect(
      inferUpstreamErrorStatusCodeFromText(prelude + frame({ type: "error", ...fields }))
    ).toEqual({ statusCode: 400, matcherId: "structured_bad_request" });
  });

  it.each([
    [{ message: "Rate limit exceeded" }, 429, "rate_limit"],
    ["access denied", 403, "forbidden"],
    [{ message: "HTTP/1.1 409 Conflict" }, 409, "conflict"],
    [{ message: "service unavailable" }, 503, "service_unavailable"],
    [{ message: "invalid API key" }, 401, "unauthorized"],
  ])("matches only the selected error's fields: %j", (error, statusCode, matcherId) => {
    expect(inferUpstreamErrorStatusCodeFromText(prelude + frame({ type: "error", error }))).toEqual(
      {
        statusCode,
        matcherId,
      }
    );
  });

  it.each([undefined, null, 200, 600, 409.5, "409x", "unavailable"])(
    "does not infer conflict for a disconnect with invalid status %j",
    (status) => {
      const body =
        prelude +
        frame({
          type: "error",
          status,
          error: {
            code: "upstream_ws_closed_mid_stream",
            message: "upstream WebSocket closed (code=1006)",
          },
        });
      expect(inferUpstreamErrorStatusCodeFromText(body)).toBeNull();
    }
  );

  it("does not inspect unrelated fields inside an error object", () => {
    const body = frame({
      type: "error",
      error: { message: "unknown failure", details: { request: "conflict and rate limit" } },
      instructions: "Access denied",
    });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toBeNull();
  });

  it.each([
    frame({ type: "response.failed", response: { status: "failed", error: { status: 503 } } }),
    frame({ response: { status: "failed", error: { status: 503 } } }, "response.failed"),
    frame({ type: "response", object: "response", status: "failed", error: { status: 503 } }),
  ])("uses the same Responses failure detection as error classification", (errorFrame) => {
    const body = prelude + errorFrame;
    expect(detectUpstreamErrorFromSseOrJsonText(body).isError).toBe(true);
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 503,
      matcherId: "structured_status",
    });
  });

  it("handles a string error nested in response.failed", () => {
    const body = frame({ response: { error: "service unavailable" } }, "response.failed");
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 503,
      matcherId: "service_unavailable",
    });
  });

  it("finds an error after more than 64 KiB of non-error events", () => {
    const body =
      frame({ type: "response.output_text.delta", delta: "conflict ".repeat(10_000) }) +
      frame({ type: "error", status: 429, error: { message: "try later" } });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 429,
      matcherId: "structured_status",
    });
  });

  it("reads explicit status even when the error message exceeds the text-matching bound", () => {
    const body = frame({ type: "error", error: { message: "x".repeat(70_000), status: 503 } });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 503,
      matcherId: "structured_status",
    });
  });

  it("bounds keyword matching within the error fields", () => {
    const body = frame({ type: "error", error: { message: `${"x".repeat(70_000)} conflict` } });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toBeNull();
  });

  it("does not borrow a status from a later error", () => {
    const body =
      frame({ type: "error", error: { message: "unknown failure" } }) +
      frame({ type: "error", status: 409, error: { message: "conflict" } });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toBeNull();
  });

  it("preserves the first error when subsequent events disagree", () => {
    const body =
      frame({ type: "error", status: 400, error: { message: "invalid request" } }) +
      frame({ type: "error", status: 429, error: { message: "Rate limit exceeded" } });
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 400,
      matcherId: "structured_status",
    });
  });

  it.each([
    prelude + frame({ type: "response.completed", response: { status: "completed" } }),
    ": comment with conflict\n\ndata: [DONE]\n\n",
    'event: error\ndata: {"error":"conflict"\n\n',
    frame("conflict"),
    frame(["conflict"]),
  ])("does not infer a status from a stream without a detected error", (body) => {
    expect(detectUpstreamErrorFromSseOrJsonText(body).isError).toBe(false);
    expect(inferUpstreamErrorStatusCodeFromText(body)).toBeNull();
  });

  it("supports BOM, CRLF, comments, multiline data and an unterminated final event", () => {
    const body =
      '\uFEFF: conflict\r\nevent: error\r\ndata: {"status":400,\r\ndata: "error":{"message":"bad input"}}';
    expect(inferUpstreamErrorStatusCodeFromText(body)).toEqual({
      statusCode: 400,
      matcherId: "structured_status",
    });
  });
});
