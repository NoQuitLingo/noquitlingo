package expo.modules.noquitlingomedia3audio

/**
 * One ephemeral logical playback run. Writes come from the player's main
 * looper; the synchronized scalar getter never waits for that looper to drain.
 * No media position, wall clock, history, storage or polling is involved.
 * The owner is an identity fence: a retired player's callbacks cannot change the
 * replacement's interval, even when recovery preserves the source generation.
 */
internal class Media3ActualPlayingTime(
  val epoch: String,
  private val clock: () -> Long,
) {
  private var owner: Any? = null
  private var playing = false
  private var retired = false
  private var valid = true
  private var sampledAtMs = clock()
  private var actualPlayingMs = 0L

  @Synchronized
  fun bind(owner: Any) {
    if (retired) return
    advance()
    this.owner = owner
    playing = false
  }

  @Synchronized
  fun setPlaying(owner: Any, playing: Boolean) {
    if (retired || this.owner !== owner) return
    advance()
    this.playing = playing && valid
  }

  @Synchronized
  fun unbind(owner: Any?) {
    if (this.owner !== owner) return
    advance()
    playing = false
    this.owner = null
  }

  @Synchronized
  fun retire() {
    advance()
    playing = false
    owner = null
    retired = true
  }

  @Synchronized
  fun snapshot(): Map<String, Any>? {
    advance()
    if (!valid) return null
    return mapOf(
      "epoch" to epoch,
      "sampledAtMs" to sampledAtMs,
      "actualPlayingMs" to actualPlayingMs,
    )
  }

  private fun advance() {
    val now = clock()
    if (now < 0 || now < sampledAtMs) {
      // An impossible monotonic-clock regression cannot become a later delta.
      valid = false
      playing = false
      return
    }
    if (playing && valid) actualPlayingMs += now - sampledAtMs
    sampledAtMs = now
  }
}
