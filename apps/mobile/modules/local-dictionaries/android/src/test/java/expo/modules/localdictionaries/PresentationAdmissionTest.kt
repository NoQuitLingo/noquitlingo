package expo.modules.localdictionaries

import org.junit.Test
import org.junit.Assert.*

class PresentationAdmissionTest {
  private fun cancelled(action: () -> Unit) { try { action(); fail("test-expected-rejection") } catch (e: DictionaryFailure) { assertEquals("cancelled", e.code) } }
  @Test fun queuedBeginCannotSurviveBackgroundOrReappearOnForeground() {
    val gate = PresentationAdmission(); val queued = gate.ticket()
    gate.foreground(false)
    cancelled { gate.verify(queued) }; cancelled { gate.ticket() }
    gate.foreground(true)
    cancelled { gate.verify(queued) }; gate.verify(gate.ticket())
  }
  @Test fun postInstallAndPreResponseCancellationDiscardOnlyTheUnpublishedLease() {
    for (stage in listOf("tracking-check", "response-check")) {
      val active = java.util.concurrent.atomic.AtomicReference<Any?>(null)
      val delivery = PresentationDelivery<Any, Any> { active.compareAndSet(it, null) }
      val owner = Any(); val lease = Any(); active.set(lease); delivery.installed(owner, lease)
      // Either production check may suppress the success response after installation.
      delivery.finish(owner, false)
      assertNull(stage, active.get())
    }
    val active = java.util.concurrent.atomic.AtomicReference<Any?>(null)
    val delivery = PresentationDelivery<Any, Any> { active.compareAndSet(it, null) }
    val old = Any(); val prior = Any(); val newer = Any()
    active.set(prior); delivery.installed(old, prior); active.set(newer)
    delivery.finish(old, false); assertSame(newer, active.get())
    val current = Any(); delivery.installed(current, newer); delivery.finish(current, true)
    delivery.finish(current, false); assertSame(newer, active.get())
  }
  @Test fun accountSourceCloseAndDetachRetireAlreadyAdmittedWork() {
    val gate = PresentationAdmission(); val queued = gate.ticket()
    gate.retire(); cancelled { gate.verify(queued) }; gate.verify(gate.ticket())
  }
}
