package expo.modules.standalonelookup

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.inputmethod.InputMethodManager
import java.lang.ref.WeakReference
import java.util.UUID

/** One in-process owner: no preferences, disk, clipboard, URL text or replay. */
internal object ProcessTextSessions {
  private class Selection(
    val id: String, var text: String?, val readOnly: Boolean,
    val mainClass: String, val sourceTaskId: Int, var proxy: WeakReference<Activity>,
  ) {
    var main: WeakReference<Activity>? = null
    var seenMain = false
  }
  private val lock = Any()
  private var active: Selection? = null
  private var registered = false
  private val observers = mutableSetOf<() -> Unit>()

  fun currentId(): String? = synchronized(lock) { active?.id }
  fun observe(listener: () -> Unit) { synchronized(lock) { observers.add(listener) } }
  fun unobserve(listener: () -> Unit) { synchronized(lock) { observers.remove(listener) } }
  private fun changed() { synchronized(lock) { observers.toList() }.forEach { runCatching { it() } } }

  fun begin(proxy: Activity, mainClass: String, text: String, readOnly: Boolean): String {
    register(proxy.application)
    val next = Selection(UUID.randomUUID().toString(), text, readOnly, mainClass, proxy.taskId, WeakReference(proxy))
    val previous = synchronized(lock) { val old = active; active = next; old?.text = null; old }
    previous?.proxy?.get()?.finish()
    changed()
    return next.id
  }
  fun attach(id: String, proxy: Activity): Boolean = synchronized(lock) {
    val selected = active?.takeIf { it.id == id } ?: return@synchronized false
    selected.proxy = WeakReference(proxy)
    true
  }
  fun consume(id: String): String? = synchronized(lock) {
    val selected = active?.takeIf { it.id == id } ?: return@synchronized null
    val text = selected.text
    selected.text = null
    text
  }
  // Called on the main queue. Old closes cannot retire a replacement selection.
  fun complete(id: String, returnToSource: Boolean): Boolean {
    val selected = synchronized(lock) {
      active?.takeIf { it.id == id }?.also { it.text = null; active = null }
    } ?: return false
    val main = selected.main?.get()
    selected.proxy.get()?.finish()
    if (returnToSource && main != null && !main.isFinishing && !main.isDestroyed &&
      main.hasWindowFocus() && main.taskId != selected.sourceTaskId) {
      main.moveTaskToBack(true)
    }
    // Navigation cleanup happens after native task completion, not before it.
    changed()
    return true
  }
  private fun register(application: Application) {
    if (registered) return
    registered = true
    application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
      override fun onActivityResumed(activity: Activity) {
        synchronized(lock) {
          active?.takeIf { it.mainClass == activity.javaClass.name }?.also {
            it.main = WeakReference(activity); it.seenMain = true
          }
        } ?: return
        // Only external entry, never global launcher/keyboard policy.
        activity.currentFocus?.clearFocus()
        val keyboard = activity.getSystemService(InputMethodManager::class.java)
        keyboard?.hideSoftInputFromWindow(activity.window.decorView.windowToken, 0)
      }
      override fun onActivityPaused(activity: Activity) {
        val id = synchronized(lock) { active?.takeIf { it.seenMain && it.main?.get() === activity }?.id }
        if (id != null) complete(id, false)
      }
      override fun onActivityStopped(activity: Activity) {
        // Covers cold entry that never reaches a React host (e.g. dev launcher).
        val id = synchronized(lock) { active?.takeIf { !it.seenMain && it.mainClass == activity.javaClass.name }?.id }
        if (id != null) complete(id, false)
      }
      override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
      override fun onActivityStarted(activity: Activity) = Unit
      override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
      override fun onActivityDestroyed(activity: Activity) = Unit
    })
  }
}
