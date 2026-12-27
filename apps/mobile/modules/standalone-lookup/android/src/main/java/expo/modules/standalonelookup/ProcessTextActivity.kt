package expo.modules.standalonelookup

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/** A source-task proxy, never a second React host or a text-bearing deep link. */
class ProcessTextActivity : Activity() {
  private var requestId: String? = null
  private var leftForLookup = false
  private var launchedMain = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setResult(RESULT_CANCELED) // No replacement text, including when READONLY=false.
    val restored = savedInstanceState?.getString(REQUEST_ID)
    if (restored != null) {
      intent = Intent() // An OS-restored task must never resubmit old input.
      requestId = restored
      leftForLookup = true
      if (!ProcessTextSessions.attach(restored, this)) finish()
      return
    }
    val incoming = intent
    val payload = runCatching {
      if (incoming.action != Intent.ACTION_PROCESS_TEXT || incoming.type?.substringBefore(';') != "text/plain") null
      else incoming.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()?.let {
        it to incoming.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
      }
    }.getOrNull()
    // Do not retain the selection in the Activity's replayable Intent/Bundle.
    intent = Intent()
    incoming.replaceExtras(Bundle()); incoming.clipData = null; incoming.data = null
    if (payload == null) { finish(); return }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val mainClass = launch?.resolveActivityInfo(packageManager, 0)?.targetActivity ?: launch?.component?.className
    if (launch == null || mainClass == null) { finish(); return }
    val id = ProcessTextSessions.begin(this, mainClass, payload.first, payload.second)
    requestId = id
    launch.action = Intent.ACTION_MAIN
    launch.data = null
    launch.replaceExtras(Bundle().apply { putString(REQUEST_ID, id) })
    launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    try {
      launchedMain = true
      startActivity(launch)
    } catch (_: Exception) {
      ProcessTextSessions.complete(id, false)
      finish()
    }
  }

  override fun onPause() { super.onPause(); leftForLookup = true }
  override fun onResume() {
    super.onResume()
    if (leftForLookup) {
      requestId?.let { ProcessTextSessions.complete(it, false) }
      finish()
    }
  }
  override fun onSaveInstanceState(state: Bundle) {
    state.putString(REQUEST_ID, requestId) // Nonce only; the payload is never restored.
    super.onSaveInstanceState(state)
  }
  override fun onDestroy() {
    if (!isChangingConfigurations && (!isFinishing || !launchedMain))
      requestId?.let { ProcessTextSessions.complete(it, false) }
    super.onDestroy()
  }
  companion object { const val REQUEST_ID = "noquitlingo.externalLookupRequestId" }
}
