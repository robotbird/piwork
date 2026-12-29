---
name: pdf-reading
description: >-
  Read and understand PDF files: extract text and tables, search keywords with page numbers, list metadata, extract embedded images and render pages as images for scans, charts and formulas. Use whenever a task needs the content of a PDF. Reading only; creating or editing PDFs is out of scope.
  PDF 阅读理解：提取文本与表格、按关键词定位页码、读取元数据、提取内嵌图片、把页面渲染成图片以核对扫描件 / 图表 / 公式。凡是需要 PDF 内容的任务都适用；只读，不支持生成或编辑 PDF。
version: 1.1.0
license: Apache-2.0
compatibility: Requires Python 3.9+ with pymupdf; pdfplumber for table extraction
---

# PDF 阅读理解

用本 skill 的 `pdf_tools.py` 提取与问题相关的内容。提取结果可能遗漏文字或打乱顺序；重要结论应能定位到原 PDF 页码。

## 范围：只读，不做生成/编辑

本 Skill 只覆盖读取（文本 / 表格 / 图片 / 整页渲染 / 搜索）。**生成、导出、编辑、合并、拆分、加解密 PDF 当前不支持**——不要用浏览器打印（Chrome headless 等）自行拼一条生成链路。遇到这类请求：直接说明当前不支持生成/编辑 PDF，并给出可行替代（整理成 DOCX / Markdown / 表格，用 office-documents skill 产出，或由用户自行导出）。

## 定位工具

```bash
python3 <SKILL_DIR>/scripts/pdf_tools.py <command> ...
```

`<SKILL_DIR>` 是本文件所在目录。脚本会自动切换到配套 Python 环境（`.pi/skill-venv`）；否则当前 `python3` 需已安装 `pymupdf`（表格提取另需 `pdfplumber`）。退出码：`0` 成功 / `2` 用法 / `3` 输入输出（含加密未给密码）/ `4` 依赖缺失。

### 选择读取方式

| 目标 | 命令 |
|---|---|
| 总结、问答、查找事实 | `text -f md`（快，纯文本层） |
| 只要纯文字 | `text -f txt` |
| 只要部分页 | 追加 `--pages 1-3,5`（1 起始） |
| 提取表格单元格 | `tables --output out.csv`（或 `--json`） |
| 提取内嵌图片 | `images --output-dir dir/` |
| 查看扫描页、图表、公式或核对版面 | `render --dpi 150 --output-dir dir/` |
| 关键词定位（页码+上下文） | `search --keyword "..."` |
| 页数 / 元数据 / 是否加密 | `info` |

**扫描件注意**：`text` 对扫描页只能拿到空文本（页面是图片）。此时用 `render` 出页面 PNG，配合会话可用的视觉能力读图；本环境不自带 OCR，没有 OCR 时不要假装读出了文字。

## 读取与定位

- 每份 PDF 使用独立的工作目录，明确指定输出路径：

```bash
workdir=$(mktemp -d "${TMPDIR:-/tmp}/pdf-read.XXXXXX")
python3 <SKILL_DIR>/scripts/pdf_tools.py text "/abs/input.pdf" -f md --page-headers --output "$workdir/content.md"
```

- 长文档先 `info` 看页数，再 `search` 定位关键词，只 `text --pages` 命中页及邻近页，避免把整份内容塞进上下文。
- 检查退出码与输出 JSON（`{"ok": true, "output": ...}`）；失败时不要沿用旧产物。
- 加密 PDF 用用户提供的密码加 `--password <password>`，回答里不要复述密码。
- 页眉页脚可能重复；引用数字时用 `render` 核对表头、单位和邻近文字。

## 核对与引用

- 逐页留意正文过少、乱码、占位符及缺失的表格、公式或脚注；正文有文字也不能排除混合扫描页。
- 回答里给结论时尽量带页码（`search`/分页提取的输出都有页码信息）。
- 表格数值以 `tables` 输出为准并与 `render` 的页面图核对合并单元格；CSV 不保留合并跨度。
- `render` 出的 PNG 是核对与读扫描页/图表/公式的最终依据。

## 依赖

- Python 3.9+，`pymupdf`（全部命令）、`pdfplumber`（`tables`）；见 `requirements.txt`，沙箱镜像已预装
- 无 OCR：扫描文字识别不做；如后续环境提供 OCR 工具再扩展
