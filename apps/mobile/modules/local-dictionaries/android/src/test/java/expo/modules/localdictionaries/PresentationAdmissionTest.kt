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
  @Test fun accountAndSourceRetirementInvalidateAlreadyAdmittedWork() {
    val gate = PresentationAdmission(); val queued = gate.ticket()
    gate.retire(); cancelled { gate.verify(queued) }; gate.verify(gate.ticket())
  }
}
