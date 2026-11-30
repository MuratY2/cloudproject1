# Supabase audit scope and comparison

Research and implementation notes, 16 October 2026. Product descriptions below reflect their public documentation, not an independent validation of their scanners. No target URLs, keys or scan results were submitted to these products.

## Similar tools and useful lessons

| Tool | Documented checks | Lesson for this auditor |
| --- | --- | --- |
| [RowShield](https://rowshield.dev/) | Its public URL scan checks anonymous table reads and browser-exposed service-role keys. A connected audit adds RLS policy checks, storage configuration, policy performance and drift. | Clearly distinguish public evidence from checks requiring project access. Keep readable tables and actions prominent. |
| [Sentrail](https://sentrail.dev/integrations/supabase-security) | Describes RLS coverage, policy review, Supabase advisor findings and repository credential exposure through connected providers. | Show evidence, missing coverage and suggested next steps rather than a misleading security score. |
| [GuardLayer](https://www.guardlayer.io/) | Advertises repository scanning for exposed keys, missing RLS, unauthenticated Server Actions and risky query flows, integrated with pushes. | Repository analysis complements a deployed URL scan; compiled public bundles cannot reveal every server-side issue. |
| [Supabase Advisors](https://supabase.com/docs/guides/observability/advisors) | First-party checks include disabled RLS, overly permissive policies, security-definer views, mutable function search paths, exposed sensitive columns and storage listings. | These owner-side checks are the next source of stronger evidence about configuration. Public read success alone cannot identify the underlying policy or grant. |

## What is available now

1. **Public keys and privileged key matches.** Searches fetched HTML and scripts for anon and service-role JWTs, `sb_publishable_*`, and `sb_secret_*`. The full inventory is shown only to the signed-in user. A prominent warning identifies privileged matches. JWT role labels are decoded, not signature-verified. Keys can belong to different projects. A missing match does not prove no leaked key exists. Privileged keys are never used for probes.
2. **Anonymous table access.** Discovers advertised schema, code references, common candidates and API hints, then makes count-only checks. Readable, denied, empty/filtered, unknown, unchecked and unmatched results stay distinct. This cannot enumerate every hidden table or establish whether RLS is enabled.
3. **Explicit row fetching.** Each readable/empty table has Fetch rows and Check limits buttons. Choose a row count, inspect rows, advance offsets and download fetched JSON. Observed column names update the overview. Potentially sensitive field names get a review hint; this heuristic does not classify cell contents or prove a breach. Public reference data may be intentional.
4. **Small repeated-read diagnostic.** Choose 2, 5 or 10 sequential GETs, reading at most one row each, 500 ms apart. The same anonymous table endpoint and offset are requested each time, with a no-cache request directive. This does not guarantee the database executed each read. Results show target HTTP status, duration, response bytes and Retry-After. HTTP 429 confirms an observed rate-limit response; 401/403 establishes denied access without identifying its cause. No observed block does not prove absent rate limiting.
5. **Storage and function evidence.** Checks anonymous root listing for discovered buckets. Empty results cannot prove object privacy. Lists discovered RPC names without executing potentially mutating functions. These remain under More database evidence.

The repeated-read diagnostic discards row contents. It stops on errors/blocks, unexpected row arrays, a 15-second deadline or a 512 KB aggregate response budget; each response is capped at 64 KB. Ordinary fetches remain capped at 10,000 rows, 5 MB and 30 seconds. Both use the same instance-wide 20-upstream-requests/minute budget and one-operation lock. The dashboard's own HTTP 429 is explicitly distinguished from a target HTTP 429. This is a limited diagnostic, not a load test or a measurement of database CPU/cost.

## Checks that need additional evidence

The most useful next extension would be an explicitly connected, read-only owner mode. It should inspect catalog RLS flags, policies, table/view/function grants, SECURITY DEFINER behavior and function search paths, plus Supabase Advisor output. Authenticated role fixtures would then test own-row access and cross-tenant isolation. Repository scanning could inspect migrations, server-only secrets and authentication at application routes. None of these checks is claimed by the current public URL mode.

[Supabase's RLS guide](https://supabase.com/docs/guides/database/postgres/row-level-security) explains role/policy access. [Securing your API](https://supabase.com/docs/guides/api/securing-your-api) describes additional protections. Its database-backed pre-request rate-limiter example applies to writes: GET/HEAD run read-only and cannot record counters that way. A read-rate control needs an appropriate gateway/application mechanism, with attention to whether a direct Data API URL bypasses it. Do not infer a Data API rate limit from an Auth endpoint's limits, or infer unlimited access from a handful of successful requests.

## Reproduce the implementation

- UI and action handlers: `src/web/page.ts`.
- Shared fetch budget, locking and diagnostic: `src/server/row-reader.ts`.
- Protected, current-scan-bound endpoint: `POST /api/repeat-reads` in `src/server/server.ts`.
- Style source mappings: `tools/design/generate.mjs`; run `npm run design:generate` after changes.
- Validation: `npm run typecheck`, `npm run design:check`, `npm test`. Automated tests use synthetic fixtures, including upstream 429/403, Retry-After, invalid inputs, shared budgets, concurrent reads and deadline handling.
- Commit and push `main` to trigger the existing Docker build and Cloud Run deployment. Check the commit/build succeeded and the live release label changed.
