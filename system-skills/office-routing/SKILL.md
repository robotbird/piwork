---
name: office-routing
description: >-
  Route file-based work to the skill that handles it: PDF, Word, spreadsheet, presentation and mind-map documents, plus image processing and image generation. Load first whenever the user wants to read, extract, edit, convert or create such files, or produce a document from source materials.
  文件任务入口：读取、整理、编辑、转换或生成 PDF、Word、Excel、PPT、脑图等文档，处理或生成图片，以及根据材料产出文档时，先加载本 skill 完成路由。
version: 1.1.0
license: Apache-2.0
---

# 文件任务路由

> **处理本地文件前必读**——读取、总结、检索 PDF，操作 Word / 表格 / 演示 / 脑图文档，处理或生成图片，以及根据材料创建新的本地文档之前，先在这里完成路由。本 skill 只负责**内容类**工作的分流：把文件内容读进上下文、编辑、创建、转换。单纯为用户展示或预览文件不属于内容工作。

## 路由表

| 任务 | 处理方式 |
|---|---|
| **PDF 阅读**（总结、问答、检索、提取文字 / 表格 / 图片；只读） | `pdf-reading` |
| **Word / 表格 / 演示 / 脑图**（读、改、建；docx / xlsx / pptx / csv / tsv / xmind，旧格式先转换） | `office-documents` |
| **图片处理**（输入是已有图片：去水印、增强、修复、抠图、换底、缩放、转格式） | `image-processing` |
| **图片生成 / 生成式编辑**（从文字或参考图产出新图：海报、插画、详情页、图标） | `image-generation`，流程按 `image-generation-core` |
| **品牌资产**（Logo、吉祥物 / IP 角色、VI 全案、IP 周边） | `brand-design`，流程按 `image-generation-core` |

- 目标 skill 未启用或不存在时，直接说明当前环境缺少对应能力并给出可行替代，不要换一种方式硬凑。
- 生成新文件时按**目标类型**路由；讲稿、要点、文案、总结、报告、会议纪要这类结构化文本默认按文档处理（产出 DOCX），除非用户明确要求 Markdown 或纯文本。
- 模板套版、母版设计、艺术字等复杂排版不在能力内：用对应 skill 完成基础样式，并如实说明局限。

## 支持的本地格式

| 类型 | 扩展名 |
|---|---|
| doc | `.doc` `.dot` `.wps` `.docx` `.dotx` `.docm` |
| sheet | `.xls` `.xlt` `.xlsx` `.xltx` `.xlsm` `.csv` `.tsv` |
| slide | `.ppt` `.pps` `.pot` `.pptx` `.ppsx` `.pptm` |
| mind | `.xmind` |

- **旧二进制格式**（`.doc` `.xls` `.ppt` `.wps` 等）：先走 `office-documents` 的 `convert` 命令（LibreOffice headless）转成 OOXML 再处理；宏不执行。
- **WPS 专有格式**（`.et` `.ett` `.dps` `.dpt`）：convert 不保证支持，失败时请用户先另存为对应 OOXML 格式。
- 脑图（`.xmind`）：`office-documents` 的 `xmind` 组命令（读大纲 / 从大纲建图 / 批量改节点）。
- 含宏文件可以转换与编辑结构，但**宏不执行**。

## PDF 边界

读取、总结、检索 PDF → `pdf-reading`（由它负责提取与页级视觉核对，不要用其它方式抽取）。**生成或编辑 PDF 不支持**——不要尝试浏览器打印或拼转换链路；如实说明并给出非 PDF 替代（DOCX / Markdown / 表格）。`office-documents` 的 `convert` 可以做 OOXML→PDF 的单向导出，这是唯一受支持的 PDF 产出方式。

## 附件材料

PDF / Word / 表格 / 图片作为**材料**供其它任务引用时（例如生成 PPT 的素材、建表的参考、以参考图派生新图），交给对应路由的 skill 自己解析——不要在本层预先读取处理。
