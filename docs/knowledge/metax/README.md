# MetaX official documentation supplement

This module integrates the user-selected MetaX documentation center into the
project's local knowledge base. The canonical entry is `index.md`.

## Contract

- `sources/catalog.json` records observed document-center links and versions.
- `sources/manifest.json` records reviewed source URLs, retrieval time and content
  hashes. Summaries are locally authored; original manuals remain at their URLs.
- `wiki/` contains bounded, source-linked guidance with explicit version,
  precision and hardware limits. Documentation is not hardware-test evidence.
- `build-supplement.py` renders the maintained summaries, manifest, navigation
  and experience pack from the reviewed source identities. It has no network,
  Runtime or benchmark side effects. Edit its summaries before regenerating.
- `experience-pack.json` contains four ordinary Experience API request bodies for
  C500 GEMM. It does not use the KernelWiki importer, whose provenance is fixed to
  the separate mit-han-lab repository.
- `verify-pack.mjs` validates source linkage, the real experience contract,
  selection and negative target cases without hardware, models or state writes.
- `import-pack.mjs` uses the production HTTP Experience API with explicit URL and
  project identity, preserves existing records, and writes an import receipt.
  It must not start/resume Missions or modify persisted state files directly.

Changes stay within documentation/data and bounded support scripts. Preserve
the independent NVIDIA KernelWiki, existing benchmark evidence and test matrix.
No source here grants publication qualification or proves a performance gain.
