import { SearchError } from "../errors";

/**
 * Shared transport of the direct (HTTP) adapters: exactly one bounded JSON
 * POST per call, no retry. Provider response bodies are never read on
 * failure and transport errors are never retained, because both can carry
 * credentials or internal addresses.
 */

const MAX_RESPONSE_BYTES = 256 * 1024;

export type JsonPost = {
  body: unknown;
  headers: Record<string, string>;
  signal: AbortSignal;
  url: string;
};

function transportFailure(signal: AbortSignal): SearchError {
  return new SearchError(
    signal.aborted ? "search_timeout" : "provider_unavailable"
  );
}

export function providerStatusError(status: number): SearchError {
  if (status === 429) {
    return new SearchError("provider_rate_limited");
  }
  if (status === 401 || status === 403) {
    return new SearchError("provider_auth_rejected");
  }
  if (status >= 400 && status < 500) {
    return new SearchError("provider_rejected");
  }
  return new SearchError("provider_unavailable");
}

async function boundedJson(
  response: Response,
  signal: AbortSignal
): Promise<unknown> {
  if (
    !response.headers.get("content-type")?.includes("application/json") ||
    !response.body
  ) {
    throw new Error("invalid response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => {
    reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      // biome-ignore lint/performance/noAwaitInLoops: Stream reads must be sequential and bounded.
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        throw new Error("oversized response");
      }
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Throws a classified `SearchError` for every failure. */
export async function postJson(
  request: JsonPost,
  fetchImpl: typeof fetch
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      body: JSON.stringify(request.body),
      cache: "no-store",
      headers: {
        ...request.headers,
        "Content-Type": "application/json",
      },
      method: "POST",
      redirect: "error",
      signal: request.signal,
    });
  } catch {
    // biome-ignore lint/style/useErrorCause: transport causes can carry credentials or internal addresses and are dropped on purpose
    throw transportFailure(request.signal);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw providerStatusError(response.status);
  }
  try {
    return await boundedJson(response, request.signal);
  } catch {
    // biome-ignore lint/style/useErrorCause: transport causes can carry credentials or internal addresses and are dropped on purpose
    throw transportFailure(request.signal);
  }
}
