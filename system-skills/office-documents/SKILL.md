---
name: office-documents
description: >-
  Create, read, edit and convert Office documents (Word, Excel/CSV, PowerPoint, XMind mind maps) with local scripts; legacy .doc/.xls/.ppt files are converted first. Use for any task that opens, fills, modifies, merges, splits or exports these documents. Batch processing that writes new copies, not a live editor.
  Office 文档处理：读取、创建、修改、转换 Word、Excel/CSV、PowerPoint、XMind 脑图等文档，旧格式自动转换。凡是要打开、填写、改动、合并、拆分或导出这类文档的任务都适用。
version: 1.2.0
license: Apache-2.0
compatibility: Requires Python 3.9+ with python-docx, openpyxl and python-pptx; LibreOffice (soffice) for legacy-format conversion and PDF export
---

# Office 文档处理（本地批处理）

通过本 skill 的 `office_tools.py` 对本地 Office 文档做**批处理式**读、建、改。与实时可视化编辑不同：修改以"生成新副本"的方式落盘，改完把输出路径告诉用户（会话提供 `deliver_file` 时用它交付）。

```bash
python3 <SKILL_DIR>/scripts/office_tools.py <docx|xlsx|pptx> <command> [options]
```

`<SKILL_DIR>` 是本文件所在目录。脚本会自动切换到配套 Python 环境（`.pi/skill-venv`）；否则当前 `python3` 需已安装 `python-docx`、`openpyxl`、`python-pptx`。退出码：`0` 成功 / `2` 用法 / `3` 输入输出 / `4` 依赖缺失。

## 硬规则

1. **永不覆盖用户原文件**：`append` / `replace` / `write` / `add-slide` 都要求 `--output` 指向新路径；`create` 直接产出新文件。
2. **格式边界**：OOXML（`.docx` `.xlsx` `.pptx`）、`.csv`/`.tsv`、`.xmind` 直接处理；旧二进制 `.doc` `.xls` `.ppt` `.wps` 先用 `convert` 命令（LibreOffice headless）转成 OOXML 再处理，宏不执行；WPS 专有 `.et` `.dps` 转换不保证支持，失败时请用户先另存。
3. **改前先读**：编辑前先 `read`/`info` 确认真实内容与行列边界，不要凭记忆或预览猜。
4. 表格写入新增数据用空白区域（`--at` 起点在已用区域之外或新 sheet）；覆盖已有数据必须先读回确认与用户意图一致。
5. 产物是简单样式（标题/列表/表格网格/默认版式）。复杂排版（模板套版、母版设计、艺术字）不在能力内——说明局限，不要硬造。

## 命令速查

### docx（Word）

| 需求 | 命令 |
|---|---|
| 段落/表格概览 | `docx info --file a.docx` |
| 读全文（标题→`#`，表格→markdown 表） | `docx read --file a.docx [--output out.md]` |
| 从 markdown 生成文档 | `docx create --output a.docx --md src.md` |
| 在已有文档末尾追加内容（副本） | `docx append --file a.docx --output a2.docx --md more.md` |
| 全文替换文字（副本） | `docx replace --file a.docx --output a2.docx --find "旧" --replace "新"` |

markdown 源支持：`#`-`####` 标题、`-` / `1.` 列表、段落、`| 表格 |`。`replace` 会命中正文与表格内文字；格式保留首运行样式，复杂混排格式可能简化——改完建议 `read` 复核。

### xlsx（Excel / CSV）

| 需求 | 命令 |
|---|---|
| sheet/行列概览 | `xlsx info --file b.xlsx` |
| 读数据（csv/json/md；可选 sheet、`--range A1:C20`、`--formulas` 看公式而非缓存值） | `xlsx read --file b.xlsx --sheet Sheet1 -f md` |
| 把 CSV 写入表格（副本；`--at` 起点，`--sheet` 不存在则新建，`--eval-numbers` 数字自动转数值） | `xlsx write --file b.xlsx --output b2.xlsx --sheet Data --at A1 --csv data.csv --eval-numbers` |
| CSV/TSV 直接读 | `xlsx read --file data.csv -f json`（无需 Excel） |

### xmind（脑图）

| 需求 | 命令 |
|---|---|
| 读大纲（缩进列表） | `xmind read --file m.xmind [--output out.md]` |
| 从 markdown 大纲建图（`#` 分层级、列表按缩进；**新建，不覆盖**） | `xmind create --output m.xmind --outline outline.md` |
| 批量改节点（副本；改名 `--rename 旧=新`，加子节点 `--add-under 父标题=子标题`，可重复） | `xmind edit --file m.xmind --output m2.xmind --rename "需求=需求（已评审）" --add-under "M2 联调=子任务：接口联调"` |

只支持标题文本节点（xmind-zen 格式）；图片/附件/标记/样式不在能力内——如实说明。

### convert（旧格式转换，LibreOffice headless）

```bash
office_tools.py convert --file 老文档.doc --output 新文档.docx
office_tools.py convert --file 报告.docx --output 报告.pdf
```

- 依赖本机 `soffice`（LibreOffice）；缺失时报错并提示 `brew install --cask libreoffice` 或请用户手动另存
- 输入与输出扩展名相同时拒绝（无意义转换）；`--force` 可强制
- 源与产物按"生成新副本"规则：`--output` 明确指定，不覆盖源文件

### pptx（PowerPoint）

| 需求 | 命令 |
|---|---|
| 幻灯片概览（页数+标题） | `pptx info --file c.pptx` |
| 读每页文本与备注 | `pptx read --file c.pptx [--output out.md]` |
| 从大纲生成演示（`#`/`##` 分页，列表变要点） | `pptx create --output c.pptx --outline outline.md` |
| 追加一页（副本） | `pptx add-slide --file c.pptx --output c2.pptx --title "标题" --bullet "要点1" --bullet "要点2"` |

## 工作流

1. 明确输入文件与期望输出；文件不存在时先向用户确认路径。
2. 读：`info` + `read`（大文件用 `--range` / 输出到文件再按需查看，避免整表进上下文）。
3. 写：生成到新副本；长内容先写 markdown/CSV 中间文件（write 工具），再由脚本消费（`--md -` / `--csv -` 支持 stdin）。
4. 交付：报告绝对输出路径；`deliver_file` 可用时交付最终文件。
5. 数字/公式核对：`read` 默认给缓存值（`data_only`），`--formulas` 给公式；引用关键数字时说明取的是哪种。

## 依赖

- Python 3.9+，`python-docx`、`openpyxl`、`python-pptx`（见 `requirements.txt`；进程内运行用 `.pi/skill-venv`，沙箱镜像已预装）
