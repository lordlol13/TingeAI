package uz.tingeai.argon.ui.a2ui

import org.json.JSONArray
import org.json.JSONObject

/**
 * Канонический протокол A2UI v0.8 (github.com/a2ui-project/a2ui) на чистом Kotlin + org.json.
 * Не зависит от Android SDK/Compose, поэтому 100% покрывается быстрыми JVM unit-тестами.
 */
sealed class A2UiBoundValue {
    data class LiteralString(val value: String) : A2UiBoundValue()
    data class LiteralNumber(val value: Number) : A2UiBoundValue()
    data class LiteralBoolean(val value: Boolean) : A2UiBoundValue()
    data class Path(val path: String) : A2UiBoundValue()
}

data class A2UiContextBinding(
    val key: String,
    val value: A2UiBoundValue
)

data class A2UiAction(
    val name: String,
    val context: List<A2UiContextBinding> = emptyList()
)

sealed class A2UiComponentKind {
    data class Column(val childrenExplicitList: List<String>) : A2UiComponentKind()
    data class Row(val childrenExplicitList: List<String>) : A2UiComponentKind()
    data class Card(val child: String, val tone: String = "default") : A2UiComponentKind()
    data class Text(val text: A2UiBoundValue, val usageHint: String = "body") : A2UiComponentKind()
    data object Divider : A2UiComponentKind()
    data class Button(
        val child: String,
        val primary: Boolean,
        val action: A2UiAction
    ) : A2UiComponentKind()
    data class TextField(
        val label: A2UiBoundValue,
        val text: A2UiBoundValue
    ) : A2UiComponentKind()
}

data class A2UiComponentNode(
    val id: String,
    val kind: A2UiComponentKind
)

data class A2UiDataEntry(
    val key: String,
    val value: Any
)

sealed class A2UiMessage {
    data class SurfaceUpdate(
        val surfaceId: String,
        val components: List<A2UiComponentNode>
    ) : A2UiMessage()

    data class DataModelUpdate(
        val surfaceId: String,
        val path: String,
        val contents: List<A2UiDataEntry>
    ) : A2UiMessage()

    data class BeginRendering(
        val surfaceId: String,
        val root: String,
        val catalogId: String? = null
    ) : A2UiMessage()

    data class DeleteSurface(
        val surfaceId: String
    ) : A2UiMessage()
}

data class A2UiUserAction(
    val name: String,
    val surfaceId: String,
    val sourceComponentId: String,
    val timestampEpochMs: Long = System.currentTimeMillis(),
    val context: Map<String, Any?> = emptyMap()
)

data class A2UiSurfaceState(
    val surfaceId: String,
    val components: Map<String, A2UiComponentNode> = emptyMap(),
    val dataModel: Map<String, Any?> = emptyMap(),
    val root: String? = null,
    val catalogId: String? = null,
    val ready: Boolean = false
)

class A2UiSurfaceStore {
    private val surfaces = LinkedHashMap<String, MutableSurface>()
    var revision: Long = 0L
        private set

    private class MutableSurface(val surfaceId: String) {
        val components = LinkedHashMap<String, A2UiComponentNode>()
        val dataModel = LinkedHashMap<String, Any?>()
        var root: String? = null
        var catalogId: String? = null
        var ready: Boolean = false

        fun toSnapshot(): A2UiSurfaceState = A2UiSurfaceState(
            surfaceId = surfaceId,
            components = components.toMap(),
            dataModel = deepCopyMap(dataModel),
            root = root,
            catalogId = catalogId,
            ready = ready
        )
    }

    fun getSurface(surfaceId: String): A2UiSurfaceState? {
        return surfaces[surfaceId]?.toSnapshot()
    }

    fun clearSurface(surfaceId: String) {
        if (surfaces.remove(surfaceId) != null) {
            revision += 1L
        }
    }

    fun applyMessages(messages: List<A2UiMessage>) {
        for (msg in messages) {
            when (msg) {
                is A2UiMessage.SurfaceUpdate -> {
                    val s = surfaces.getOrPut(msg.surfaceId) { MutableSurface(msg.surfaceId) }
                    for (comp in msg.components) {
                        s.components[comp.id] = comp
                    }
                }
                is A2UiMessage.DataModelUpdate -> {
                    val s = surfaces.getOrPut(msg.surfaceId) { MutableSurface(msg.surfaceId) }
                    applyDataUpdate(s.dataModel, msg.path, msg.contents)
                }
                is A2UiMessage.BeginRendering -> {
                    val s = surfaces.getOrPut(msg.surfaceId) { MutableSurface(msg.surfaceId) }
                    s.root = msg.root
                    s.catalogId = msg.catalogId
                    s.ready = true
                }
                is A2UiMessage.DeleteSurface -> {
                    surfaces.remove(msg.surfaceId)
                }
            }
        }
        revision += 1L
    }

    fun setPath(surfaceId: String, pointerPath: String, value: Any?) {
        val segments = parsePointerSegments(pointerPath)
        if (segments.isEmpty()) return
        val s = surfaces.getOrPut(surfaceId) { MutableSurface(surfaceId) }
        var cursor: MutableMap<String, Any?> = s.dataModel
        for (i in 0 until segments.size - 1) {
            val seg = segments[i]
            @Suppress("UNCHECKED_CAST")
            val next = cursor[seg] as? MutableMap<String, Any?>
            if (next != null) {
                cursor = next
            } else {
                val created = LinkedHashMap<String, Any?>()
                cursor[seg] = created
                cursor = created
            }
        }
        cursor[segments.last()] = value
        revision += 1L
    }

    fun getPath(surfaceId: String, pointerPath: String): Any? {
        val s = surfaces[surfaceId] ?: return null
        val segments = parsePointerSegments(pointerPath)
        var cursor: Any? = s.dataModel
        for (seg in segments) {
            val map = cursor as? Map<*, *> ?: return null
            cursor = map[seg]
        }
        return cursor
    }

    fun resolveBoundValue(surfaceId: String, bound: A2UiBoundValue): Any? {
        return when (bound) {
            is A2UiBoundValue.LiteralString -> bound.value
            is A2UiBoundValue.LiteralNumber -> bound.value
            is A2UiBoundValue.LiteralBoolean -> bound.value
            is A2UiBoundValue.Path -> getPath(surfaceId, bound.path)
        }
    }

    fun resolveBoundString(surfaceId: String, bound: A2UiBoundValue): String {
        val v = resolveBoundValue(surfaceId, bound)
        return v?.toString().orEmpty()
    }

    fun buildUserAction(
        surfaceId: String,
        componentId: String,
        action: A2UiAction,
        nowMs: Long = System.currentTimeMillis()
    ): A2UiUserAction {
        val resolved = LinkedHashMap<String, Any?>()
        for (binding in action.context) {
            resolved[binding.key] = resolveBoundValue(surfaceId, binding.value)
        }
        return A2UiUserAction(
            name = action.name,
            surfaceId = surfaceId,
            sourceComponentId = componentId,
            timestampEpochMs = nowMs,
            context = resolved
        )
    }

    @Suppress("UNCHECKED_CAST")
    private fun applyDataUpdate(
        rootMap: MutableMap<String, Any?>,
        pointerPath: String,
        contents: List<A2UiDataEntry>
    ) {
        val segments = parsePointerSegments(pointerPath)
        var cursor: MutableMap<String, Any?> = rootMap
        for (seg in segments) {
            val existing = cursor[seg] as? MutableMap<String, Any?>
            if (existing != null) {
                cursor = existing
            } else {
                val created = LinkedHashMap<String, Any?>()
                cursor[seg] = created
                cursor = created
            }
        }
        for (entry in contents) {
            cursor[entry.key] = entry.value
        }
    }

    companion object {
        fun parsePointerSegments(pointerPath: String): List<String> {
            val trimmed = pointerPath.trim()
            if (trimmed.isEmpty() || trimmed == "/") return emptyList()
            return trimmed.split('/')
                .filter { it.isNotEmpty() }
                .map { it.replace("~1", "/").replace("~0", "~") }
        }

        @Suppress("UNCHECKED_CAST")
        private fun deepCopyMap(src: Map<String, Any?>): Map<String, Any?> {
            val out = LinkedHashMap<String, Any?>(src.size)
            for ((k, v) in src) {
                out[k] = when (v) {
                    is Map<*, *> -> deepCopyMap(v as Map<String, Any?>)
                    else -> v
                }
            }
            return out
        }

        fun fromJsonMessages(jsonArrayStr: String): List<A2UiMessage> {
            val arr = JSONArray(jsonArrayStr)
            val result = ArrayList<A2UiMessage>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                when {
                    obj.has("surfaceUpdate") -> {
                        val su = obj.getJSONObject("surfaceUpdate")
                        val surfaceId = su.getString("surfaceId")
                        val compsArr = su.optJSONArray("components") ?: JSONArray()
                        val nodes = ArrayList<A2UiComponentNode>(compsArr.length())
                        for (j in 0 until compsArr.length()) {
                            val cObj = compsArr.optJSONObject(j) ?: continue
                            parseComponentNode(cObj)?.let { nodes.add(it) }
                        }
                        result.add(A2UiMessage.SurfaceUpdate(surfaceId, nodes))
                    }
                    obj.has("dataModelUpdate") -> {
                        val du = obj.getJSONObject("dataModelUpdate")
                        val surfaceId = du.getString("surfaceId")
                        val path = du.optString("path", "/")
                        val contentsArr = du.optJSONArray("contents") ?: JSONArray()
                        val entries = ArrayList<A2UiDataEntry>(contentsArr.length())
                        for (j in 0 until contentsArr.length()) {
                            val eObj = contentsArr.optJSONObject(j) ?: continue
                            val key = eObj.optString("key")
                            if (key.isEmpty()) continue
                            val value: Any? = when {
                                eObj.has("valueString") -> eObj.getString("valueString")
                                eObj.has("valueNumber") -> eObj.get("valueNumber")
                                eObj.has("valueBoolean") -> eObj.getBoolean("valueBoolean")
                                eObj.has("value") -> eObj.get("value")
                                else -> null
                            }
                            if (value != null) {
                                entries.add(A2UiDataEntry(key, value))
                            }
                        }
                        result.add(A2UiMessage.DataModelUpdate(surfaceId, path, entries))
                    }
                    obj.has("beginRendering") -> {
                        val br = obj.getJSONObject("beginRendering")
                        result.add(
                            A2UiMessage.BeginRendering(
                                surfaceId = br.getString("surfaceId"),
                                root = br.optString("root", "root"),
                                catalogId = br.optString("catalogId").takeIf { it.isNotEmpty() }
                            )
                        )
                    }
                    obj.has("deleteSurface") -> {
                        val ds = obj.getJSONObject("deleteSurface")
                        result.add(A2UiMessage.DeleteSurface(ds.getString("surfaceId")))
                    }
                }
            }
            return result
        }

        private fun parseComponentNode(obj: JSONObject): A2UiComponentNode? {
            val id = obj.optString("id")
            val comp = obj.optJSONObject("component") ?: return null
            if (id.isEmpty()) return null
            val kind: A2UiComponentKind = when {
                comp.has("Column") -> {
                    val cfg = comp.getJSONObject("Column")
                    A2UiComponentKind.Column(parseExplicitList(cfg.optJSONObject("children")))
                }
                comp.has("Row") -> {
                    val cfg = comp.getJSONObject("Row")
                    A2UiComponentKind.Row(parseExplicitList(cfg.optJSONObject("children")))
                }
                comp.has("Card") -> {
                    val cfg = comp.getJSONObject("Card")
                    A2UiComponentKind.Card(
                        child = cfg.optString("child"),
                        tone = cfg.optString("tone", "default")
                    )
                }
                comp.has("Text") -> {
                    val cfg = comp.getJSONObject("Text")
                    A2UiComponentKind.Text(
                        text = parseBoundValue(cfg.opt("text")),
                        usageHint = cfg.optString("usageHint", "body")
                    )
                }
                comp.has("Divider") -> A2UiComponentKind.Divider
                comp.has("Button") -> {
                    val cfg = comp.getJSONObject("Button")
                    val actObj = cfg.optJSONObject("action") ?: JSONObject()
                    val ctxArr = actObj.optJSONArray("context") ?: JSONArray()
                    val bindings = ArrayList<A2UiContextBinding>(ctxArr.length())
                    for (i in 0 until ctxArr.length()) {
                        val item = ctxArr.optJSONObject(i) ?: continue
                        val k = item.optString("key")
                        if (k.isNotEmpty()) {
                            bindings.add(A2UiContextBinding(k, parseBoundValue(item.opt("value"))))
                        }
                    }
                    A2UiComponentKind.Button(
                        child = cfg.optString("child"),
                        primary = cfg.optBoolean("primary", false),
                        action = A2UiAction(actObj.optString("name"), bindings)
                    )
                }
                comp.has("TextField") -> {
                    val cfg = comp.getJSONObject("TextField")
                    A2UiComponentKind.TextField(
                        label = parseBoundValue(cfg.opt("label")),
                        text = parseBoundValue(cfg.opt("text"))
                    )
                }
                else -> return null
            }
            return A2UiComponentNode(id = id, kind = kind)
        }

        private fun parseExplicitList(childrenObj: JSONObject?): List<String> {
            val arr = childrenObj?.optJSONArray("explicitList") ?: return emptyList()
            return List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotEmpty() }
        }

        private fun parseBoundValue(raw: Any?): A2UiBoundValue {
            if (raw !is JSONObject) {
                return when (raw) {
                    is Number -> A2UiBoundValue.LiteralNumber(raw)
                    is Boolean -> A2UiBoundValue.LiteralBoolean(raw)
                    else -> A2UiBoundValue.LiteralString(raw?.toString().orEmpty())
                }
            }
            return when {
                raw.has("literalString") -> A2UiBoundValue.LiteralString(raw.getString("literalString"))
                raw.has("literalNumber") -> A2UiBoundValue.LiteralNumber(raw.get("literalNumber") as Number)
                raw.has("literalBoolean") -> A2UiBoundValue.LiteralBoolean(raw.getBoolean("literalBoolean"))
                raw.has("path") -> A2UiBoundValue.Path(raw.getString("path"))
                else -> A2UiBoundValue.LiteralString("")
            }
        }
    }
}
