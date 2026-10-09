package expo.modules.localdictionaries

import java.util.concurrent.atomic.AtomicReference

/** Capture before executor admission, not when queued work eventually starts. */
internal class PresentationAdmission {
  private data class State(val generation: Long, val foreground: Boolean)
  private val state = AtomicReference(State(0, true))
  fun ticket(): Long { val s = state.get(); if (!s.foreground) fail("cancelled"); return s.generation }
  fun verify(ticket: Long) { val s = state.get(); if (!s.foreground || s.generation != ticket) fail("cancelled") }
  fun retire() { state.getAndUpdate { State(it.generation + 1, it.foreground) } }
  fun foreground(enabled: Boolean) { state.getAndUpdate { State(it.generation + if (enabled) 0 else 1, enabled) } }
}
