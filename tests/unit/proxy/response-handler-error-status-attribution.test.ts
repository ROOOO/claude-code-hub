import { Context } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProxyResponseHandler } from "@/app/v1/_lib/proxy/response-handler";
import { ProxySession, type MessageContext } from "@/app/v1/_lib/proxy/session";
import { setDeferredStreamingFinalization } from "@/app/v1/_lib/proxy/stream-finalization";
import type { Key } from "@/types/key";
import type { Provider } from "@/types/provider";
import type { User } from "@/types/user";

type CommitOptions = { onCommitted?: (details: object) => void | Promise<void> };
const mocks = vi.hoisted(() => ({
  tasks: [] as Promise<void>[],
  durable: vi.fn<(id: number, details: object, options?: CommitOptions) => Promise<boolean>>(),
  failure: vi.fn(async () => {}),
  success: vi.fn(async () => {}),
}));

vi.mock("@/app/v1/_lib/proxy/response-fixer", () => ({
  ResponseFixer: { process: async (_session: ProxySession, response: Response) => response },
}));
vi.mock("@/lib/async-task-manager", () => ({
  AsyncTaskManager: {
    register: (_id: string, factory: (signal: AbortSignal) => Promise<void>) => {
      const controller = new AbortController();
      mocks.tasks.push(Promise.resolve().then(() => factory(controller.signal)));
      return controller;
    },
    touch: vi.fn(() => true),
  },
}));
vi.mock("@/lib/config/system-settings-cache", () => ({
  getCachedSystemSettings: vi.fn(async () => ({ billNonSuccessfulRequests: false })),
}));
vi.mock("@/lib/circuit-breaker", () => ({
  recordFailure: mocks.failure,
  recordSuccess: mocks.success,
}));
vi.mock("@/lib/langfuse/emit-proxy-trace", () => ({ emitProxyLangfuseTrace: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), trace: vi.fn(), warn: vi.fn() },
}));
vi.mock("@/lib/proxy-status-tracker", () => ({
  ProxyStatusTracker: { getInstance: () => ({ endRequest: vi.fn() }) },
}));
vi.mock("@/repository/message", () => ({
  addMessageRequestHedgeLoserCost: vi.fn(),
  updateMessageRequestCostWithBreakdown: vi.fn(),
  updateMessageRequestDetails: vi.fn(),
  updateMessageRequestDetailsDurably: mocks.durable,
  updateMessageRequestDetailsIfUnfinalized: vi.fn(async () => false),
  updateMessageRequestDuration: vi.fn(),
  updateMessageRequestWinnerCost: vi.fn(),
}));

const CREATED_AT = new Date(0);
const USER = {
  createdAt: CREATED_AT,
  dailyQuota: null,
  dailyResetMode: "fixed",
  dailyResetTime: "00:00",
  description: "stream test user",
  id: 21,
  isEnabled: true,
  limit5hResetMode: "fixed",
  name: "stream-user",
  providerGroup: null,
  role: "user",
  rpm: null,
  updatedAt: CREATED_AT,
} satisfies User;
const KEY = {
  cacheTtlPreference: null,
  canLoginWebUi: false,
  createdAt: CREATED_AT,
  dailyResetMode: "fixed",
  dailyResetTime: "00:00",
  id: 22,
  isEnabled: true,
  key: "sk-stream",
  limit5hResetMode: "fixed",
  limit5hUsd: null,
  limitConcurrentSessions: 0,
  limitDailyUsd: null,
  limitMonthlyUsd: null,
  limitWeeklyUsd: null,
  name: "stream-key",
  providerGroup: null,
  updatedAt: CREATED_AT,
  userId: USER.id,
} satisfies Key;
const MESSAGE = {
  apiKey: KEY.key,
  createdAt: CREATED_AT,
  id: 51,
  key: KEY,
  user: USER,
} satisfies MessageContext;

function createProvider(): Provider {
  return {
    activeTimeEnd: null,
    activeTimeStart: null,
    allowedClients: [],
    allowedModels: null,
    anthropicAdaptiveThinking: null,
    anthropicMaxTokensPreference: null,
    anthropicThinkingBudgetPreference: null,
    blockedClients: [],
    cacheTtlPreference: null,
    cc: 0,
    circuitBreakerFailureThreshold: 5,
    circuitBreakerHalfOpenSuccessThreshold: 2,
    circuitBreakerOpenDuration: 1_800_000,
    codexImageGenerationPreference: null,
    codexParallelToolCallsPreference: null,
    codexReasoningEffortPreference: null,
    codexReasoningSummaryPreference: null,
    codexServiceTierPreference: null,
    codexTextVerbosityPreference: null,
    context1mPreference: null,
    costMultiplier: 1,
    createdAt: CREATED_AT,
    customHeaders: null,
    dailyResetMode: "fixed",
    dailyResetTime: "00:00",
    disableSessionReuse: false,
    faviconUrl: null,
    firstByteTimeoutStreamingMs: 0,
    geminiGoogleSearchPreference: null,
    groupPriorities: null,
    groupTag: null,
    id: 8,
    isEnabled: true,
    key: "provider-key",
    limit5hResetMode: "fixed",
    limit5hUsd: null,
    limitConcurrentSessions: 0,
    limitDailyUsd: null,
    limitMonthlyUsd: null,
    limitTotalUsd: null,
    limitWeeklyUsd: null,
    maxRetryAttempts: null,
    mcpPassthroughType: "none",
    mcpPassthroughUrl: null,
    modelRedirects: null,
    name: "stream-terminal-provider",
    preserveClientIp: false,
    priority: 1,
    providerType: "claude",
    providerVendorId: null,
    proxyFallbackToDirect: false,
    proxyUrl: null,
    requestTimeoutNonStreamingMs: 0,
    rpd: 0,
    rpm: 0,
    streamingIdleTimeoutMs: 0,
    swapCacheTtlBilling: false,
    totalCostResetAt: null,
    tpm: 0,
    updatedAt: CREATED_AT,
    url: "https://provider.test",
    websiteUrl: null,
    weight: 1,
  } satisfies Provider;
}

function frame(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

async function createSession(): Promise<ProxySession> {
  const request = new Request("https://hub.test/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "codex-test", input: [], stream: true }),
  });
  const session = await ProxySession.fromContext(new Context(request));
  const provider = { ...createProvider(), providerType: "codex" as const };
  session.setProvider(provider);
  session.setMessageContext(MESSAGE);
  session.originalFormat = "response";
  setDeferredStreamingFinalization(session, {
    providerId: provider.id,
    providerName: provider.name,
    providerPriority: provider.priority,
    attemptNumber: 1,
    totalProvidersAttempted: 1,
    isFirstAttempt: true,
    isFailoverSuccess: false,
    endpointId: null,
    endpointUrl: provider.url,
    upstreamStatusCode: 200,
    bindingIntent: "none",
  });
  return session;
}

async function settleTasks(): Promise<void> {
  while (mocks.tasks.length) await Promise.all(mocks.tasks.splice(0));
}

describe("stream error status attribution and persistence", () => {
  beforeEach(() => {
    mocks.tasks.length = 0;
    mocks.durable.mockImplementation(async (_id, details, options) => {
      await options?.onCommitted?.(details);
      return true;
    });
  });

  it.each([
    {
      label: "the 60-minute connection limit",
      error: {
        type: "error",
        status: 400,
        error: {
          code: "websocket_connection_limit_reached",
          type: "invalid_request_error",
          message: "Responses websocket connection limit reached (60 minutes).",
        },
      },
      expectedStatus: 400,
    },
    {
      label: "an abnormal close without a status",
      error: {
        type: "error",
        error: {
          code: "upstream_ws_closed_mid_stream",
          message: "upstream WebSocket closed (code=1006)",
        },
      },
      expectedStatus: 502,
    },
    {
      label: "a genuine conflict",
      error: { type: "error", status: 409, error: { message: "operation conflict" } },
      expectedStatus: 409,
    },
    {
      label: "a failed Responses event",
      error: {
        type: "response.failed",
        response: { status: "failed", error: { status_code: 503, message: "overloaded" } },
      },
      expectedStatus: 503,
    },
    {
      label: "a client error without an explicit status",
      error: {
        type: "error",
        error: {
          code: "cyber_policy",
          message: "This content was flagged for possible cybersecurity risk.",
        },
      },
      expectedStatus: 400,
    },
  ])("persists the correct status for $label", async ({ error, expectedStatus }) => {
    const session = await createSession();
    const body =
      frame({
        type: "response.created",
        response: { instructions: "Resolve every conflict before proceeding." },
      }) +
      frame({ type: "response.output_text.delta", delta: "partial" }) +
      frame(error);
    const returned = await ProxyResponseHandler.dispatch(
      session,
      new Response(body, { headers: { "content-type": "text/event-stream" } })
    );
    expect(returned.status).toBe(200);
    expect(await returned.text()).toBe(body);
    await settleTasks();

    expect(mocks.durable).toHaveBeenCalledExactlyOnceWith(
      MESSAGE.id,
      expect.objectContaining({ statusCode: expectedStatus }),
      expect.objectContaining({ onCommitted: expect.any(Function) })
    );
    expect(session.getProviderChain()).toEqual([
      expect.objectContaining({ reason: "retry_failed", statusCode: expectedStatus }),
    ]);
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
