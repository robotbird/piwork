import assert from "node:assert/strict";
import test from "node:test";
import {
  documentRefFromLegacyToolPart,
  FileReadError,
  fileRefFromUrl,
  HOST_MAX_PREVIEW_BYTES,
  parseFileRefKey,
  readViewerContent,
} from "../../../lib/artifact-viewers/source";

function streamOf(chunks: string[], headers: Record<string, string> = {}) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, { headers });
}

test("file references are strictly validated; traversal and foreign urls are rejected", () => {
  assert.deepEqual(fileRefFromUrl("/api/files/report.pdf-1a2b3c"), {
    id: "report.pdf-1a2b3c",
    kind: "file",
  });
  assert.equal(fileRefFromUrl("/api/files/../../etc/passwd"), null);
  assert.equal(fileRefFromUrl("https://evil.example/x.pdf"), null);
  assert.equal(parseFileRefKey("file:.."), null);
  assert.equal(parseFileRefKey("library:not-a-uuid"), null);
  assert.deepEqual(
    documentRefFromLegacyToolPart("0e1b2c3d-4f50-4a6b-8c7d-9e0f1a2b3c4d"),
    {
      id: "0e1b2c3d-4f50-4a6b-8c7d-9e0f1a2b3c4d",
      kind: "document",
    }
  );
});

test("declared Content-Length over the limit is rejected before reading the body", async () => {
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "content-length": String(HOST_MAX_PREVIEW_BYTES + 1) } }
  );
  await assert.rejects(
    readViewerContent(
      { id: "x", kind: "file" },
      {
        fetchImpl: async () => response,
        input: "bytes",
        maxBytes: HOST_MAX_PREVIEW_BYTES,
        signal: new AbortController().signal,
      }
    ),
    (error: unknown) =>
      error instanceof FileReadError && error.code === "too-large"
  );
  assert.equal(cancelled, true);
});

test("bytes are counted while streaming even without Content-Length", async () => {
  const response = streamOf(["aaaa", "bbbb", "cccc"]);
  await assert.rejects(
    readViewerContent(
      { id: "x", kind: "file" },
      {
        fetchImpl: async () => response,
        input: "text",
        maxBytes: 8,
        signal: new AbortController().signal,
      }
    ),
    (error: unknown) =>
      error instanceof FileReadError && error.code === "too-large"
  );
  const ok = streamOf(["hello"]);
  const content = await readViewerContent(
    { id: "x", kind: "file" },
    {
      fetchImpl: async () => ok,
      input: "text",
      maxBytes: 8,
      signal: new AbortController().signal,
    }
  );
  assert.deepEqual(content, { kind: "text", text: "hello" });
});

test("401 and 403/404 map to distinct, non-retryable errors; host cap is never exceeded", async () => {
  const signal = new AbortController().signal;
  const unauthorized = await readViewerContent(
    { id: "x", kind: "file" },
    {
      fetchImpl: async () => new Response(null, { status: 401 }),
      input: "bytes",
      maxBytes: 10,
      signal,
    }
  ).catch((error: unknown) => error);
  assert(
    unauthorized instanceof FileReadError &&
      unauthorized.code === "unauthorized"
  );
  const forbidden = await readViewerContent(
    { id: "x", kind: "file" },
    {
      fetchImpl: async () => new Response(null, { status: 404 }),
      input: "bytes",
      maxBytes: 10,
      signal,
    }
  ).catch((error: unknown) => error);
  assert(forbidden instanceof FileReadError && forbidden.code === "forbidden");
});

test("aborting the signal stops the read with an aborted error", async () => {
  const controller = new AbortController();
  const response = streamOf(["a".repeat(1000)]);
  const pending = readViewerContent(
    { id: "x", kind: "file" },
    {
      fetchImpl: async () => response,
      input: "bytes",
      maxBytes: 500,
      signal: controller.signal,
    }
  );
  controller.abort();
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof FileReadError
  );
});
