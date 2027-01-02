import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactViewerManifest } from "@piwork/artifact-viewer-sdk";
import { artifactViewerManifestSchema } from "@piwork/artifact-viewer-sdk";
import {
  artifactViewerCount,
  artifactViewerPlugins,
  loadArtifactViewerRegistry,
  pickArtifactViewer,
} from "../../../lib/artifact-viewers/registry";

/** 类型完整的查看器夹具：避免字面量被拓宽（schemaVersion / readonly 元组） */
function viewer(
  id: string,
  match: ArtifactViewerManifest["match"],
  extra: Partial<ArtifactViewerManifest> = {}
): ArtifactViewerManifest {
  return {
    id,
    input: "bytes",
    load: async () => ({ default: () => null }),
    match,
    maxBytes: 1,
    priority: 0,
    schemaVersion: 1,
    titleKey: id,
    ...extra,
  };
}

test("every registered viewer declaration is valid and uniquely identified", async () => {
  const registry = await loadArtifactViewerRegistry();
  assert.equal(registry.length, artifactViewerCount());
  assert.equal(new Set(registry.map((v) => v.id)).size, registry.length);
  for (const plugin of artifactViewerPlugins) {
    assert.ok(
      artifactViewerManifestSchema.safeParse(plugin).success,
      plugin.id
    );
  }
  // 所有声明只做类型标注，不在模块顶层抛错（曾导致整组静态导入失败）
  for (const id of [
    "pdf",
    "pptx",
    "xlsx",
    "image",
    "docx",
    "html",
    "markdown",
    "text",
  ]) {
    assert.ok(
      registry.some((v) => v.id === id),
      id
    );
  }
});

test("extension match beats exact MIME, which beats wildcard MIME", () => {
  const registry = [
    viewer("wild", { mediaTypes: ["text/*"] }, { input: "text" }),
    viewer("exact", { mediaTypes: ["text/html"] }, { input: "text" }),
    viewer("byext", { extensions: ["html"] }, { input: "text" }),
  ];
  const pick = (input: Parameters<typeof pickArtifactViewer>[1]) => {
    const result = pickArtifactViewer(registry, input);
    assert.equal(result.kind, "viewer");
    return result.kind === "viewer" ? result.manifest.id : "";
  };
  assert.equal(pick({ contentType: "text/html", filename: "a.html" }), "byext");
  assert.equal(pick({ contentType: "text/html", filename: "noext" }), "exact");
  assert.equal(pick({ contentType: "text/plain", filename: "x" }), "wild");
});

test("priority then id breaks ties deterministically; octet-stream means unknown", () => {
  const make = (id: string, priority: number) =>
    viewer(id, { extensions: ["bin"] }, { priority });
  const registry = [make("b", 5), make("a", 5), make("c", 1)];
  const winner = pickArtifactViewer(registry, {
    contentType: "application/octet-stream",
    filename: "f.bin",
  });
  assert.equal(winner.kind, "viewer");
  assert.equal(winner.kind === "viewer" ? winner.manifest.id : "", "a");
  assert.deepEqual(
    pickArtifactViewer(registry, {
      contentType: "application/octet-stream",
      filename: "f",
    }),
    { kind: "unsupported", reason: "no-viewer" }
  );
});

test("a viewer over its size limit does not fall through to a looser one", () => {
  const registry = [
    viewer("strict", { extensions: ["pdf"] }, { maxBytes: 10, priority: 10 }),
    viewer("loose", { mediaTypes: ["*/*"] }, { maxBytes: 10_000 }),
  ];
  assert.deepEqual(
    pickArtifactViewer(registry, {
      contentType: "application/pdf",
      filename: "a.pdf",
      size: 11,
    }),
    { kind: "unsupported", reason: "too-large" }
  );
  assert.equal(
    pickArtifactViewer(registry, {
      contentType: "application/pdf",
      filename: "a.pdf",
    }).kind,
    "viewer"
  );
});

test("long extensions such as .properties are accepted; case and MIME params are ignored", () => {
  const registry = [
    viewer("text", { extensions: ["properties"] }, { input: "text" }),
  ];
  assert.equal(
    pickArtifactViewer(registry, {
      contentType: "text/plain; charset=utf-8",
      filename: "APP.PROPERTIES",
    }).kind,
    "viewer"
  );
});
