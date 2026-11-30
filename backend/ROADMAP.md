# Roadmap

## Current baseline

- Shared CLI/dashboard website and Supabase workflow.
- Visible table overview with readable, denied, empty/filtered, unknown, missing, and unchecked outcomes.
- Count-only automatic table probes; explicit bounded row previews.
- Public credential validation; privileged client-key leak reporting without probing with that key.
- Schema/code-name merging, bounded hint discovery, and explicit table scope.
- Storage root-listing overview and RPC inventory; no RPC execution.
- Conservative SQL templates with no inferred privileged public function.
- Local API protections and disabled target mutation tests.
- Optional REA browser discovery with a verified CDP contract and reported limits.
- Windows browser shutdown through its owned CDP identity, with cleanup warnings separate from findings.
- Quiet default reports with complete JSON diagnostics and separate discovery coverage notes.
- Regression coverage through public CLI/dashboard workflows and owned HTTP fixtures.

## Next: Next.js + Supabase repository overview

Accept a local repository path. Inspect files without executing the repository or installing its dependencies by default.

1. Inventory Next.js routes, server actions, middleware, client/server boundaries, Supabase client factories, and environment-variable references.
2. Parse Supabase migrations and policies to identify intended table access, grants, RLS state changes, Storage policies, and privileged functions.
3. Correlate code references with schema and policy facts. Show precise file locations and uncertainty rather than declaring a vulnerability from a regex match alone.
4. Offer live anonymous count checks as a separate, explicitly scoped verification step against a chosen backend. Compare intended permissions with observed access.
5. Present one overview: resources, access posture, important code paths, findings, evidence, and unverified coverage.

## REA's role to evaluate

Keep deterministic Next.js/Supabase rules in baas-auditor. Evaluate REA as an optional external provider for module relationships, feature traces, built artifacts, source maps, and controlled browser/runtime evidence. Use versioned structured contracts, not grep over prose. Add it where a measured investigation gains coverage or better evidence.

AI can explain findings and help draft reviewed fixes. It should not turn missing evidence into a confident verdict. REA supplies concrete observations to an agent; it is not a universal vulnerability oracle.

## Later

- Local Supabase/Postgres integration tests for real policy behavior and migration templates.
- Signed-in role and cross-user verification with isolated test identities.
- Intentional-public-access allowlists and a useful review workflow.
- Additional providers, including Firebase, after the Supabase/source workflow is reliable.
