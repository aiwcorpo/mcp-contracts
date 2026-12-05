package pl.aiwcorpo.mcp.cedar.entities;

import com.cedarpolicy.CedarJson;
import com.cedarpolicy.model.entity.Entity;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

/** Converts vector JSON into the public API types and the API result back into vector JSON. */
final class VectorInputs {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final ObjectMapper CEDAR = CedarJson.objectMapper();
    private static final Map<String, EntityBuilder> BUILDERS = new java.util.concurrent.ConcurrentHashMap<>();

    private VectorInputs() {
    }

    /** Resource types and scope mapping named by a vector: {@code resourceTypes} (paths) and {@code scopeMapping} (path). */
    static EntityBuilder builder(JsonNode vector) {
        String key = vector.get("resourceTypes").toString() + vector.get("scopeMapping").asText();
        return BUILDERS.computeIfAbsent(key, k -> {
            ResourceTypes types = resourceTypes(vector);
            return new EntityBuilder(types, ScopeMapping.fromJson(types,
                    ContractFiles.read(ContractFiles.resolve(vector.get("scopeMapping").asText())), false));
        });
    }

    /** The builder of the vector, with the credential type of the input when it names one. */
    static EntityBuilder builder(JsonNode vector, JsonNode input) {
        EntityBuilder builder = builder(vector);
        return input.has("credentialType") ? builder.withCredentialType(input.get("credentialType").asText()) : builder;
    }

    static ResourceTypes resourceTypes(JsonNode vector) {
        List<ResourceTypeDeclaration> all = new ArrayList<>();
        vector.get("resourceTypes").forEach(path -> all.addAll(
                ResourceTypes.fromJson(ContractFiles.read(ContractFiles.resolve(path.asText()))).declarations()));
        return ResourceTypes.of(all);
    }

    static CedarRequest build(String level, JsonNode input, JsonNode vector) {
        Caller caller = caller(input);
        ToolDescriptor tool = level.startsWith("gateway-") ? null : tool(input);
        Map<String, Object> arguments = level.startsWith("gateway-") ? Map.of() : arguments(input);
        EntityBuilder builder = builder(vector);
        if (input.has("credentialType")) {
            builder = builder.withCredentialType(input.get("credentialType").asText());
        }
        if (vector.has("scopeTypeGrants")) {
            Map<String, List<String>> grants = new java.util.TreeMap<>();
            vector.get("scopeTypeGrants").forEach(entry -> {
                List<String> granted = new ArrayList<>();
                entry.get("types").forEach(t -> granted.add(t.asText()));
                grants.put(entry.get("group").asText(), granted);
            });
            builder = builder.withScopeTypeGrants(grants);
        }
        return switch (level) {
            case "gateway-resource" -> builder.forResourceRead(caller, resourceDescriptor(input.get("resource")), values(input));
            case "gateway-prompt" -> builder.forPromptGet(caller, promptDescriptor(input.get("prompt")));
            case "gateway" -> builder.forToolCall(caller, tool, arguments);
            case "server" -> builder.forResource(caller, tool, arguments, resource(input.get("resource")));
            default -> throw new IllegalArgumentException(level);
        };
    }

    static Caller caller(JsonNode input) {
        JsonNode c = input.get("caller");
        List<String> groups = new ArrayList<>();
        c.get("grp").forEach(g -> groups.add(g.asText()));
        Caller caller = Caller.of(c.get("sub").asText(), c.get("usr").asText(), groups, c.get("azp").asText());
        if (c.has("mfa")) {
            caller = caller.withMfaAge(c.get("mfa").asLong());
        }
        if (c.has("pty")) {
            caller = caller.withPrincipalType(c.get("pty").asText());
        }
        if (c.has("act")) {
            caller = caller.withActor(c.get("act").get("sub").asText());
        }
        return caller;
    }

    static ResourceDescriptor resourceDescriptor(JsonNode r) {
        List<ResourceRef> variables = new ArrayList<>();
        r.get("variables").forEach(v -> variables.add(new ResourceRef(v.get("name").asText(), v.get("type").asText())));
        ResourceDescriptor resource = new ResourceDescriptor(r.get("serverId").asText(), r.get("system").asText(), r.get("name").asText(),
                r.get("uriTemplate").asText(), variables);
        return r.has("additionalGroup") ? resource.withAdditionalGroup(r.get("additionalGroup").asText()) : resource;
    }

    static PromptDescriptor promptDescriptor(JsonNode p) {
        PromptDescriptor prompt = new PromptDescriptor(p.get("serverId").asText(), p.get("system").asText(), p.get("name").asText());
        return p.has("additionalGroup") ? prompt.withAdditionalGroup(p.get("additionalGroup").asText()) : prompt;
    }

    static Map<String, Object> values(JsonNode input) {
        return input.has("values") ? JSON.convertValue(input.get("values"), new TypeReference<Map<String, Object>>() { }) : Map.of();
    }

    static ToolDescriptor tool(JsonNode input) {
        JsonNode t = input.get("tool");
        List<ResourceRef> refs = new ArrayList<>();
        t.get("resourceRefs").forEach(r -> refs.add(new ResourceRef(r.get("argument").asText(), r.get("type").asText())));
        ToolDescriptor tool = new ToolDescriptor(t.get("serverId").asText(), t.get("system").asText(),
                t.get("name").asText(), t.get("risk").asText(), t.get("action").asText(), refs);
        return t.has("additionalGroup") ? tool.withAdditionalGroup(t.get("additionalGroup").asText()) : tool;
    }

    static Map<String, Object> arguments(JsonNode input) {
        return input.has("arguments")
                ? JSON.convertValue(input.get("arguments"), new TypeReference<Map<String, Object>>() { })
                : Map.of();
    }

    static ResolvedResource resource(JsonNode node) {
        Map<String, Object> attrs = node.has("attrs")
                ? JSON.convertValue(node.get("attrs"), new TypeReference<Map<String, Object>>() { })
                : Map.of();
        List<String> scopes = new ArrayList<>();
        node.path("scopes").forEach(s -> scopes.add(s.asText()));
        ResolvedResource resource = ResolvedResource.of(node.get("type").asText(), node.get("id").asText(), attrs).withScopes(scopes);
        return node.has("parent") ? resource.withParent(resource(node.get("parent"))) : resource;
    }

    /** Same shape as the vectors: principal, action, resource, context, entities (Cedar JSON). */
    static ObjectNode toJson(CedarRequest request) throws Exception {
        ObjectNode out = JSON.createObjectNode();
        out.set("principal", uid(request.principal().getType().toString(), request.principal().getId().toString()));
        out.set("action", uid(request.action().getType().toString(), request.action().getId().toString()));
        out.set("resource", uid(request.resource().getType().toString(), request.resource().getId().toString()));
        out.set("context", JSON.readTree(CEDAR.writeValueAsString(request.context())));
        ArrayNode entities = out.putArray("entities");
        for (Entity entity : request.entities()) {
            ObjectNode e = (ObjectNode) JSON.readTree(CEDAR.writeValueAsString(entity));
            if (e.has("tags") && e.get("tags").isEmpty()) {
                e.remove("tags");
            }
            List<JsonNode> parents = new ArrayList<>();
            e.get("parents").forEach(parents::add);
            parents.sort(Comparator.comparing(p -> p.get("type").asText() + "\u0000" + p.get("id").asText()));
            e.putArray("parents").addAll(parents);
            entities.add(e);
        }
        return out;
    }

    private static ObjectNode uid(String type, String id) {
        ObjectNode node = JSON.createObjectNode();
        node.put("type", type);
        node.put("id", id);
        return node;
    }
}
