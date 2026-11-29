package pl.aiwcorpo.mcp.manifest;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Path;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** The Java rule must give what the JavaScript reference gave for every vector. */
class RiskHintVectorTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    static Stream<Path> vectors() {
        return ContractFiles.list("test-vectors/risk-hint", ".json").stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("vectors")
    void hintAndAnnotationsMatchJavaScript(Path file) throws Exception {
        JsonNode v = JSON.readTree(file.toFile());
        JsonNode input = v.get("input");
        String hint = RiskHint.of(input.get("annotations"), input.get("name").asText());
        assertEquals(v.get("expected").get("riskHint").asText(), hint, file::toString);
        Map<String, Boolean> annotations = RiskHint.annotationsFor(hint);
        JsonNode expected = v.get("expected").get("annotations");
        assertEquals(expected.get("readOnlyHint").asBoolean(), annotations.get("readOnlyHint"), file::toString);
        assertEquals(expected.get("destructiveHint").asBoolean(), annotations.get("destructiveHint"), file::toString);
        assertEquals(hint, RiskHint.of(JSON.valueToTree(annotations), input.get("name").asText()), () -> file + ": the annotations written give the same hint");
    }
}
