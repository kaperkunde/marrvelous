# Marrvelous engineering rules

## Reuse first

Check [Common](docs/common.md) and current package exports before implementing a helper or component. Reuse compatible shared code and propose general improvements upstream. Keep domain operations in a framework-free core shared by the UI, MCP and workers.

## Fewer taps is better

Count the taps in every flow and remove those that are not needed. Act as soon as the answer is known, whether the person chose it or it was determined with confidence. Ask only real questions, never ones a novice cannot answer: pick a good default and keep the alternative in Settings. Let people correct mistakes later instead of confirming up front. See the [design rules](design/README.md).

## Responsible external service use

- Serve views from local data. Rendering, navigation, hover, prefetch, polling and playback must never trigger provider requests, including browser requests for remote artwork. Library search queries the local index. Use local placeholders for missing data.
- Route external lookups through one server-side provider layer shared by imports, explicit matching searches, refresh jobs and MCP. Only request missing or due records during those workflows. Avoid searches on every keystroke. Never fan out a request per visible item.
- Persist reusable search results and metadata in SQLite and permitted artwork on disk across restarts. Key searches by provider, normalized query and all result-affecting parameters including language, region, type, year and page. Reuse entities by provider ID, type and locale. Keep secrets out of keys and logs.
- Follow provider terms for retention, attribution, redirects and quotas. Prefer long reuse for stable facts and shorter lifetimes for changing data and empty results. Store fetch time and any validators. Never cache an error as an empty result.
- Let administrators explicitly refresh an item from the UI or MCP. Bypass freshness for that item only. Use conditional requests when supported. Keep manually edited fields, chosen matches and custom artwork intact. A failed refresh preserves usable saved data and reports the failure. No automatic full-library refresh on boot.
- Coalesce concurrent equivalent lookups across workers. Bound concurrency and request rates per provider across the installation. Honor Retry-After, use capped backoff with jitter for transient failures and stop retrying invalid credentials. Do not retry indefinitely.

## Verification

Use a counting fake provider and block live provider traffic in routine tests. Check that opening and revisiting views (including images) makes zero provider calls, even with missing or stale data. Repeated searches and reimports reuse fresh results after restart. Concurrent identical misses share one lookup. Test scoped refresh, rate limits, offline use, preservation of edits and recovery after failure.
