# CURSED V3 foundation development checkpoint

This branch integrates the supplied Phase 0 continuation implementation against the pinned main baseline. Development only; do not deploy or merge yet.

- Source package reported 26 passing targeted tests, including mocked entrypoint tests and one pre-existing session test. Previous independent review reproduced 21 component tests. The full GitHub checkout regression suite has not been run.
- Delivery deduplication is process-local and bounded; legitimate deliveries may be rejected at capacity.
- Remaining: persistent payment replay protection, readiness health, command registration safety, shutdown draining, unified commands and permissions, cache/config hardening, least-privilege invites, dependency audit, complete regression and dashboard build.
- Local Windows synchronization is deferred at the owner's request. Never use production credentials for tests.
- The original local installer is not required for Git checkout integration.

## Runtime safety checkpoint

- Health endpoint now returns 503 until Discord and required MongoDB are ready, or while draining; /live is separate.
- Slash registration defaults off; guild registration requires a guild ID, global additionally requires explicit authorization. Existing commands are preserved by per-command upsert. Basic invite omits Administrator; configure permissions per module.
- Shutdown stops accepting HTTP and command deliveries, waits for active command/HTTP operations, then closes Discord and Mongo. Other background tasks still require review; the hard deadline remains.
- New payment events use MongoDB majority-acknowledged unique reservations. Ambiguous failures remain in processing/review for manual reconciliation; no automatic expiry or retry of possibly applied grants. Old in-memory replay keys cannot be migrated retrospectively. Retention and reconciliation procedures need production review. Payment keys do not contain raw payloads. Existing signature checks remain.
- Tests added for these modules; full regression and live database testing pending. No production deploy or main merge.
