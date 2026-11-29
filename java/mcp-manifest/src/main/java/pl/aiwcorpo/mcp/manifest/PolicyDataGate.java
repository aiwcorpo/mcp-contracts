package pl.aiwcorpo.mcp.manifest;

import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;

/**
 * The rule that binds a server (7.0.0, push model of CC-249): it evaluates a {@code tools/call} only with policy data at least as new as
 * the revision {@code prv} of the token, and only for policies that the gateway approved. The server never fetches data: the gateway pushes it
 * ({@code POST /.well-known/mcp-policy-data}). A server that holds none, or holds an older revision than {@code prv}, answers
 * {@code 409 policy_data_stale} before it does anything else with the request, so that the gateway pushes and repeats the call once. Every other
 * refusal is the unavailable error of the server (C10 {@code upstream_unavailable}), never an evaluation with older data. The twin is
 * {@code scripts/lib/policy-data-gate.mjs}; the vectors in {@code test-vectors/policy-data-gate} keep them equal.
 */
public final class PolicyDataGate {

    private PolicyDataGate() {
    }

    /**
     * Policy data as the gateway pushed it.
     *
     * @param revision revision of the data (a counter that only increases)
     * @param approvedPoliciesHash {@code approvedPoliciesHash} of the data; empty while nothing is approved
     * @param overridesValid whether every override validated against the composed schema of the server
     */
    public record Data(long revision, Optional<String> approvedPoliciesHash, boolean overridesValid) {
    }

    /**
     * @param allowed whether the call may be evaluated
     * @param reason {@code ok}, {@code policy_data_stale} (the gateway pushes and repeats the call once; answer 409), {@code policies_not_approved},
     *     {@code policies_differ} or {@code overrides_invalid} (final; answer {@code upstream_unavailable})
     */
    public record Decision(boolean allowed, String reason) {
    }

    /**
     * @param ownHash policiesHash the server computes from its own policies and resourceTypes ({@link PoliciesHash})
     * @param held the data the server holds (the last accepted push), or null
     * @param prv revision of the token, if it has one
     */
    public static Decision decide(String ownHash, Data held, OptionalLong prv) {
        return decide(ownHash, held, prv, "tools/call");
    }

    /**
     * The gate covers {@code tools/call} and, since 8.0.0 (CC-259), {@code resources/read}. Any other method (prompts are rendered by the
     * gateway and never reach a server; the lists are not evaluated against policy data) passes.
     *
     * @param method the JSON-RPC method of the request
     */
    public static Decision decide(String ownHash, Data held, OptionalLong prv, String method) {
        if (!"tools/call".equals(method) && !"resources/read".equals(method)) {
            return new Decision(true, "ok");
        }
        if (held == null || (prv.isPresent() && prv.getAsLong() > held.revision())) {
            return new Decision(false, "policy_data_stale");
        }
        if (held.approvedPoliciesHash().isEmpty()) {
            return new Decision(false, "policies_not_approved");
        }
        if (!held.approvedPoliciesHash().get().equals(ownHash)) {
            return new Decision(false, "policies_differ");
        }
        return held.overridesValid() ? new Decision(true, "ok") : new Decision(false, "overrides_invalid");
    }

    /**
     * Policy data of a receiver that has no policies of its own (the connector, the sidecar of an adapter): the revision and the lists of clients.
     *
     * @param revision revision of the data
     * @param allowedClients {@code azp} of the AI clients of people
     * @param allowedAgentClients {@code azp} of the agents
     */
    public record ClientData(long revision, List<String> allowedClients, List<String> allowedAgentClients) {
    }

    /**
     * @param allowed whether the call may go on
     * @param reason {@code ok}, {@code config_missing} (409, connector only), {@code policy_data_stale} (409; the gateway pushes and repeats once) or
     *     {@code policy_forbid} (the client is not in the list of the principal; the answer of a native server for this case)
     */
    public record ClientDecision(boolean allowed, String reason) {
    }

    /**
     * The gate of a receiver without policies. The connector covers {@code tools/call}, {@code resources/read} and {@code prompts/get}, the
     * sidecar of an adapter {@code tools/call}. Order: a configuration is held (connector), the policy data is held and {@code prv} is not above its
     * revision, then the check of the client: {@code azp} of a token without {@code pty} only from {@code allowedClients}, with {@code pty} only from
     * {@code allowedAgentClients}. There is no approved hash, so the policy steps of {@link #decide} do not apply and overrides are ignored.
     * The twin is {@code policyDataGate} of {@code scripts/lib/policy-data-gate.mjs} with {@code receiverMode} connector or adapter.
     *
     * @param connector true for the connector, false for the sidecar of an adapter
     * @param configHeld whether the connector holds a configuration for the server of the path
     * @param pty {@code agent} or {@code delegated} for an agent, empty for a person
     */
    public static ClientDecision decideWithoutPolicies(boolean connector, boolean configHeld, ClientData held, OptionalLong prv, String method, String azp,
            Optional<String> pty) {
        boolean covered = "tools/call".equals(method) || (connector && ("resources/read".equals(method) || "prompts/get".equals(method)));
        if (!covered) {
            return new ClientDecision(true, "ok");
        }
        if (connector && !configHeld) {
            return new ClientDecision(false, "config_missing");
        }
        if (held == null || (prv.isPresent() && prv.getAsLong() > held.revision())) {
            return new ClientDecision(false, "policy_data_stale");
        }
        List<String> list = pty.isEmpty() ? held.allowedClients() : held.allowedAgentClients();
        return list.contains(azp) ? new ClientDecision(true, "ok") : new ClientDecision(false, "policy_forbid");
    }

    /** @return whether data just pushed replaces the data held: only a strictly newer revision does */
    public static boolean acceptRevision(OptionalLong held, long offered) {
        return held.isEmpty() || offered > held.getAsLong();
    }
}
