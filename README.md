# TUZETAI

A local annotation workspace for reviewing Kazakh text and its metadata. Compare an original with a correction proposal, see which words were deleted or added, and save a reviewed version. The workspace keeps manual decisions, automatic decisions, and review history in SQLite.

## Run locally

Requires Node.js 24 or later. There are no package dependencies or API keys.

```bash
npm start
```

Open http://127.0.0.1:4178. A new database includes three examples and is stored in `data/tuzetai.sqlite`. Set `TUZET_DEMO=0` with a fresh `TUZET_DB` path to start empty. The server binds to loopback. Review sessions support document claims and revision checks for local use.

## Review a document

1. Select a queue item and start the review. The two panes show the original and proposed text.
2. Edit the text, title, category, or notes. Save a draft, defer the item, or finish the review.
3. Automatic acceptance checks the imported proposal. It requires fewer than 201 deleted words and fewer than 201 proposal-added words. A draft with manual text changes goes through manual review.
4. Export completed reviews and the activity log as JSON.

Import a UTF-8 JSON array with up to 100 entries per file. Each entry needs a unique `id`, `title`, `original`, and `proposal`. The `category` and `notes` fields are optional. See [demo.json](samples/demo.json) for examples. Correction proposals are supplied at import, so they can come from an editor or a model.

## Samples

The demo contains two short official Kazakh-language excerpts cross-referenced with Qazcorpora, plus one synthetic notice. The OCR errors and correction pairs were constructed for this demo. See [sample provenance](samples/README.md).

## Tests

```bash
npm test
```
