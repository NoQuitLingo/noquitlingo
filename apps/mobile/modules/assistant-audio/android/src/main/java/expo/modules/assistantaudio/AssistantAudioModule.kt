package expo.modules.assistantaudio

import android.media.AudioManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AssistantAudioModule : Module() {
  private var active: ContinuousPlayback? = null

  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoAssistantAudio")

    Class("ContinuousPlayback", ContinuousPlayback::class) {
      Constructor { diagnostics: Boolean ->
        val manager = checkNotNull(appContext.reactContext?.getSystemService(AudioManager::class.java))
        active?.close()
        ContinuousPlayback(appContext, manager, diagnostics).also { active = it }
      }
      Function("enqueue") { player: ContinuousPlayback, pcm: ByteArray -> player.enqueue(pcm) }
      Function("finish") { player: ContinuousPlayback -> player.finish() }
      Function("close") { player: ContinuousPlayback ->
        player.close()
        if (active === player) active = null
      }
    }

    OnActivityEntersBackground { active?.setBackground(true) }
    OnActivityEntersForeground { active?.setBackground(false) }
    OnDestroy {
      active?.close()
      active = null
    }
  }
}
