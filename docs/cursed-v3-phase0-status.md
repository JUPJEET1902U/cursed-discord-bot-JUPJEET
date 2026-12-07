# CURSED V3 foundation development checkpoint

This branch integrates the supplied Phase 0 continuation implementation against the pinned main baseline. Development only; do not deploy or merge yet.

- Source package reported 26 passing targeted tests, including mocked entrypoint tests and one pre-existing session test. Previous independent review reproduced 21 component tests. The full GitHub checkout regression suite has not been run.
- Delivery deduplication is process-local and bounded; legitimate deliveries may be rejected at capacity.
- Remaining: persistent payment replay protection, readiness health, command registration safety, shutdown draining, unified commands and permissions, cache/config hardening, least-privilege invites, dependency audit, complete regression and dashboard build.
- Local Windows synchronization is deferred at the owner's request. Never use production credentials for tests.
- The original local installer is not required for Git checkout integration.
