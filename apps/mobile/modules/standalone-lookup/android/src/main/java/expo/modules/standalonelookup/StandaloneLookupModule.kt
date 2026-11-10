package expo.modules.standalonelookup

import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues

class StandaloneLookupModule : Module() {
  private val changed: () -> Unit = {
    sendEvent("onRequestChanged", Bundle().apply { putString("requestId", ProcessTextSessions.currentId()) })
  }

  override fun definition() = ModuleDefinition {
    Name("StandaloneLookup")
    Events("onRequestChanged")
    OnCreate { ProcessTextSessions.observe(changed) }
    OnDestroy { ProcessTextSessions.unobserve(changed) }
    // Only an opaque nonce crosses bootstrap/events. Text is consume-once.
    Function("getRequestId") { ProcessTextSessions.currentId() }
    AsyncFunction("consume") { id: String -> ProcessTextSessions.consume(id) }
    AsyncFunction("complete") { id: String, returnToSource: Boolean ->
      ProcessTextSessions.complete(id, returnToSource)
    }.runOnQueue(Queues.MAIN)
  }
}
