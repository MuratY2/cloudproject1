# Atlas / Aircenter reference

The light workspace uses the existing SaaS Design Gallery's Atlas application shell,
whose palette and typography rules are based on its Aircenter clone study.

Frozen source files copied from the local saasdesign repository:

- `atlas.css`: `atlas/style.css`, retained verbatim apart from line endings.
- `atlas.html`: `atlas/index.html`, retained as the shell reference. It is not served.
- `provenance.json`: source hash, selector mappings and explicit layout adaptations.

`tools/design/generate.mjs` embeds the frozen stylesheet and selects declarations
mechanically for auditor-specific element names. It does not retype source visual
values. The recorded layout adaptations arrange the functional database interface,
tables and responsive panes. Application markup and behaviour are adapted for the
auditor; this is a reference-based implementation, not a pixel-identical clone.

Run `npm run design:generate` after changing the mappings, and `npm run design:check`
to verify the committed `design.generated.ts` matches the emitter. Docker compiles
that generated TypeScript directly, with no network font or asset requests. The
reference's declared system-font fallbacks apply when Onest/Geist Mono are not
installed; remote Google Fonts are deliberately not loaded.
