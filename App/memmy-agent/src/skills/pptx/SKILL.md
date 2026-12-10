---
name: pptx
description: Create, inspect, edit, validate, render, and deliver PowerPoint presentations and templates while preserving OOXML structure and user metadata.
---

# PPTX workflow

Use this skill whenever the input or requested output is a `.pptx` or `.potx`
presentation, slide deck, template, slide layout, speaker notes, comments, or
slide conversion. It is not a replacement for ordinary document or image
editing.

## Decide the operation

- For a new deck, create one `pptxgenjs` presentation, set its layout before
  adding slides, and keep charts and tables editable.
- For an existing deck, copy it to a private temporary directory first. Use
  `scripts/inspect`-style OOXML inspection through the checkers, then edit only
  requested parts with `jszip` and XML parsing.
- To duplicate a slide use `scripts/clone_slide.mjs`; do not copy one XML file
  by hand. To remove unused parts use `scripts/prune_orphans.mjs` only after
  the final slide order is established.
- For `.ppt` input, convert a temporary copy with
  `scripts/render_with_office.mjs --headless --convert-to pptx` when the
  bundled Office payload supports it. Conversion failure is a hard failure.

## Required quality sequence

1. Work in a unique temporary directory and leave the source unchanged.
2. Make all slide additions, deletions, and ordering changes.
3. Fill content while preserving theme, notes, comments, media, charts,
   embedded objects, hidden slides, and user metadata.
4. Run `scripts/check_deck.mjs <deck-or-directory> --json`; pass
   `--baseline <template>` only for a template baseline. Use `--auto-repair`
   only for the safe ID/relationship repairs reported by the checker.
5. Render with `scripts/render_with_office.mjs --headless --convert-to pdf
   <deck> --output-dir <dir>` and inspect every page. Create a grid with
   `scripts/make_contact_sheet.mjs --input <deck> --output-dir <dir>
   --prefix <unique-name>` when a compact review is useful.
6. Reopen the output with the checker and confirm page count, notes, media,
   charts, hidden slides, and metadata before delivery.

## Design and content checks

Set a deliberate 16:9 or standard layout before adding slides. Use six-digit
hex colors without alpha in the color field, native bullets, speaker notes,
and editable charts. Keep text left aligned, provide at least 0.5 inch safe
margins, and avoid overflow, overlap, low contrast, placeholder text, and
decorative edge bars. Typical sizes are 36–44 pt titles, 20–24 pt section
titles, 14–16 pt body, and 10–12 pt notes. Font choice and any cross-platform
rendering difference must be recorded in the QA report.

The final scan is case-insensitive for `xxx`, `lorem`, `ipsum`, `TODO`,
`[insert`, and template phrases such as “this … slide/page … layout”. Any
match blocks delivery.

## Script contracts

Every script is a standalone Node CLI with `--help`, stable JSON on
`--json`, non-zero status for missing or invalid inputs, and no shell command
fallback. The renderer resolves the bundled Office payload through
`CUBY_OFFICE_RENDERING_ROOT`, the legacy `CUBY_DOCX_RENDERING_ROOT` during
migration, the packaged `dist/extra-dependencies/office-rendering`, and then
the source directory. Only when every bundled root is rejected does it fall
back to a LibreOffice/Poppler installation already present on the machine
(the standard application directory, then `PATH`), and it names the engine it
picked in its output. A system renderer is never a silent substitution: if you
see one, it is because the bundled payload was absent.

See `references/deck-workflow.md`, `references/ooxml-editing.md`, and
`references/validation-and-rendering.md` for the detailed decision tree and
failure semantics.

## Delivery gate

Rendering is not verification. A deck is deliverable only when every rendered
slide has actually been looked at.

1. Render the file you intend to deliver with
   `scripts/render_with_office.mjs --input <deck> --output-dir <dir>
   --convert-to pdf --headless` and list the `page-<N>.png` images it produced.
2. Open **every** slide image with `read_file` and look at it. Do not infer a
   slide's appearance from its OOXML, its checker output, or a neighbouring
   slide. Text overflow, overlap, and low contrast are invisible to the
   checker and obvious in the image.
3. Fix what you see, then re-render. **Any edit invalidates the previous
   review** — slides already inspected must be inspected again against the new
   render, because a text edit can reflow an entire slide.
4. Deliver only when the latest render has no unreviewed slide and no known
   defect.

A contact sheet from `make_contact_sheet.mjs` is an orientation aid for
spotting gross layout problems across many slides. It downsamples, so it
cannot show clipped text, missing glyphs, or contrast failures — it never
substitutes for opening each page image at full size.

State which slides you reviewed and what you checked when you deliver. If the
renderer is unavailable, complete `check_deck.mjs`, deliver, and say plainly
that visual QA was not performed — a missing renderer is never a passed check.
