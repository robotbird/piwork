/**
 * 表格解析 Worker 的消息契约（主线程与 Worker 共用）。
 */

export const MAX_ROWS = 10_000;
export const MAX_COLUMNS = 200;
export const MAX_CELLS = 200_000;
/** 压缩包预检：条目数 / 声明解压量（xlsx 本质是 zip） */
export const MAX_ZIP_ENTRIES = 5000;
export const MAX_ZIP_UNCOMPRESSED = 120 * 1024 * 1024;

export type SheetRequest =
  | { bytes: ArrayBuffer; id: number; kind: "list" }
  | { bytes: ArrayBuffer; id: number; kind: "sheet"; name: string }
  | { bytes: ArrayBuffer; filename: string; id: number; kind: "csv" };

export type SheetSummary = {
  columns: number;
  name: string;
  rows: number;
};

export type SheetGrid = {
  columns: string[];
  name: string;
  rows: string[][];
  total: { columns: number; rows: number };
  truncated: boolean;
};

export type SheetResponse =
  | { id: number; kind: "error"; message: string }
  | { id: number; kind: "listed"; sheets: SheetSummary[] }
  | ({ id: number; kind: "sheet" } & SheetGrid);

export function columnName(index: number) {
  let n = index;
  let s = "";
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}
