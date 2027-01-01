import { unzipSync } from "fflate";
import { parse as parseCsv } from "papaparse";
import { type ParsingOptions, read, utils } from "xlsx";
import {
  columnName,
  MAX_CELLS,
  MAX_COLUMNS,
  MAX_ROWS,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_UNCOMPRESSED,
  type SheetGrid,
  type SheetRequest,
  type SheetResponse,
} from "./sheet.contract";

/**
 * 表格解析 Worker（设计文档 §6 Excel）：在 Worker 里解压 / 解析，主线程只
 * 收到受限的二维字符串数组。可被主线程 terminate，从而中止大文件解析。
 *
 * 只展示格式化文本或已有公式缓存结果；不执行公式、宏、外链或单元格 HTML。
 */

function boundedGrid(grid: unknown[][]): Omit<SheetGrid, "name"> {
  // 约束稀疏表范围：不按巨大 !ref 分配空矩阵
  const totalRows = grid.length;
  const totalColumns = grid.reduce(
    (width, row) => Math.max(width, row?.length ?? 0),
    0
  );
  let rows = Math.min(totalRows, MAX_ROWS);
  const columns = Math.min(totalColumns, MAX_COLUMNS);
  if (rows * columns > MAX_CELLS) {
    rows = Math.max(1, Math.floor(MAX_CELLS / columns));
  }
  const out: string[][] = [];
  for (let r = 0; r < rows; r += 1) {
    const row = grid[r] ?? [];
    const line: string[] = new Array(columns).fill("");
    for (let c = 0; c < columns; c += 1) {
      const cell = row[c];
      line[c] = cell === undefined || cell === null ? "" : String(cell);
    }
    out.push(line);
  }
  while (out.length > 0 && out.at(-1)?.every((v) => v === "")) {
    out.pop();
  }
  const headers = Array.from({ length: columns }, (_, i) => columnName(i));
  return {
    columns: headers,
    rows: out,
    total: { columns: totalColumns, rows: totalRows },
    truncated: rows < totalRows || columns < totalColumns,
  };
}

/**
 * zip 预检：只读每个条目的目录项（不解压），拒绝异常 / 超量。加密文件由
 * 下游 SheetJS 解析失败即可，不在此判定（fflate 的 UnzipFileInfo 不含 flags）。
 * 用 fflate 的 filter 返回 false 让它只解析元数据；手写 EOCD/CDH 解析容易错位。
 */
function inspectZip(bytes: ArrayBuffer) {
  let entries = 0;
  let uncompressed = 0;
  try {
    unzipSync(new Uint8Array(bytes), {
      filter(file) {
        entries += 1;
        uncompressed += file.originalSize;
        return false;
      },
    });
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message : "not-an-office-package"
    );
  }
  if (entries === 0) {
    throw new Error("not-an-office-package");
  }
  if (entries > MAX_ZIP_ENTRIES || uncompressed > MAX_ZIP_UNCOMPRESSED) {
    throw new Error("package-too-large");
  }
}

function parseCsvText(text: string) {
  const result = parseCsv<string[]>(text, { skipEmptyLines: "greedy" });
  if (result.errors.length && !result.data.length) {
    throw new Error(result.errors[0]?.message ?? "csv");
  }
  return result.data;
}

function readOptions(kind: "list" | "sheet"): ParsingOptions {
  return {
    // 只读列表 / 单表，避免一次性物化全部工作表
    bookSheets: kind === "list",
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    cellText: false,
    dense: true,
    sheetRows: MAX_ROWS + 1,
    sheets: undefined,
    type: "array",
  };
}

self.onmessage = (event: MessageEvent<SheetRequest>) => {
  const message = event.data;
  try {
    if (message.kind === "csv") {
      const grid = boundedGrid(
        parseCsvText(new TextDecoder().decode(message.bytes))
      );
      const response: SheetResponse = {
        id: message.id,
        kind: "sheet",
        name: message.filename.replace(/\.(csv|tsv)$/i, ""),
        ...grid,
      };
      self.postMessage(response);
      return;
    }
    inspectZip(message.bytes);
    if (message.kind === "list") {
      // bookSheets 只读工作表名（不物化单元格）；行列数在选中后再解析得知
      const workbook = read(message.bytes, readOptions("list"));
      const response: SheetResponse = {
        id: message.id,
        kind: "listed",
        sheets: workbook.SheetNames.map((name) => ({
          columns: 0,
          name,
          rows: 0,
        })),
      };
      self.postMessage(response);
      return;
    }
    const workbook = read(message.bytes, {
      ...readOptions("sheet"),
      sheets: message.name,
    });
    const sheet = workbook.Sheets[message.name];
    if (!sheet) {
      throw new Error("sheet-not-found");
    }
    const grid = utils.sheet_to_json<unknown[]>(sheet, {
      blankrows: false,
      defval: "",
      header: 1,
      raw: false,
    });
    const response: SheetResponse = {
      id: message.id,
      kind: "sheet",
      name: message.name,
      ...boundedGrid(grid),
    };
    self.postMessage(response);
  } catch (error) {
    const response: SheetResponse = {
      id: message.id,
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
    };
    self.postMessage(response);
  }
};
