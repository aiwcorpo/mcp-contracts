# CC-283, withdrawn from 9.0.0

Per-account connection values, ResolvedCredential.connection, the X-MCP-Connection-Config header and connectionSecret were withdrawn on
2026-12-11 together with the connector hub (CONTRACT_CHANGES.md, CC-283). These are its vectors; the reference is
withdrawn/cc-282/scripts/lib/hub-connection.mjs. They are not part of the npm package or the jar and no test reads them.
