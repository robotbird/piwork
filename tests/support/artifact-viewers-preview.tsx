import { NextIntlClientProvider } from "next-intl";
import { useCallback } from "react";
import { createRoot } from "react-dom/client";
import { ArtifactPanel } from "@/components/chat/artifact-panel";
import { ArtifactPanelProvider, useArtifactPanel } from "@/hooks/use-artifact";
import { TooltipProvider } from "../../components/ui/tooltip";
import en from "../../i18n/messages/en.json";

/**
 * Artifact 面板浏览器夹具：真实 Provider + 面板 + 各查看器。
 * 由 tests/e2e/artifact-viewers-ui.mts 用 esbuild 打包并在 Playwright 中运行；
 * /api/files/<id> 由测试 http server 返回 tests/fixtures/artifact-viewers 的字节。
 */
const files = [
  { contentType: "application/pdf", filename: "hello.pdf", id: "hello.pdf" },
  {
    contentType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: "budget.xlsx",
    id: "budget.xlsx",
  },
  { contentType: "image/png", filename: "pixel.png", id: "pixel.png" },
  { contentType: "text/html", filename: "page.html", id: "page.html" },
  { contentType: "text/plain", filename: "notes.txt", id: "notes.txt" },
  {
    contentType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    filename: "release-notes.docx",
    id: "release-notes.docx",
  },
  {
    contentType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    filename: "deck.pptx",
    id: "deck.pptx",
  },
];

function OpenFileButton({
  file,
  onOpen,
}: {
  file: (typeof files)[number];
  onOpen: (
    input: Parameters<ReturnType<typeof useArtifactPanel>["open"]>[0]
  ) => void;
}) {
  const handleClick = useCallback(
    () =>
      onOpen({
        contentType: file.contentType,
        filename: file.filename,
        ref: { id: file.id, kind: "file" },
      }),
    [file, onOpen]
  );
  return (
    <button data-testid={`open-${file.id}`} onClick={handleClick} type="button">
      {file.filename}
    </button>
  );
}

function Harness() {
  const { open, state } = useArtifactPanel();
  return (
    <>
      <nav data-testid="open-buttons">
        {files.map((file) => (
          <OpenFileButton file={file} key={file.id} onOpen={open} />
        ))}
      </nav>
      <output data-testid="state">
        {JSON.stringify({
          active: state.current?.key ?? null,
          saved: Object.keys(state.views),
        })}
      </output>
      <div className="openai-chat flex h-dvh w-full">
        <div className="w-40 shrink-0" />
        <div className="h-dvh min-w-0 flex-1">
          <ArtifactPanel isMobile={false} />
        </div>
      </div>
    </>
  );
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("Preview root is missing");
}
createRoot(root).render(
  // 生产由 app/layout.tsx 提供全局 TooltipProvider；夹具在此补齐
  <NextIntlClientProvider locale="en" messages={en}>
    <TooltipProvider>
      <ArtifactPanelProvider>
        <Harness />
      </ArtifactPanelProvider>
    </TooltipProvider>
  </NextIntlClientProvider>
);
