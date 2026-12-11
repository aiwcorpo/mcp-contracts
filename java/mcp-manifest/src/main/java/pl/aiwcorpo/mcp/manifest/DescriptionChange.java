package pl.aiwcorpo.mcp.manifest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Whether the gateway approves a pending definition by itself because only its title and description differ from the approved one (setting
 * autoAcceptDescriptionChanges). The comparison is the RFC 8785 form of the flat object of the definition hash without {@code title} and
 * {@code description}, taken from the approved and from the pending definition. The twin is {@code scripts/lib/description-change.mjs}; the vectors in
 * {@code test-vectors/description-change} keep them equal.
 */
public final class DescriptionChange {

    private static final List<String> TEXT_MEMBERS = List.of("title", "description");
    private static final Map<String, Integer> RISK_ORDER = Map.of("READ_ONLY", 0, "UPDATE", 1, "DESTRUCTIVE", 2);

    private DescriptionChange() {
    }

    /**
     * @param input {enabled, kind?, server, approved?, pending, approvedRisk?, pendingHint?, riskLowered?, policiesPending?, hiddenCharacters?}, the
     *              vector input; approved and pending are {definition, entry?} and approved may carry its own server
     * @return the decision: autoApprove with the reason, or with both hashes and the changed text members when it is approved
     */
    public static ObjectNode decide(JsonNode input) {
        ObjectNode out = StrictJson.MAPPER.createObjectNode();
        if (!flag(input, "enabled")) {
            return refuse(out, "auto_accept_disabled");
        }
        if (flag(input, "requireMfaForAllApprovals")) {
            return refuse(out, "mfa_required_for_approvals");
        }
        JsonNode approved = input.get("approved");
        if (approved == null || approved.isNull()) {
            return refuse(out, "never_approved");
        }
        String kind = input.path("kind").asText("tool");
        JsonNode pending = input.get("pending");
        JsonNode approvedServer = approved.hasNonNull("server") ? approved.get("server") : input.get("server");
        JsonNode pendingServer = input.get("server");
        String beforeCanonical = canonical(kind, approved, approvedServer);
        String afterCanonical = canonical(kind, pending, pendingServer);
        String approvedHash = hash(kind, approved, approvedServer);
        String pendingHash = hash(kind, pending, pendingServer);
        if (approvedHash.equals(pendingHash)) {
            return refuse(out, "definition_unchanged");
        }
        if (flag(input, "policiesPending")) {
            return refuse(out, "policies_pending");
        }
        if (flag(input, "riskLowered")) {
            return refuse(out, "risk_lowered");
        }
        String from = riskOf(approved, input.get("approvedRisk"));
        String to = riskOf(pending, input.get("pendingHint"));
        if (from != null && to != null && RISK_ORDER.get(to) > RISK_ORDER.get(from)) {
            return refuse(out, "risk_raised");
        }
        boolean ownRisk = pending.has("entry") && pending.get("entry").has("risk");
        if (!ownRisk && from != null && to != null && RISK_ORDER.get(to) < RISK_ORDER.get(from)) {
            return refuse(out, "risk_lowered");
        }
        ObjectNode before = parse(beforeCanonical);
        ObjectNode after = parse(afterCanonical);
        ObjectNode restBefore = withoutText(before);
        ObjectNode restAfter = withoutText(after);
        if (!CanonicalJson.canonicalize(restBefore).equals(CanonicalJson.canonicalize(restAfter))) {
            Set<String> members = new TreeSet<>();
            restBefore.fieldNames().forEachRemaining(members::add);
            restAfter.fieldNames().forEachRemaining(members::add);
            ArrayNode changed = out.putArray("changedMembers");
            for (String member : members) {
                if (!sameMember(restBefore, restAfter, member)) {
                    changed.add(member);
                }
            }
            out.put("autoApprove", false);
            out.put("reason", "definition_changed");
            return out;
        }
        if (flag(input, "hiddenCharacters")) {
            return refuse(out, "hidden_characters");
        }
        if (flag(input, "rateLimited")) {
            return refuse(out, "auto_approve_limited");
        }
        out.put("autoApprove", true);
        out.put("auditReason", "description_change_auto_approved");
        out.put("approvedHash", approvedHash);
        out.put("pendingHash", pendingHash);
        ArrayNode text = out.putArray("changedText");
        for (String member : TEXT_MEMBERS) {
            if (!sameMember(before, after, member)) {
                text.add(member);
            }
        }
        return out;
    }

    /** Only the boolean true counts, as in the JavaScript reference; the string "true" does not. */
    private static boolean flag(JsonNode input, String name) {
        JsonNode value = input.get(name);
        return value != null && value.isBoolean() && value.booleanValue();
    }

    private static ObjectNode refuse(ObjectNode out, String reason) {
        out.put("autoApprove", false);
        out.put("reason", reason);
        return out;
    }

    private static boolean sameMember(JsonNode a, JsonNode b, String member) {
        JsonNode left = a.has(member) ? a.get(member) : StrictJson.MAPPER.nullNode();
        JsonNode right = b.has(member) ? b.get(member) : StrictJson.MAPPER.nullNode();
        return CanonicalJson.canonicalize(left).equals(CanonicalJson.canonicalize(right));
    }

    private static String riskOf(JsonNode side, JsonNode fallback) {
        JsonNode entry = side.get("entry");
        if (entry != null && entry.has("risk")) {
            return entry.get("risk").asText();
        }
        return fallback == null || fallback.isNull() ? null : fallback.asText();
    }

    private static ObjectNode withoutText(ObjectNode flat) {
        ObjectNode copy = flat.deepCopy();
        TEXT_MEMBERS.forEach(copy::remove);
        return copy;
    }

    private static String canonical(String kind, JsonNode side, JsonNode server) {
        String entry = side.has("entry") ? side.get("entry").toString() : "{}";
        String definition = side.get("definition").toString();
        String system = server.get("system").asText();
        String credential = server.get("credential").toString();
        return "tool".equals(kind)
                ? DefinitionHash.canonicalInput(definition, entry, system, credential)
                : DefinitionHash.canonicalPrimitiveInput(kind, definition, entry, system, credential);
    }

    private static String hash(String kind, JsonNode side, JsonNode server) {
        String entry = side.has("entry") ? side.get("entry").toString() : "{}";
        String definition = side.get("definition").toString();
        String system = server.get("system").asText();
        String credential = server.get("credential").toString();
        return "tool".equals(kind)
                ? DefinitionHash.compute(definition, entry, system, credential)
                : DefinitionHash.computePrimitive(kind, definition, entry, system, credential);
    }

    private static ObjectNode parse(String json) {
        try {
            return (ObjectNode) StrictJson.MAPPER.readTree(json);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
