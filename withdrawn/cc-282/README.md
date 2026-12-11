# CC-282, withdrawn from 9.0.0

The broker adapter hub (generic OAuth profile, extended whoami, declared connection parameters) was withdrawn on 2026-12-11: the
connector hub is not part of 9.0.0 (CONTRACT_CHANGES.md, CC-282). These are its vectors (hub-systems) and scripts/lib/hub-connection.mjs,
which CC-283 shares. The OpenAPI and schema changes are in commit cf8f043 only. They are not part of the npm package or the jar and no
test reads them.
