package expo.modules.noquitlingomedia3audio

import org.junit.Assert.assertEquals
import org.junit.Test

class Media3CallbackRegistryTest {
  @Test
  fun `detaching callbacks keeps native playback emissions from reaching a destroyed module`() {
    val registry = Media3CallbackRegistry<(String) -> Unit>()
    val received = mutableListOf<String>()
    val emitFromLongLivedPlayback = { value: String -> registry.current()?.invoke(value) }

    registry.attach { received += "first:$it" }
    emitFromLongLivedPlayback("before-detach")

    registry.detach()
    emitFromLongLivedPlayback("while-detached")

    registry.attach { received += "second:$it" }
    emitFromLongLivedPlayback("after-reattach")

    assertEquals(
      listOf("first:before-detach", "second:after-reattach"),
      received
    )
  }
}
