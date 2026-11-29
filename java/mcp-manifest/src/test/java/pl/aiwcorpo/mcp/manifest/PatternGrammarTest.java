package pl.aiwcorpo.mcp.manifest;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.List;
import org.junit.jupiter.api.Test;

class PatternGrammarTest {

    @Test
    void quoteAndControlEscapesAreRefused() {
        for (String pattern : List.of("^\\Q[\\E(a+)+\\Q]\\E$", "^\\Q[\\E(a*)\\1\\Q]\\E$", "^\\Q[\\E(?=a)a\\Q]\\E$", "^a\\Q[\\E|b\\Q]\\E$",
                "^\\c\\(a+\\c\\)+$", "^[\\Q]\\E]$")) {
            assertEquals("quote or control escape", PatternGrammar.violation(pattern), pattern);
        }
        assertNull(PatternGrammar.violation("^[a-z\\-]{1,8}\\.[0-9]$"));
    }

    /** CC-258: the pattern of the GitLab ref and file path types. A separator class that shared "_" with the segment class would overlap. */
    @Test
    void pathPatternOfTheValueOnlyTypesPassesTheGrammar() {
        assertNull(PatternGrammar.violation("^[A-Za-z0-9_](?:[./-][A-Za-z0-9_]|[A-Za-z0-9_])*$"));
        assertEquals("alternatives in a quantified group overlap", PatternGrammar.violation("^[A-Za-z0-9_](?:[._/-][A-Za-z0-9_]|[A-Za-z0-9_])*$"));
    }

    /** the patterns of the arguments of prompts pass the same grammar as the others, and 512 characters is the limit. */
    @Test
    void promptArgumentPatternsHaveTheGrammarAndTheLimit() {
        assertEquals("quantifier applied to a group that contains a quantifier", PatternGrammar.violation("^(a+)+$"));
        assertNull(PatternGrammar.violation("^[^<>{}]{1,256}$"));
        assertEquals("longer than 512 characters", PatternGrammar.violation("^" + "a".repeat(520) + "$"));
    }

    /** the probes of the rule against path traversal in the pattern of a variable of an adapter template. */
    @Test
    void traversalProbesCatchTypicalPatternsAndSpareTheDefault() {
        java.util.function.Predicate<String> accepted = pattern -> ManifestRules.TRAVERSAL_PROBES.stream()
                .anyMatch(probe -> java.util.regex.Pattern.compile(pattern).matcher(probe).matches());
        assertEquals(true, accepted.test("^[A-Za-z0-9._-]{1,128}$"));
        assertEquals(true, accepted.test("^[A-Za-z0-9%]{1,20}$"));
        assertEquals(false, accepted.test("^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$"));
        assertEquals(true, ManifestRules.authorityHasVariable("wiki+https://{host}/x"));
        assertEquals(true, ManifestRules.authorityHasVariable("wiki+http://wiki:{port}/"));
        assertEquals(false, ManifestRules.authorityHasVariable("wiki+file:///pages/{path}"));
        assertEquals(false, ManifestRules.authorityHasVariable("wiki+file:///x/{a}://y"));
    }
}
