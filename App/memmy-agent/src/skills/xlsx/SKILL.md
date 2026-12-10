---
name: xlsx
description: Create, inspect, edit, recalculate, validate, render, and deliver Excel workbooks while preserving formulas, formatting, drawings, links, macros, and metadata.
---

# Workbook workflow

Trigger for `.xlsx`, `.xlsm`, `.xltx`, `.csv`, and `.tsv` workbooks or requests
to create, read, edit, clean, format, calculate, chart, or convert them. Do
not use it for ordinary documents, web pages, databases, or live external
spreadsheet APIs.

1. Copy an existing workbook to a unique temporary directory and inspect it
   with `scripts/inspect_workbook.mjs --input <file> --json` before editing.
2. Preserve formulas, cached values, styles, merges, tables, filters,
   validations, conditional formatting, charts, images, shapes, comments,
   hidden sheets, links, macros, and metadata. Only modify the requested
   cells or objects.
3. After adding or changing formulas run
   `scripts/recalculate_workbook.mjs --input <file> --output <file>
   --json`. A completed recalculation with formula errors is reported as
   `errors_found`; a conversion or process failure is a separate failure.
4. Run `scripts/check_workbook.mjs <file> --json`; use `--allow-lossy` only
   when the caller explicitly accepts the listed loss. The checker does not
   use PPTX or XSD data.
5. Render with `scripts/render_with_office.mjs <file> --output-dir <dir>` and
   inspect every sheet/page. Reopen the output and verify formulas, cached
   values, objects, and that the original hash is unchanged.

CSV/TSV input requires an explicit encoding, BOM, delimiter, quote, newline,
and malformed-row policy. Never replace formulas with constants unless a
static export was requested. External links, macros, unsupported extensions,
and objects that cannot be safely preserved fail closed.

All commands are standalone Node CLIs. They write stable JSON with `--json`,
diagnostics to stderr, and non-zero status for invalid input, missing Office,
timeout, or unsafe preservation. The bundled renderer is resolved through
`CUBY_OFFICE_RENDERING_ROOT`, the legacy DOCX override during migration, the
packaged Office payload, and the source payload. When none of those exists it
uses a LibreOffice/Poppler installation already present on the machine and
reports it in the `renderer` field, so a system engine is never used silently.
Conversion needs `soffice`; page images additionally need Poppler
(`pdftoppm`). A partial installation is reported by naming the missing tool.

See `references/workbook-workflow.md`, `references/formula-recalculation.md`,
and `references/layout-and-preservation.md` for the full SOP.

## Delivery gate

Rendering is not verification. A workbook is deliverable only when every
rendered sheet has actually been looked at.

1. Render the file you intend to deliver with
   `scripts/render_with_office.mjs --input <file> --output-dir <dir>` and list
   the `sheet-<N>.png` images it produced.
2. Open **every** sheet image with `read_file` and look at it. Do not infer a
   sheet's appearance from its cell values, its JSON inspection output, or a
   neighbouring sheet. Column widths, merged cells, and number formats that
   read correctly in data routinely clip or collide on the rendered page.
3. Fix what you see, then re-render. **Any edit invalidates the previous
   review** — sheets already inspected must be inspected again against the new
   render.
4. Deliver only when the latest render has no unreviewed sheet and no known
   defect.

Reopening the workbook and confirming the original hash is unchanged proves
preservation, not appearance; both are required. When formulas were added or
changed, the render must come from the recalculated file — a render of the
pre-recalculation workbook shows stale cached values and is not evidence.

State which sheets you reviewed and what you checked when you deliver. If the
renderer is unavailable, complete `check_workbook.mjs`, deliver, and say
plainly that visual QA was not performed — a missing renderer is never a
passed check.
