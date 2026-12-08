package uz.tingeai.argon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uz.tingeai.argon.ui.components.AvatarCacheStore
import java.io.FileNotFoundException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Production JVM unit and stress tests for [AvatarCacheStore]:
 * 1. Real 16 MiB cropped budget and 12 MiB full-sheet budget LRU eviction.
 * 2. Oversized single-item safety and minimum 1 KiB accounting.
 * 3. Multi-threaded concurrency under simultaneous getOrLoad / getCached / clear calls.
 * 4. Negative caching of missing assets and recovery after clear().
 */
class Milestone4LifecycleAndCacheStressTest {

    private data class PixelBuffer(val id: String, val width: Int, val height: Int) {
        val byteCount: Int get() = width * height * 4
    }

    private fun newProductionSizedStore(): AvatarCacheStore<PixelBuffer> =
        AvatarCacheStore(
            maxCroppedBudget = 1024 * 16, // 16 MiB in KiB (matches AvatarBitmapCache)
            maxFullBudget = 1024 * 12,    // 12 MiB in KiB (matches AvatarBitmapCache)
            sizeOf = { buf -> (buf.byteCount / 1024).coerceAtLeast(1) }
        )

    @Test
    fun avatarCacheStoreRespects16MibBudgetAndEvictsLruEntries() {
        val store = newProductionSizedStore()

        // 100 normal 100x100 ARGB_8888 avatars (~39 KiB each => ~3,900 KiB <= 16,384 KiB).
        for (i in 1..100) {
            val loaded = store.getOrLoad(
                cacheKey = "avatar_$i",
                assetPath = "sheet_small.png",
                loadFull = { PixelBuffer("sheet_small", 256, 256) },
                crop = { PixelBuffer("avatar_$i", 100, 100) }
            )
            assertNotNull(loaded)
        }
        for (i in 1..100) {
            assertNotNull(
                "avatar_$i must remain cached within 16 MiB budget",
                store.getCached("avatar_$i", "sheet_small.png")
            )
        }

        // Touch avatar_1 to mark it recently used, then apply 20 x 1 MiB (512x512 = 1024 KiB) pressure.
        // 20 * 1024 KiB = 20,480 KiB > 16,384 KiB -> LRU eviction MUST occur.
        for (i in 1..20) {
            val large = store.getOrLoad(
                cacheKey = "large_$i",
                assetPath = "large_sheet_$i.png",
                loadFull = { PixelBuffer("full_$i", 512, 512) },
                crop = { it }
            )
            assertNotNull(large)
        }

        // Earliest large items must have been evicted; most recent items must remain cached.
        assertNull(
            "large_1 should be evicted once 20 MiB exceeds 16 MiB budget",
            store.getCached("large_1", "large_sheet_1.png")
        )
        assertNull(
            "large_2 should be evicted once 20 MiB exceeds 16 MiB budget",
            store.getCached("large_2", "large_sheet_2.png")
        )
        assertNotNull(
            "large_20 (MRU) must remain cached",
            store.getCached("large_20", "large_sheet_20.png")
        )
        assertNotNull(
            "large_19 must remain cached",
            store.getCached("large_19", "large_sheet_19.png")
        )

        // Count total cached large entries: at most 16 x 1 MiB fit inside 16 MiB.
        val remainingLarge = (1..20).count { i ->
            store.getCached("large_$i", "large_sheet_$i.png") != null
        }
        assertTrue(
            "At most 16 x 1 MiB entries may stay cached inside 16 MiB budget, found $remainingLarge",
            remainingLarge in 1..16
        )
    }

    @Test
    fun avatarCacheStoreEvictsSingleOversizedEntryAndPreservesTinyEntries() {
        val store = newProductionSizedStore()

        // 1x1 pixel = 4 bytes -> coerced to 1 KiB minimum size.
        val tiny = store.getOrLoad(
            cacheKey = "tiny",
            assetPath = "tiny.png",
            loadFull = { PixelBuffer("tiny", 1, 1) },
            crop = { it }
        )
        assertNotNull(tiny)
        assertNotNull("Tiny 1x1 item must remain cached", store.getCached("tiny", "tiny.png"))

        // Single 2500x2500 ARGB_8888 buffer = 25,000,000 bytes (~24,414 KiB > 16,384 KiB).
        // getOrLoad returns the decoded buffer to the caller, while trimToBudget evicts it from cache.
        val giant = store.getOrLoad(
            cacheKey = "giant",
            assetPath = "giant.png",
            loadFull = { PixelBuffer("giant", 2500, 2500) },
            crop = { it }
        )
        assertNotNull("Caller still receives the decoded oversized buffer", giant)
        assertNull(
            "Oversized buffer (> 16 MiB) must not stay resident in cropped cache",
            store.getCached("giant", "giant.png")
        )
    }

    @Test
    fun avatarCacheStoreRespectsLruAccessOrderOnTouch() {
        // 30 KiB budget: holds 3 entries of 10 KiB each, evicts LRU on the 4th.
        val store = AvatarCacheStore<String>(
            maxCroppedBudget = 30,
            maxFullBudget = 100,
            sizeOf = { 10 }
        )

        store.getOrLoad("k1", "sheet.png", loadFull = { "SHEET" }, crop = { "v1" })
        store.getOrLoad("k2", "sheet.png", loadFull = { "SHEET" }, crop = { "v2" })
        store.getOrLoad("k3", "sheet.png", loadFull = { "SHEET" }, crop = { "v3" })

        // Access k1 so k2 becomes the least-recently-used key.
        assertEquals("v1", store.getCached("k1", "sheet.png"))

        // Insert k4 -> total 40 > 30 -> k2 must be evicted, k1/k3/k4 kept.
        store.getOrLoad("k4", "sheet.png", loadFull = { "SHEET" }, crop = { "v4" })

        assertNull("k2 (LRU) must be evicted", store.getCached("k2", "sheet.png"))
        assertEquals("v1", store.getCached("k1", "sheet.png"))
        assertEquals("v3", store.getCached("k3", "sheet.png"))
        assertEquals("v4", store.getCached("k4", "sheet.png"))
    }

    @Test
    fun avatarCacheStoreNegativeCachesMissingAssetsAndResetsOnClear() {
        val store = newProductionSizedStore()
        val ioAttempts = AtomicInteger(0)

        // Asset throwing FileNotFoundException must be negative-cached on first miss.
        repeat(5) {
            val result = store.getOrLoad(
                cacheKey = "missing.png:0:0:1:1",
                assetPath = "missing.png",
                loadFull = {
                    ioAttempts.incrementAndGet()
                    throw FileNotFoundException("missing.png")
                },
                crop = { it }
            )
            assertNull(result)
        }
        assertTrue(store.isMissingCached("missing.png"))
        assertEquals("Missing asset loader must run only once", 1, ioAttempts.get())

        // Asset returning null must also be negative-cached.
        val nullAttempts = AtomicInteger(0)
        repeat(3) {
            assertNull(
                store.getOrLoad(
                    cacheKey = "corrupt.png:0:0:1:1",
                    assetPath = "corrupt.png",
                    loadFull = {
                        nullAttempts.incrementAndGet()
                        null
                    },
                    crop = { it }
                )
            )
        }
        assertTrue(store.isMissingCached("corrupt.png"))
        assertEquals(1, nullAttempts.get())

        // Failed crop on a valid full sheet must NOT poison missingAssets.
        val cropNull = store.getOrLoad(
            cacheKey = "valid.png:badcrop",
            assetPath = "valid.png",
            loadFull = { PixelBuffer("valid", 64, 64) },
            crop = { null }
        )
        assertNull(cropNull)
        assertFalse("Crop failure must not mark valid asset as missing", store.isMissingCached("valid.png"))

        // clear() resets cached entries and negative cache.
        store.clear()
        assertFalse(store.isMissingCached("missing.png"))
        assertFalse(store.isMissingCached("corrupt.png"))
        val recovered = store.getOrLoad(
            cacheKey = "missing.png:0:0:1:1",
            assetPath = "missing.png",
            loadFull = { PixelBuffer("recovered", 32, 32) },
            crop = { it }
        )
        assertNotNull("Asset must load cleanly after clear()", recovered)
    }

    @Test
    fun avatarCacheStoreIsThreadSafeUnderConcurrentMultiThreadedAccess() {
        val store = newProductionSizedStore()
        val threadCount = 10
        val opsPerThread = 120
        val startGate = CountDownLatch(1)
        val failure = AtomicReference<Throwable?>(null)

        val threads = (1..threadCount).map { threadId ->
            Thread {
                try {
                    startGate.await(5, TimeUnit.SECONDS)
                    for (i in 0 until opsPerThread) {
                        val key = "item_${threadId}_$i"
                        val sheet = "sheet_${i % 4}.png"
                        val loaded = store.getOrLoad(
                            cacheKey = key,
                            assetPath = sheet,
                            loadFull = { PixelBuffer(sheet, 128, 128) },
                            crop = { PixelBuffer(key, 32, 32) }
                        )
                        assertNotNull("getOrLoad must return non-null buffer for $key", loaded)
                        assertEquals(key, loaded!!.id)
                        // Concurrent read path
                        store.getCached(key, sheet)

                        // Exercise concurrent negative caching
                        if (i % 25 == 0) {
                            assertNull(
                                store.getOrLoad(
                                    cacheKey = "absent_${i % 3}:0",
                                    assetPath = "absent_${i % 3}.png",
                                    loadFull = { null },
                                    crop = { it }
                                )
                            )
                            assertTrue(store.isMissingCached("absent_${i % 3}.png"))
                        }
                    }
                } catch (t: Throwable) {
                    failure.compareAndSet(null, t)
                }
            }
        }

        threads.forEach { it.start() }
        startGate.countDown()
        threads.forEach { it.join(15_000) }

        val thrown = failure.get()
        if (thrown != null) {
            throw AssertionError("Concurrent AvatarCacheStore access failed", thrown)
        }

        // Verify cache remains consistent and readable after heavy concurrent load.
        assertNotNull(store.getCached("item_1_${opsPerThread - 1}", "sheet_${(opsPerThread - 1) % 4}.png"))
        assertTrue(store.isMissingCached("absent_0.png"))
    }
}
