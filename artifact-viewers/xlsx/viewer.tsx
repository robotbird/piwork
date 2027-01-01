"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DataGrid, { type Column } from "react-data-grid";
import { cn } from "@/lib/utils";
import { ViewerNotice, ViewerState } from "../_shared/viewer-ui";
import type {
  SheetGrid,
  SheetRequest,
  SheetResponse,
  SheetSummary,
} from "./sheet.contract";

import "react-data-grid/lib/styles.css";

/** 解析超时（设计文档 §5）：不含网络传输 */
const PARSE_TIMEOUT_MS = 15_000;

type Row = Record<string, number | string> & { _row: number };

type LoadState =
  | { grid: SheetGrid; kind: "grid"; sheets: SheetSummary[] }
  | { kind: "error"; message: string }
  | { kind: "loading" }
  | { kind: "sheets"; sheets: SheetSummary[] };

/**
 * Excel / CSV 查看器（只读）：Worker 解析 → 主线程只拿受限二维数组 →
 * react-data-grid 虚拟化渲染。不提供 onRowsChange，因此网格不可编辑。
 * 工作表切换属于查看器内部，不创建文件 Tab。位置快照：{ sheet }。
 */
export default function XlsxViewer({
  content,
  file,
  initialView,
  onViewChange,
  onStatus,
  signal,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [sheet, setSheet] = useState(
    typeof initialView.sheet === "string" ? initialView.sheet : ""
  );
  const workerRef = useRef<Worker | null>(null);
  const seq = useRef(0);
  const pending = useRef(new Map<number, (response: SheetResponse) => void>());
  const bytesRef = useRef<ArrayBuffer | null>(null);
  const currentSheet = useRef<string | null>(null);
  const isCsv =
    /\.[ct]sv$/i.test(file.name) || file.mediaType.startsWith("text/");

  // 回报当前工作表
  useEffect(() => {
    if (sheet) {
      onViewChange({ sheet });
    }
  }, [onViewChange, sheet]);

  const handleResponse = useCallback(
    (response: SheetResponse) => {
      if (response.kind === "error") {
        setState({ kind: "error", message: response.message });
        onStatus("invalid", response.message);
        return;
      }
      if (response.kind === "listed") {
        setState({ kind: "sheets", sheets: response.sheets });
        return;
      }
      currentSheet.current = response.name;
      setSheet(response.name);
      setState((prev) => ({
        grid: response,
        kind: "grid",
        sheets:
          prev.kind === "grid" || prev.kind === "sheets" ? prev.sheets : [],
      }));
      onStatus(response.truncated ? "limited" : "ready");
    },
    [onStatus]
  );

  // Worker 生命周期：每个打开的文件一个 Worker；signal 中止或卸载时 terminate
  useEffect(() => {
    if (content.kind !== "bytes") {
      return;
    }
    const worker = new Worker(new URL("./sheet.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<SheetResponse>) => {
      const resolve = pending.current.get(event.data.id);
      pending.current.delete(event.data.id);
      resolve?.(event.data);
    };
    worker.onerror = (event) => {
      setState({ kind: "error", message: event.message });
      onStatus("failed", event.message);
    };

    const abort = () => worker.terminate();
    signal.addEventListener("abort", abort);

    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) {
        worker.terminate();
        setState({ kind: "error", message: "timeout" });
        onStatus("failed", "timeout");
      }
    }, PARSE_TIMEOUT_MS);

    void (async () => {
      const bytes = await content.blob.arrayBuffer();
      if (cancelled) {
        return;
      }
      bytesRef.current = bytes;
      const wanted = isCsv ? file.name.replace(/\.[ct]sv$/i, "") : sheet;
      const response: SheetResponse = isCsv
        ? await post(worker, pending.current, seq, {
            bytes,
            filename: file.name,
            kind: "csv",
          })
        : await post(worker, pending.current, seq, { bytes, kind: "list" });
      if (cancelled) {
        return;
      }
      if (response.kind === "error") {
        handleResponse(response);
        return;
      }
      if (response.kind === "sheet") {
        handleResponse(response);
        return;
      }
      const target = response.sheets.some((s) => s.name === wanted)
        ? wanted
        : (response.sheets[0]?.name ?? "");
      const page = await post(worker, pending.current, seq, {
        bytes,
        kind: "sheet",
        name: target,
      });
      if (cancelled) {
        return;
      }
      handleResponse(response);
      handleResponse(page);
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      workerRef.current = null;
    };
    // 只在文件变化时执行；sheet 切换走 selectSheet
    // biome-ignore lint/correctness/useExhaustiveDependencies: isCsv 由 file 派生
  }, [content, file.name, signal]);

  const selectSheet = useCallback(
    async (name: string) => {
      const worker = workerRef.current;
      const bytes = bytesRef.current;
      if (!worker || !bytes || name === currentSheet.current) {
        return;
      }
      const response = await post(worker, pending.current, seq, {
        bytes,
        kind: "sheet",
        name,
      });
      handleResponse(response);
    },
    [handleResponse]
  );

  const rows = useMemo<Row[]>(
    () =>
      state.kind === "grid"
        ? state.grid.rows.map((cells, index) => {
            const row: Row = { _row: index + 1 };
            state.grid.columns.forEach((column, c) => {
              row[column] = cells[c] ?? "";
            });
            return row;
          })
        : [],
    [state]
  );

  const columns = useMemo<readonly Column<Row>[]>(() => {
    const rowNumber: Column<Row> = {
      cellClass:
        "rdg-static-cell bg-sidebar text-muted-foreground tabular-nums",
      frozen: true,
      key: "_row",
      name: "",
      renderCell: ({ row }) => row._row,
      width: 56,
    };
    if (state.kind !== "grid") {
      return [rowNumber];
    }
    const data: Column<Row>[] = state.grid.columns.map((key) => ({
      cellClass: "rdg-static-cell",
      key,
      name: key,
      resizable: true,
      width: 128,
    }));
    return [rowNumber, ...data];
  }, [state]);

  const sheetList =
    state.kind === "grid" || state.kind === "sheets" ? state.sheets : [];

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-xlsx">
      {!isCsv && sheetList.length > 0 ? (
        <div
          aria-label={t("sheet")}
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/50 bg-sidebar px-2 py-1"
          role="tablist"
        >
          {sheetList.map((item) => (
            <button
              aria-selected={item.name === sheet}
              className={cn(
                "h-7 rounded-md px-2.5 text-xs transition-colors",
                item.name === sheet
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
              key={item.name}
              onClick={() => void selectSheet(item.name)}
              role="tab"
              type="button"
            >
              {item.name}
            </button>
          ))}
        </div>
      ) : null}

      {state.kind === "loading" || state.kind === "sheets" ? (
        <ViewerState kind="loading">{t("loading")}</ViewerState>
      ) : state.kind === "error" ? (
        <ViewerState kind="error">
          {state.message === "timeout" ? t("parseTimeout") : t("parseFailed")}
        </ViewerState>
      ) : (
        <>
          <DataGrid
            className={cn("rdg-light flex-1", "dark:rdg-dark")}
            columns={columns}
            defaultColumnOptions={{ resizable: true, sortable: false }}
            enableVirtualization
            headerRowHeight={28}
            rowHeight={24}
            rowKeyGetter={(row) => row._row}
            rows={rows}
          />
          {state.grid.truncated ? (
            <ViewerNotice>
              {t("rowsTruncated", {
                shown: state.grid.rows.length,
                total: state.grid.total.rows,
              })}
            </ViewerNotice>
          ) : null}
        </>
      )}
    </div>
  );
}

type SheetRequestWithoutId = DistributiveOmit<SheetRequest, "id">;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** 发送消息并登记回调；worker 被 terminate 时 pending 永不返回 */
function post(
  worker: Worker,
  pending: Map<number, (response: SheetResponse) => void>,
  seq: { current: number },
  message: SheetRequestWithoutId
): Promise<SheetResponse> {
  const id = ++seq.current;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker.postMessage({ ...message, id } satisfies SheetRequest);
  });
}
