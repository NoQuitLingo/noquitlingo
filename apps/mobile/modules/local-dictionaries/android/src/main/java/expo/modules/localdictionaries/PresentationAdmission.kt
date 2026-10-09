package expo.modules.localdictionaries

import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.ConcurrentHashMap

/** A begin owns its unpublished lease until the successful session response is delivered. */
internal class PresentationDelivery<K: Any, V: Any>(private val discard: (V) -> Unit) {
  private val pending = ConcurrentHashMap<K, V>()
  fun installed(owner: K, value: V) { pending[owner] = value }
  fun finish(owner: K, delivered: Boolean) { val value = pending.remove(owner) ?: return; if (!delivered) discard(value) }
}

/** Capture before executor admission, not when queued work eventually starts. */
internal class PresentationAdmission {
  private data class State(val generation: Long, val foreground: Boolean)
  private val state = AtomicReference(State(0, true))
  fun ticket(): Long { val s = state.get(); if (!s.foreground) fail("cancelled"); return s.generation }
  fun verify(ticket: Long) { val s = state.get(); if (!s.foreground || s.generation != ticket) fail("cancelled") }
  fun retire() { state.getAndUpdate { State(it.generation + 1, it.foreground) } }
  fun foreground(enabled: Boolean) { state.getAndUpdate { State(it.generation + if (enabled) 0 else 1, enabled) } }
}
