#!/usr/bin/env python3
"""Local Office document toolkit for the piwork office-documents skill.

Batch-processing (not live editing): DOCX / XLSX / PPTX / CSV / TSV with
python-docx, openpyxl and python-pptx, XMind mind maps (xmind-zen format), and
legacy binary formats (.doc .xls .ppt .wps) converted through LibreOffice
headless. Edits always write a new copy; source files are never overwritten.

Subcommands:
  docx info | read | create | append | replace
  xlsx info | read | write
  pptx info | read | create | add-slide
  xmind read | create | edit
  convert (LibreOffice headless)

Exit codes: 0 ok, 2 usage, 3 input/output error, 4 processing failure.
"""

import os
import sys


def _bootstrap_interpreter():
    """Re-exec with .pi/skill-venv python when available (skills live at
    .pi/skills/<name>/scripts/, the venv at .pi/skill-venv/)."""
    venv_python = os.path.abspath(
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "skill-venv", "bin", "python")
    )
    if os.path.isfile(venv_python) and os.path.realpath(venv_python) != os.path.realpath(sys.executable):
        os.execv(venv_python, [venv_python, os.path.abspath(__file__)] + sys.argv[1:])


_bootstrap_interpreter()

import argparse  # noqa: E402
import csv  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import tempfile  # noqa: E402
import zipfile  # noqa: E402


def _die(code, message):
    print(f"error: {message}", file=sys.stderr)
    sys.exit(code)


def _read_text_source(value):
    """Read markdown-ish content from a file path or '-' (stdin)."""
    if value == "-":
        return sys.stdin.read()
    if not os.path.isfile(value):
        _die(3, f"file not found: {value}")
    with open(value, encoding="utf-8") as handle:
        return handle.read()


# ---------------------------------------------------------------- markdown → document blocks

def parse_markdown_blocks(text):
    """Split markdown into blocks: {kind: heading|bullet|numbered|paragraph|table}."""
    blocks = []
    lines = text.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index].rstrip()
        if not line.strip():
            index += 1
            continue
        if line.startswith("|") and index + 1 < len(lines) and re.match(r"^\s*\|[\s:|-]+\|\s*$", lines[index + 1]):
            header = [cell.strip() for cell in line.strip().strip("|").split("|")]
            index += 2
            rows = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                rows.append([cell.strip() for cell in lines[index].strip().strip("|").split("|")])
                index += 1
            blocks.append({"kind": "table", "header": header, "rows": rows})
            continue
        match = re.match(r"^(#{1,4})\s+(.*)$", line)
        if match:
            blocks.append({"kind": "heading", "level": len(match.group(1)), "text": match.group(2).strip()})
            index += 1
            continue
        if re.match(r"^[-*]\s+", line):
            blocks.append({"kind": "bullet", "text": re.sub(r"^[-*]\s+", "", line).strip()})
            index += 1
            continue
        if re.match(r"^\d+[.)]\s+", line):
            blocks.append({"kind": "numbered", "text": re.sub(r"^\d+[.)]\s+", "", line).strip()})
            index += 1
            continue
        blocks.append({"kind": "paragraph", "text": line.strip()})
        index += 1
    return blocks


# ---------------------------------------------------------------- docx

def _docx_module():
    try:
        import docx
    except ImportError:
        _die(4, "missing dependency: python-docx. Install with pip install python-docx.")
    return docx


def _docx_write_blocks(document, blocks):
    docx = _docx_module()
    for block in blocks:
        if block["kind"] == "heading":
            document.add_heading(block["text"], level=min(block["level"], 4))
        elif block["kind"] == "bullet":
            document.add_paragraph(block["text"], style="List Bullet")
        elif block["kind"] == "numbered":
            document.add_paragraph(block["text"], style="List Number")
        elif block["kind"] == "table":
            table = document.add_table(rows=1, cols=len(block["header"]))
            table.style = "Table Grid"
            for cell, value in zip(table.rows[0].cells, block["header"]):
                cell.text = value
            for row in block["rows"]:
                cells = table.add_row().cells
                for cell, value in zip(cells, row):
                    cell.text = value
        else:
            document.add_paragraph(block["text"])


def _docx_dump(path):
    docx = _docx_module()
    document = docx.Document(path)
    lines = []
    for paragraph in document.paragraphs:
        text = paragraph.text.strip()
        if not text:
            continue
        style = (paragraph.style.name if paragraph.style else "") or ""
        if style.startswith("Heading"):
            try:
                level = int(style.split()[-1])
            except ValueError:
                level = 2
            lines.append("#" * level + " " + text)
        elif style == "Title":
            lines.append("# " + text)
        elif style == "List Bullet":
            lines.append("- " + text)
        elif style == "List Number":
            lines.append("1. " + text)
        else:
            lines.append(text)
    for number, table in enumerate(document.tables, start=1):
        lines.append(f"\n[TABLE {number}]")
        for row in table.rows:
            lines.append("| " + " | ".join(cell.text.strip() for cell in row.cells) + " |")
    return "\n".join(lines)


def cmd_docx_info(args):
    docx = _docx_module()
    document = docx.Document(args.file)
    print(
        json.dumps(
            {
                "paragraphs": len(document.paragraphs),
                "tables": len(document.tables),
                "sections": len(document.sections),
            },
            ensure_ascii=False,
        )
    )


def cmd_docx_read(args):
    text = _docx_dump(args.file)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(text + "\n")
        print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "chars": len(text)}))
    else:
        print(text)


def cmd_docx_create(args):
    docx = _docx_module()
    document = docx.Document()
    _docx_write_blocks(document, parse_markdown_blocks(_read_text_source(args.md)))
    document.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output)}))


def cmd_docx_append(args):
    docx = _docx_module()
    document = docx.Document(args.file)
    _docx_write_blocks(document, parse_markdown_blocks(_read_text_source(args.md)))
    document.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output)}))


def _replace_in_paragraph(paragraph, find, replace):
    """Replace across runs while keeping the first run's formatting."""
    if find not in paragraph.text:
        return 0
    if paragraph.runs:
        paragraph.runs[0].text = paragraph.text.replace(find, replace)
        for run in paragraph.runs[1:]:
            run.text = ""
    else:
        paragraph.text = paragraph.text.replace(find, replace)
    return 1


def cmd_docx_replace(args):
    docx = _docx_module()
    document = docx.Document(args.file)
    replaced = 0
    for paragraph in document.paragraphs:
        replaced += _replace_in_paragraph(paragraph, args.find, args.replace)
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    replaced += _replace_in_paragraph(paragraph, args.find, args.replace)
    document.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "replacements": replaced}))


# ---------------------------------------------------------------- xlsx / csv

def _openpyxl_module():
    try:
        import openpyxl
    except ImportError:
        _die(4, "missing dependency: openpyxl. Install with pip install openpyxl.")
    return openpyxl


def _parse_range(value):
    match = re.match(r"^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$", value.strip().upper().replace(" ", ""))
    if not match:
        _die(2, f"invalid range '{value}' (expected like A1 or A1:C20)")
    return match.groups()


def _column_index(letters):
    index = 0
    for char in letters:
        index = index * 26 + (ord(char) - 64)
    return index - 1


def _read_csv_grid(path, delimiter):
    with open(path, newline="", encoding="utf-8-sig") as handle:
        return [row for row in csv.reader(handle, delimiter=delimiter)]


def cmd_xlsx_info(args):
    if args.file.lower().endswith((".csv", ".tsv")):
        delimiter = "\t" if args.file.lower().endswith(".tsv") else ","
        rows = _read_csv_grid(args.file, delimiter)
        print(json.dumps({"sheets": [os.path.basename(args.file)], "rows": len(rows), "cols": max((len(r) for r in rows), default=0)}, ensure_ascii=False))
        return
    openpyxl = _openpyxl_module()
    workbook = openpyxl.load_workbook(args.file, read_only=True, data_only=False)
    sheets = []
    for sheet in workbook.worksheets:
        sheets.append({"name": sheet.title, "rows": sheet.max_row, "cols": sheet.max_column})
    print(json.dumps({"sheets": sheets}, ensure_ascii=False))


def _sheet_to_rows(sheet, range_value, formulas):
    if range_value:
        c1, r1, c2, r2 = _parse_range(range_value)
        min_col, min_row = _column_index(c1), int(r1)
        max_col, max_row = (_column_index(c2) if c2 else min_col) + 1, int(r2) if r2 else int(r1)
    else:
        min_col = min_row = 1
        max_col, max_row = sheet.max_column, sheet.max_row
    rows = []
    for row in sheet.iter_rows(min_row=min_row, max_row=max_row, min_col=min_col, max_col=max_col):
        values = []
        for cell in row:
            value = cell.value
            if value is not None and not formulas and isinstance(value, str) and value.startswith("="):
                value = None
            values.append(value)
        rows.append(values)
    return rows


def cmd_xlsx_read(args):
    if args.file.lower().endswith((".csv", ".tsv")):
        delimiter = "\t" if args.file.lower().endswith(".tsv") else ","
        rows = _read_csv_grid(args.file, delimiter)
    else:
        openpyxl = _openpyxl_module()
        workbook = openpyxl.load_workbook(args.file, read_only=True, data_only=not args.formulas)
        sheet = workbook[args.sheet] if args.sheet else workbook.active
        if sheet is None:
            _die(2, f"sheet '{args.sheet}' not found")
        rows = _sheet_to_rows(sheet, args.range, args.formulas)

    if args.format == "json":
        payload = json.dumps(rows, ensure_ascii=False, indent=2, default=str)
    elif args.format == "md":
        payload = "\n".join("| " + " | ".join("" if v is None else str(v) for v in row) + " |" for row in rows)
    else:
        buffer = []
        for row in rows:
            buffer.append(",".join('"' + str(v).replace('"', '""') + '"' if v is not None else "" for v in row))
        payload = "\n".join(buffer)

    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(payload + "\n")
        print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "rows": len(rows)}))
    else:
        print(payload)


def cmd_xlsx_write(args):
    openpyxl = _openpyxl_module()
    grid = _read_csv_grid(args.csv, args.delimiter)
    if os.path.isfile(args.file):
        workbook = openpyxl.load_workbook(args.file)
    else:
        workbook = openpyxl.Workbook()
    sheet = workbook[args.sheet] if args.sheet and args.sheet in workbook.sheetnames else None
    if sheet is None:
        sheet = workbook.create_sheet(args.sheet) if args.sheet else workbook.active
    c1, r1, _, _ = _parse_range(args.at)
    start_col, start_row = _column_index(c1), int(r1)
    for offset_row, row in enumerate(grid):
        for offset_col, value in enumerate(row):
            converted = value
            if args.eval_numbers:
                try:
                    converted = float(value) if "." in value else int(value)
                except ValueError:
                    converted = value
            sheet.cell(row=start_row + offset_row, column=start_col + offset_col + 1, value=converted)
    workbook.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "rows_written": len(grid)}))


# ---------------------------------------------------------------- pptx

def _pptx_module():
    try:
        from pptx import Presentation
    except ImportError:
        _die(4, "missing dependency: python-pptx. Install with pip install python-pptx.")
    from pptx.util import Inches, Pt

    return Presentation, Inches, Pt


def cmd_pptx_info(args):
    Presentation, _, _ = _pptx_module()
    presentation = Presentation(args.file)
    slides = []
    for index, slide in enumerate(presentation.slides, start=1):
        title = ""
        if slide.shapes.title is not None:
            title = slide.shapes.title.text or ""
        slides.append({"slide": index, "title": title, "shapes": len(slide.shapes)})
    print(json.dumps({"slides": len(slides), "detail": slides}, ensure_ascii=False, indent=2))


def cmd_pptx_read(args):
    Presentation, _, _ = _pptx_module()
    presentation = Presentation(args.file)
    lines = []
    for index, slide in enumerate(presentation.slides, start=1):
        lines.append(f"## Slide {index}")
        for shape in slide.shapes:
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    text = "".join(run.text for run in paragraph.runs).strip()
                    if text:
                        lines.append(text)
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                lines.append(f"[notes] {notes}")
    text = "\n".join(lines)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(text + "\n")
        print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "chars": len(text)}))
    else:
        print(text)


def _add_outline_slide(presentation, title, bullets):
    _, Inches, _ = _pptx_module()
    layout = presentation.slide_layouts[1] if len(presentation.slide_layouts) > 1 else presentation.slide_layouts[0]
    slide = presentation.slides.add_slide(layout)
    if slide.shapes.title is not None:
        slide.shapes.title.text = title
    if bullets and len(slide.placeholders) > 1:
        body = slide.placeholders[1]
        text_frame = body.text_frame
        text_frame.text = bullets[0]
        for bullet in bullets[1:]:
            paragraph = text_frame.add_paragraph()
            paragraph.text = bullet


def cmd_pptx_create(args):
    Presentation, _, _ = _pptx_module()
    presentation = Presentation()
    blocks = parse_markdown_blocks(_read_text_source(args.outline))
    current_title, current_bullets = "Title", []
    slides = 0

    def flush():
        nonlocal slides
        _add_outline_slide(presentation, current_title, current_bullets)
        slides += 1

    for block in blocks:
        if block["kind"] == "heading" and block["level"] <= 2:
            if current_bullets or slides:
                flush()
            current_title, current_bullets = block["text"], []
        elif block["kind"] in ("bullet", "numbered"):
            current_bullets.append(block["text"])
        elif block["kind"] == "paragraph":
            current_bullets.append(block["text"])
    flush()
    presentation.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "slides": slides}))


def cmd_pptx_add_slide(args):
    Presentation, _, _ = _pptx_module()
    presentation = Presentation(args.file)
    _add_outline_slide(presentation, args.title, args.bullet or [])
    presentation.save(args.output)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output)}))




# ---------------------------------------------------------------- xmind (xmind-zen zip)

XMIND_MANIFEST = {
    "fileManifest": {"creator": "piwork office-documents"}
}


def _xmind_topic(node):
    title = node.get("title", "")
    children = node.get("children", {}).get("attached", []) if isinstance(node.get("children"), dict) else []
    return title, children


def _xmind_outline(node, depth, lines):
    title, children = _xmind_topic(node)
    if depth >= 0:
        lines.append("  " * depth + "- " + str(title))
    for child in children:
        _xmind_outline(child, depth + 1, lines)


def _parse_outline_text(text):
    """Parse a markdown outline (headings + bullets) into a nested tree.

    `#` heading level maps to depth (h1 = 0); list items nest by their
    indentation, relative to the nearest preceding heading.
    """
    root = {"title": "中心主题", "children": {"attached": []}}
    stack = [(-1, root)]
    list_base = None
    list_anchor_depth = None
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped:
            continue
        heading = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if heading:
            depth = len(heading.group(1)) - 1
            title = heading.group(2).strip()
            list_base = None
            list_anchor_depth = None
        else:
            indent = len(raw) - len(raw.lstrip(" "))
            title = re.sub(r"^[-*+]\s+", "", stripped)
            title = re.sub(r"^\d+[.)]\s*", "", title)
            if not title:
                continue
            if list_base is None:
                list_base = indent
                # 列表挂载点：进入列表前栈里最深的一层；同层列表项共享它
                list_anchor_depth = stack[-1][0] if stack else 0
            depth = list_anchor_depth + (indent - list_base) // 2 + 1
        node = {"title": title, "children": {"attached": []}}
        while stack and stack[-1][0] >= depth:
            stack.pop()
        stack[-1][1]["children"]["attached"].append(node)
        stack.append((depth, node))
    return root


def _read_outline_text(path):
    if path == "-":
        return sys.stdin.read()
    if not os.path.isfile(path):
        _die(3, f"file not found: {path}")
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def cmd_xmind_read(args):
    if not os.path.isfile(args.file):
        _die(3, f"file not found: {args.file}")
    try:
        with zipfile.ZipFile(args.file) as archive:
            content = json.loads(archive.read("content.json"))
    except Exception as error:  # noqa: BLE001
        _die(3, f"cannot read xmind {args.file}: {error}")
    sheet = content[0] if isinstance(content, list) and content else {}
    root = sheet.get("rootTopic", {})
    lines: list[str] = []
    _xmind_outline(root, -1, lines)
    outline = "\n".join(lines)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(outline + "\n")
        print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "lines": len(lines)}))
    else:
        print(outline)


def cmd_xmind_create(args):
    root = _parse_outline_text(_read_outline_text(args.outline))
    sheet = {
        "id": "sheet1",
        "rootTopic": root,
        "title": root.get("title", "中心主题"),
    }
    content = [sheet]
    payload = json.dumps(content, ensure_ascii=False)
    if os.path.isfile(args.output):
        _die(2, f"output already exists: {args.output} (xmind create never overwrites)")
    os.makedirs(os.path.dirname(os.path.abspath(args.output)) or ".", exist_ok=True)
    with zipfile.ZipFile(args.output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("content.json", payload)
        archive.writestr("metadata.json", json.dumps({"creator": "piwork"}))
        archive.writestr("manifest.json", json.dumps(XMIND_MANIFEST))
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output)}))


def _xmind_find_by_title(node, title):
    if str(node.get("title", "")) == title:
        return node
    children = node.get("children", {}).get("attached", [])
    for child in children:
        hit = _xmind_find_by_title(child, title)
        if hit is not None:
            return hit
    return None


def _xmind_retitle(node, renames):
    changed = 0
    if str(node.get("title", "")) in renames:
        node["title"] = renames[str(node.get("title", ""))]
        changed += 1
    for child in node.get("children", {}).get("attached", []):
        changed += _xmind_retitle(child, renames)
    return changed


def cmd_xmind_edit(args):
    """Batch node edits on a copy: --rename old=new (repeatable), --add-under title=text appends a child."""
    if not os.path.isfile(args.file):
        _die(3, f"file not found: {args.file}")
    try:
        with zipfile.ZipFile(args.file) as archive:
            content = json.loads(archive.read("content.json"))
    except Exception as error:  # noqa: BLE001
        _die(3, f"cannot read xmind {args.file}: {error}")
    sheet = content[0]
    root = sheet["rootTopic"]
    renamed = 0
    added = 0
    for pair in args.rename or []:
        old, _, new = pair.partition("=")
        if not new:
            _die(2, f"invalid --rename '{pair}' (expected old=new)")
        renamed += _xmind_retitle(root, {old: new})
    for pair in args.add_under or []:
        target_title, _, new_title = pair.partition("=")
        if not new_title:
            _die(2, f"invalid --add-under '{pair}' (expected parentTitle=newChildTitle)")
        target = _xmind_find_by_title(root, target_title)
        if target is None:
            _die(2, f"node not found: {target_title}")
        children = target.setdefault("children", {}).setdefault("attached", [])
        children.append({"title": new_title, "children": {"attached": []}})
        added += 1
    if renamed + added == 0:
        _die(2, "no edits matched; check --rename/--add-under values")
    if os.path.isfile(args.output):
        _die(2, f"output already exists: {args.output} (xmind edit never overwrites)")
    with zipfile.ZipFile(args.output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("content.json", json.dumps(content, ensure_ascii=False))
        archive.writestr("metadata.json", json.dumps({"creator": "piwork"}))
        archive.writestr("manifest.json", json.dumps(XMIND_MANIFEST))
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "renamed": renamed, "added": added}))


# ---------------------------------------------------------------- convert (LibreOffice headless)

def cmd_convert(args):
    """Convert legacy binary office formats to OOXML with LibreOffice headless."""
    soffice = shutil.which("soffice") or "/Applications/LibreOffice.app/Contents/MacOS/soffice"
    if not os.path.exists(soffice):
        _die(
            4,
            "LibreOffice (soffice) not found; install it (brew install --cask libreoffice) "
            "or re-save the file as .docx/.xlsx/.pptx manually",
        )
    if not os.path.isfile(args.file):
        _die(3, f"file not found: {args.file}")
    extension = os.path.splitext(args.file)[1].lower()
    target_extension = os.path.splitext(args.output)[1].lower()
    if extension == target_extension and not args.force:
        _die(2, f"input and output are both '{extension}'; nothing to convert")
    out_dir = os.path.dirname(os.path.abspath(args.output))
    target_ext = os.path.splitext(args.output)[1].lower().lstrip(".")
    os.makedirs(out_dir, exist_ok=True)
    profile = tempfile.mkdtemp(prefix="piwork-lo-")
    command = [
        soffice,
        "--headless",
        f"-env:UserInstallation=file://{profile}",
        "--convert-to",
        target_ext,
        "--outdir",
        out_dir,
        os.path.abspath(args.file),
    ]
    try:
        completed = subprocess.run(command, capture_output=True, text=True, timeout=180)
    except subprocess.TimeoutExpired:
        _die(4, "LibreOffice conversion timed out (180s)")
    produced = os.path.join(out_dir, f"{os.path.splitext(os.path.basename(args.file))[0]}.{target_ext}")
    if completed.returncode != 0 or not os.path.isfile(produced):
        _die(4, f"conversion failed: {completed.stderr.strip()[:300] or completed.stdout.strip()[:300]}")
    if produced != os.path.abspath(args.output):
        os.replace(produced, os.path.abspath(args.output))
    shutil.rmtree(profile, ignore_errors=True)
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output)}))


# ---------------------------------------------------------------- parser

def build_parser():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    subparsers = parser.add_subparsers(dest="group", required=True)

    docx = subparsers.add_parser("docx", help="Word documents (.docx)")
    docx_sub = docx.add_subparsers(dest="command", required=True)

    sub = docx_sub.add_parser("info", help="paragraph/table/section counts")
    sub.add_argument("--file", required=True)
    sub.set_defaults(func=cmd_docx_info)

    sub = docx_sub.add_parser("read", help="dump document to markdown-ish text")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", help="write to file instead of stdout")
    sub.set_defaults(func=cmd_docx_read)

    sub = docx_sub.add_parser("create", help="create .docx from a markdown file")
    sub.add_argument("--output", required=True)
    sub.add_argument("--md", required=True, help="markdown source path (or '-' for stdin)")
    sub.set_defaults(func=cmd_docx_create)

    sub = docx_sub.add_parser("append", help="append markdown blocks to an existing .docx")
    sub.add_argument("--file", required=True, help="existing docx (kept intact)")
    sub.add_argument("--output", required=True, help="output copy path (do not overwrite the source)")
    sub.add_argument("--md", required=True)
    sub.set_defaults(func=cmd_docx_append)

    sub = docx_sub.add_parser("replace", help="batch text replacement")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", required=True, help="output copy path (do not overwrite the source)")
    sub.add_argument("--find", required=True)
    sub.add_argument("--replace", required=True)
    sub.set_defaults(func=cmd_docx_replace)

    xlsx = subparsers.add_parser("xlsx", help="spreadsheets (.xlsx/.csv/.tsv)")
    xlsx_sub = xlsx.add_subparsers(dest="command", required=True)

    sub = xlsx_sub.add_parser("info", help="sheet/row/col overview")
    sub.add_argument("--file", required=True)
    sub.set_defaults(func=cmd_xlsx_info)

    sub = xlsx_sub.add_parser("read", help="read sheet/range as csv/json/markdown")
    sub.add_argument("--file", required=True)
    sub.add_argument("--sheet", help="sheet name (default active)")
    sub.add_argument("--range", help="cell range like A1:C20")
    sub.add_argument("-f", "--format", choices=["csv", "json", "md"], default="csv")
    sub.add_argument("--formulas", action="store_true", help="keep formulas instead of cached values")
    sub.add_argument("--output", help="write to file instead of stdout")
    sub.set_defaults(func=cmd_xlsx_read)

    sub = xlsx_sub.add_parser("write", help="write a CSV block into a sheet")
    sub.add_argument("--file", required=True, help="existing xlsx (kept intact) or new file path")
    sub.add_argument("--output", required=True, help="output path (do not overwrite the source)")
    sub.add_argument("--sheet", help="target sheet name (created when missing)")
    sub.add_argument("--at", default="A1", help="top-left cell (default A1)")
    sub.add_argument("--csv", required=True, help="CSV file path (or '-' for stdin)")
    sub.add_argument("--delimiter", default=",", help="CSV delimiter (default ',')")
    sub.add_argument("--eval-numbers", action="store_true", help="convert numeric-looking cells to numbers")
    sub.set_defaults(func=cmd_xlsx_write)

    pptx = subparsers.add_parser("pptx", help="presentations (.pptx)")
    pptx_sub = pptx.add_subparsers(dest="command", required=True)

    sub = pptx_sub.add_parser("info", help="slide overview with titles")
    sub.add_argument("--file", required=True)
    sub.set_defaults(func=cmd_pptx_info)

    sub = pptx_sub.add_parser("read", help="dump slide texts and notes")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", help="write to file instead of stdout")
    sub.set_defaults(func=cmd_pptx_read)

    sub = pptx_sub.add_parser("create", help="create .pptx from a markdown outline")
    sub.add_argument("--output", required=True)
    sub.add_argument("--outline", required=True, help="markdown outline path (or '-' for stdin)")
    sub.set_defaults(func=cmd_pptx_create)

    sub = pptx_sub.add_parser("add-slide", help="append one slide")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", required=True, help="output copy path (do not overwrite the source)")
    sub.add_argument("--title", required=True)
    sub.add_argument("--bullet", action="append", help="bullet text (repeatable)")
    sub.set_defaults(func=cmd_pptx_add_slide)

    xmind = subparsers.add_parser("xmind", help="mind maps (.xmind, xmind-zen format)")
    xmind_sub = xmind.add_subparsers(dest="command", required=True)

    sub = xmind_sub.add_parser("read", help="dump the mind map as an indented outline")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", help="write to file instead of stdout")
    sub.set_defaults(func=cmd_xmind_read)

    sub = xmind_sub.add_parser("create", help="create .xmind from an indented markdown outline")
    sub.add_argument("--output", required=True, help="new .xmind path (never overwrites)")
    sub.add_argument("--outline", required=True, help="markdown outline path (or '-' for stdin)")
    sub.set_defaults(func=cmd_xmind_create)

    sub = xmind_sub.add_parser("edit", help="batch node edits (writes a new copy)")
    sub.add_argument("--file", required=True)
    sub.add_argument("--output", required=True, help="output copy path (never overwrites)")
    sub.add_argument("--rename", action="append", help="rename node title: old=new (repeatable)")
    sub.add_argument("--add-under", action="append", help="append child under a node: parentTitle=newChildTitle")
    sub.set_defaults(func=cmd_xmind_edit)

    sub = subparsers.add_parser("convert", help="legacy formats to OOXML via LibreOffice headless")
    sub.add_argument("--file", required=True, help="input (.doc/.xls/.ppt/.wps/.et/...)")
    sub.add_argument("--output", required=True, help="target path with extension (.docx/.xlsx/.pptx/.pdf)")
    sub.add_argument("--force", action="store_true", help="convert even when the input is already OOXML/pdf")
    sub.set_defaults(func=cmd_convert)

    return parser


def main():
    args = build_parser().parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
