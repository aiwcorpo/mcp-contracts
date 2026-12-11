# CC-284, withdrawn from 9.0.0

One inputSchema rule for manifests and the foreign catalog (bounded maps, anyOf/oneOf unions, the flattening of foreign schemas and
the two ForeignSchemaLimits fields) was withdrawn on 2026-12-11, together with the rest of the connector hub line (CONTRACT_CHANGES.md,
CC-284). The rules input-schema-closed and input-schema-no-combinators are as they were before commit cf8f043.

The vectors under test-vectors/ (manifests, foreign-catalog, foreign-schema-flatten) and the reference versions in scripts/lib/ are
the ones of that commit, kept in case the entry returns; the Java side (ManifestRules) is in cf8f043 only. They are not part of the
npm package or the jar and no test reads them.
