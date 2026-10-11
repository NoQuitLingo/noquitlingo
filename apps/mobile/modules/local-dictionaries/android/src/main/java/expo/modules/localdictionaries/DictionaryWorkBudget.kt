package expo.modules.localdictionaries

import java.util.concurrent.atomic.AtomicBoolean

/** Counts queued, running and revoked-but-undrained work in one host.
 * Reservations are released by physical completion, never by Work.cancel().
 * Native parser, cache and renderer budgets have their own separate limits. */
internal class DictionaryWorkBudget(private val maxJobs: Int = 8, private val maxBytes: Long = 128L * 1024 * 1024) {
  private var count = 0
  private var reserved = 0L
  @Synchronized fun usage(): Pair<Int, Long> = count to reserved
  @Synchronized fun reserve(bytes: Long): () -> Unit {
    if (bytes <= 0 || bytes > maxBytes || count >= maxJobs || reserved > maxBytes - bytes) fail("limit-exceeded")
    count++; reserved += bytes
    val drained = AtomicBoolean(false)
    return {
      if (drained.compareAndSet(false, true)) synchronized(this) { count--; reserved -= bytes }
    }
  }
}
