package uz.tingeai.argon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uz.tingeai.argon.llm.LocalModelManager
import uz.tingeai.argon.util.Money
import java.io.File

class LocalModelManagerTest {
    @Test
    fun parsesPinnedQwen3CatalogAndComputesSha256() {
        val sampleJson = """
            {
              "models": [
                {
                  "id": "qwen3-1.7b-q4_k_m",
                  "kind": "LLM",
                  "url": "https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2d528a760970442092f6bf1e55c3b659eb/Qwen3-1.7B-Q4_K_M.gguf",
                  "sha256": "d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5",
                  "size_bytes": 1282439264,
                  "license": "Apache-2.0",
                  "source": "huggingface.co/ggml-org/Qwen3-1.7B-GGUF"
                }
              ]
            }
        """.trimIndent()

        val entry = LocalModelManager.parseLlmCatalogEntry(sampleJson)
        assertNotNull(entry)
        assertEquals("qwen3-1.7b-q4_k_m", entry!!.id)
        assertEquals(1282439264L, entry.sizeBytes)
        assertEquals(
            "d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5",
            entry.sha256
        )

        val tmp = File.createTempFile("tinge_sha_test", ".bin")
        try {
            tmp.writeBytes("tinge-qwen3-test".toByteArray(Charsets.UTF_8))
            val hex = LocalModelManager.computeSha256Hex(tmp)
            assertEquals(64, hex.length)
            assertTrue(hex.all { it in '0'..'9' || it in 'a'..'f' })
        } finally {
            tmp.delete()
        }
    }

    @Test
    fun clampsMobileThreadRecommendationAndFormatsUzs() {
        val lowCore = LocalModelManager.recommendMobileLlmParams(4)
        assertEquals(2u, lowCore.nThreads)
        assertEquals(4u, lowCore.nThreadsBatch)
        assertEquals(1024u, lowCore.nCtx)
        assertEquals(0.0f, lowCore.temperature)

        val eightCore = LocalModelManager.recommendMobileLlmParams(8)
        assertEquals(4u, eightCore.nThreads)
        assertEquals(6u, eightCore.nThreadsBatch)

        val manyCore = LocalModelManager.recommendMobileLlmParams(16)
        assertEquals(4u, manyCore.nThreads)
        assertEquals(6u, manyCore.nThreadsBatch)

        assertEquals("50 000 сум", Money.formatTiyinToUzs(5_000_000L))
        assertEquals("120 000 сум", Money.formatTiyinToUzs(12_000_000L))
    }
}
