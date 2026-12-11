package pl.aiwcorpo.mcp.manifest;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Path;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** The Java rule must give what the JavaScript reference gave for every vector. */
class DescriptionChangeVectorTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    static Stream<Path> vectors() {
        return ContractFiles.list("test-vectors/description-change", ".json").stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("vectors")
    void decisionMatchesJavaScript(Path file) throws Exception {
        JsonNode v = JSON.readTree(file.toFile());
        assertEquals(v.get("expected"), DescriptionChange.decide(v.get("input")), file::toString);
    }
}
