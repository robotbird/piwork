#!/usr/bin/env python3
"""Local PDF reading toolkit for the piwork pdf-reading skill. Read-only.

Subcommands:
  info      Page count, metadata, encryption status
  text      Extract text (-f md|txt, page range, password)
  tables    Extract tables per page to CSV/JSON (pdfplumber)
  images    Extract embedded images into a directory
  render    Render pages to PNG images (dpi control)
  search    Find a keyword with page numbers and context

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
import json  # noqa: E402


def _die(code, message):
    print(f"error: {message}", file=sys.stderr)
    sys.exit(code)


try:
    import pymupdf as fitz  # PyMuPDF (>=1.26 prefers the pymupdf module name)
except ImportError:
    try:
        import fitz  # noqa: F401 — older PyMuPDF
    except ImportError:
        _die(4, "missing dependency: pymupdf. Install with pip install pymupdf (or run through .pi/skill-venv).")

MAX_CONTEXT_CHARS = 400


def _parse_pages(value, page_count):
    """Parse '1-3,5' (1-based, inclusive) into a sorted list of 0-based indexes."""
    if not value:
        return list(range(page_count))
    selected = []
    for part in value.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start, _, end = part.partition("-")
            try:
                start_i, end_i = int(start), int(end)
            except ValueError:
                _die(2, f"invalid page range '{part}'")
        else:
            try:
                start_i = end_i = int(part)
            except ValueError:
                _die(2, f"invalid page '{part}'")
        start_i, end_i = max(1, start_i), min(page_count, end_i)
        if start_i > end_i:
            continue
        selected.extend(range(start_i - 1, end_i))
    if not selected:
        _die(2, "page selection is empty")
    return sorted(set(selected))


def _open_document(args):
    if not os.path.isfile(args.pdf):
        _die(3, f"file not found: {args.pdf}")
    try:
        document = fitz.open(args.pdf)
    except Exception as error:  # noqa: BLE001
        _die(3, f"cannot open PDF {args.pdf}: {error}")
    if document.needs_pass:
        if not args.password:
            _die(3, "PDF is encrypted; provide --password")
        if not document.authenticate(args.password):
            _die(3, "wrong password for encrypted PDF")
    return document


def _ensure_dir(path):
    os.makedirs(path, exist_ok=True)
    return path


def cmd_info(args):
    document = _open_document(args)
    metadata = {key: value for key, value in (document.metadata or {}).items() if value}
    print(
        json.dumps(
            {
                "pages": document.page_count,
                "encrypted": bool(document.needs_pass or document.is_encrypted),
                "metadata": metadata,
            },
            ensure_ascii=False,
        )
    )


def cmd_text(args):
    document = _open_document(args)
    pages = _parse_pages(args.pages, document.page_count)
    chunks = []
    for index in pages:
        page = document[index]
        body = page.get_text("text").strip()
        if args.format == "md":
            header = f"\n\n---\n\n## Page {index + 1}\n" if args.page_headers else "\n\n"
            chunks.append(f"{header}{body}" if body else header.rstrip())
        else:
            chunks.append(body)
    output = ("\n" if args.format == "txt" else "").join(chunks).strip() or "(no extractable text)"
    if args.output:
        os.makedirs(os.path.dirname(os.path.abspath(args.output)) or ".", exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(output + "\n")
        print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "pages": len(pages), "chars": len(output)}))
    else:
        print(output)


def cmd_tables(args):
    try:
        import pdfplumber
    except ImportError:
        _die(4, "missing dependency: pdfplumber. Install with pip install pdfplumber.")
    selected = None
    with pdfplumber.open(args.pdf, password=args.password or "") as pdf, open(args.output, "w", encoding="utf-8") as handle:
        page_count = len(pdf.pages)
        selected = _parse_pages(args.pages, page_count)
        found = 0
        if args.json:
            results = []
            for index in selected:
                for table in pdf.pages[index].extract_tables():
                    found += 1
                    results.append({"page": index + 1, "table": table})
            json.dump({"tables": results}, handle, ensure_ascii=False, indent=2)
        else:
            handle.write("page,row_index,cells\n")
            for index in selected:
                for number, table in enumerate(pdf.pages[index].extract_tables()):
                    found += 1
                    for row_index, row in enumerate(table):
                        cells = '"' + '","'.join(str(cell or "").replace('"', '""') for cell in row) + '"'
                        handle.write(f"{index + 1},{number},{cells}\n")
    print(json.dumps({"ok": True, "output": os.path.abspath(args.output), "tables": found}))


def cmd_images(args):
    document = _open_document(args)
    pages = _parse_pages(args.pages, document.page_count)
    _ensure_dir(args.output_dir)
    saved = 0
    for index in pages:
        for number, info in enumerate(document[index].get_images(full=True)):
            reference = info[0]
            try:
                pixmap = fitz.Pixmap(document, reference)
                if pixmap.colorspace and pixmap.colorspace.n > 3:
                    pixmap = fitz.Pixmap(fitz.csRGB, pixmap)
                name = f"p{index + 1:03d}-img{number:02d}.png"
                pixmap.save(os.path.join(args.output_dir, name))
                saved += 1
            except Exception:  # noqa: BLE001
                continue
    print(json.dumps({"ok": True, "output_dir": os.path.abspath(args.output_dir), "images": saved}))


def cmd_render(args):
    document = _open_document(args)
    pages = _parse_pages(args.pages, document.page_count)
    _ensure_dir(args.output_dir)
    zoom = args.dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)
    saved = 0
    for index in pages:
        pixmap = document[index].get_pixmap(matrix=matrix)
        name = f"page-{index + 1:03d}.png"
        pixmap.save(os.path.join(args.output_dir, name))
        saved += 1
    print(json.dumps({"ok": True, "output_dir": os.path.abspath(args.output_dir), "pages": saved, "dpi": args.dpi}))


def cmd_search(args):
    document = _open_document(args)
    needle = args.keyword
    hits = []
    for index in range(document.page_count):
        text = document[index].get_text("text")
        lowered = text.lower()
        start = 0
        while True:
            position = lowered.find(needle.lower(), start)
            if position == -1:
                break
            left = max(0, position - 120)
            right = min(len(text), position + len(needle) + 120)
            snippet = " ".join(text[left:right].split())[:MAX_CONTEXT_CHARS]
            hits.append({"page": index + 1, "snippet": snippet})
            start = position + len(needle)
            if len(hits) >= args.limit:
                break
        if len(hits) >= args.limit:
            break
    print(json.dumps({"keyword": needle, "hits": len(hits), "results": hits}, ensure_ascii=False, indent=2))


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    subparsers = parser.add_subparsers(dest="command", required=True)

    def add_pdf(sub):
        sub.add_argument("pdf", help="input PDF path")
        sub.add_argument("--password", help="password for encrypted PDFs")

    sub = subparsers.add_parser("info", help="page count / metadata / encryption status")
    add_pdf(sub)
    sub.set_defaults(func=cmd_info)

    sub = subparsers.add_parser("text", help="extract text to stdout or a file")
    add_pdf(sub)
    sub.add_argument("-f", "--format", choices=["md", "txt"], default="md")
    sub.add_argument("--pages", help='page selection like "1-3,5" (default all)')
    sub.add_argument("--page-headers", action="store_true", help="add '## Page N' headers in md mode")
    sub.add_argument("--output", help="write to this file instead of stdout")
    sub.set_defaults(func=cmd_text)

    sub = subparsers.add_parser("tables", help="extract tables to CSV or JSON")
    add_pdf(sub)
    sub.add_argument("--pages", help='page selection like "1-3,5" (default all)')
    sub.add_argument("--json", action="store_true", help="JSON output instead of CSV")
    sub.add_argument("--output", required=True, help="output .csv/.json path")
    sub.set_defaults(func=cmd_tables)

    sub = subparsers.add_parser("images", help="extract embedded images")
    add_pdf(sub)
    sub.add_argument("--pages", help="limit to pages like '1-3'")
    sub.add_argument("--output-dir", required=True)
    sub.set_defaults(func=cmd_images)

    sub = subparsers.add_parser("render", help="render pages to PNG")
    add_pdf(sub)
    sub.add_argument("--pages", help="limit to pages like '1-3'")
    sub.add_argument("--dpi", type=int, default=150)
    sub.add_argument("--output-dir", required=True)
    sub.set_defaults(func=cmd_render)

    sub = subparsers.add_parser("search", help="keyword search with page numbers")
    add_pdf(sub)
    sub.add_argument("--keyword", required=True)
    sub.add_argument("--limit", type=int, default=30)
    sub.set_defaults(func=cmd_search)

    return parser


def main():
    args = build_parser().parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
