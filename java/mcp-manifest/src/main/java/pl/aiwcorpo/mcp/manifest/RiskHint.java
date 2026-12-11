package pl.aiwcorpo.mcp.manifest;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The one rule that turns the annotations and the local name of a foreign tool into a hint of its risk. The connector writes the annotations of the
 * manifest from the result and the gateway computes the hint from the same annotations and name, so both agree and the hash of a tool does not change when
 * a server is taken over from adapter 2.x. The hint is never applied by itself: an approval needs an explicit risk. The twin is
 * {@code scripts/lib/risk-hint.mjs}; the vectors in {@code test-vectors/risk-hint} keep them equal.
 */
public final class RiskHint {

    private static final List<String> DESTRUCTIVE_WORDS = List.of("delete", "drop", "remove", "purge", "truncate", "destroy", "wipe", "erase", "del", "rm",
            "revoke", "unlink", "kill", "terminate", "reset", "clear");

    private RiskHint() {
    }

    /**
     * @param annotations the annotations of the tool or null; a hint that is not a boolean counts as absent
     * @param name the local name, after stripPrefix
     * @return {@code READ_ONLY}, {@code UPDATE} or {@code DESTRUCTIVE}
     */
    public static String of(JsonNode annotations, String name) {
        Boolean destructive = bool(annotations, "destructiveHint");
        Boolean readOnly = bool(annotations, "readOnlyHint");
        String risk;
        if (Boolean.TRUE.equals(destructive)) {
            risk = "DESTRUCTIVE";
        } else if (Boolean.TRUE.equals(readOnly)) {
            risk = "READ_ONLY";
        } else if (Boolean.FALSE.equals(destructive)) {
            risk = "UPDATE";
        } else {
            risk = "DESTRUCTIVE";
        }
        return !"DESTRUCTIVE".equals(risk) && hasDestructiveWord(name) ? "DESTRUCTIVE" : risk;
    }

    /** @return the annotations the connector writes into the manifest for a hint */
    public static Map<String, Boolean> annotationsFor(String risk) {
        return switch (risk) {
            case "READ_ONLY" -> Map.of("readOnlyHint", true, "destructiveHint", false);
            case "UPDATE" -> Map.of("readOnlyHint", false, "destructiveHint", false);
            default -> Map.of("readOnlyHint", false, "destructiveHint", true);
        };
    }

    private static Boolean bool(JsonNode annotations, String member) {
        JsonNode value = annotations == null ? null : annotations.get(member);
        return value != null && value.isBoolean() ? value.asBoolean() : null;
    }

    /** Words of the name: a split at a lower to upper case boundary, lower case, then a split at every character outside a-z (digits too). */
    private static boolean hasDestructiveWord(String name) {
        String spaced = name.replaceAll("([a-z])([A-Z])", "$1 $2").toLowerCase(Locale.ROOT);
        for (String word : spaced.split("[^a-z]+")) {
            if (word.isEmpty()) {
                continue;
            }
            if (DESTRUCTIVE_WORDS.contains(word) || (word.endsWith("s") && DESTRUCTIVE_WORDS.contains(word.substring(0, word.length() - 1)))) {
                return true;
            }
        }
        return false;
    }
}
