package expo.modules.apkupdates

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class UpdateFileProvider : FileProvider()

class ApkUpdatesModule : Module() {
  // The staged file never crosses the bridge. Only the exact completed operation
  // can hand out its URI; aborting during Android's settings screen retires it.
  private class Attempt(val id: Int, val download: ApkDownload) {
    val requestCode = 0x5100 + id % 4096
    var verified = false
    var openingSettings = false
    var installer: Promise? = null
  }

  private var active: Attempt? = null

  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoApkUpdates")

    AsyncFunction("installation") {
      val context = requireNotNull(appContext.reactContext)
      runCatching {
        val installed = installedApk(context)
        // The process is replaced on successful installation, before onActivityResult.
        File(context.cacheDir, "apk-updates").listFiles()?.forEach { it.delete() }
        mapOf(
          "version" to installed.version,
          "build" to installed.build.toInt(),
          "arch" to supportedApkAbi(),
        )
      }.getOrNull()
    }

    AsyncFunction("download") { id: Int, version: String, build: Int, size: Int, sha256: String,
                                primary: String, mirror: String, promise: Promise ->
      check(active == null)
      val context = requireNotNull(appContext.reactContext).applicationContext
      val directory = File(context.cacheDir, "apk-updates").apply { mkdirs() }
      val file = File.createTempFile("release-", ".apk", directory)
      val attempt = Attempt(id, ApkDownload(file, version, build, size, sha256, primary, mirror))
      active = attempt
      appContext.mainQueue.launch {
        try {
          withContext(Dispatchers.IO) { attempt.download.verify(context) }
          check(active === attempt)
          attempt.verified = true
          promise.resolve()
        } catch (_: Exception) {
          if (active === attempt) active = null
          attempt.download.cancel()
          promise.reject("ERR_APK_DOWNLOAD", "APK unavailable", null)
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("install") { id: Int, promise: Promise ->
      val attempt = requireNotNull(active)
      check(attempt.id == id && attempt.verified && attempt.installer == null)
      val activity = requireNotNull(appContext.currentActivity)
      check(activity.hasWindowFocus())
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
        attempt.openingSettings = true
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
        activity.startActivityForResult(intent, attempt.requestCode)
      } else {
        openInstaller(activity, attempt)
      }
      attempt.installer = promise
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { id: Int ->
      if (active?.id == id) close()
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { activity, result ->
      val attempt = active ?: return@OnActivityResult
      if (attempt.installer == null || attempt.requestCode != result.requestCode) return@OnActivityResult
      if (attempt.openingSettings && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        attempt.openingSettings = false
        try {
          if (activity.packageManager.canRequestPackageInstalls()) openInstaller(activity, attempt)
          else close()
        } catch (_: Exception) {
          close(failed = true)
        }
      } else {
        // Back/Cancel is a normal decline. The installed app is still usable.
        close(failed = result.resultCode != Activity.RESULT_OK && result.resultCode != Activity.RESULT_CANCELED)
      }
    }

    OnDestroy { close() }
  }

  @Suppress("DEPRECATION")
  private fun openInstaller(activity: Activity, attempt: Attempt) {
    val file = attempt.download.file
    check(file.isFile)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.apk-updates", file)
    val intent = Intent(Intent.ACTION_INSTALL_PACKAGE, uri).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      putExtra(Intent.EXTRA_RETURN_RESULT, true)
    }
    activity.startActivityForResult(intent, attempt.requestCode)
  }

  private fun close(failed: Boolean = false) {
    val attempt = active ?: return
    active = null
    attempt.download.cancel()
    if (failed) attempt.installer?.reject("ERR_APK_INSTALL", "Installation not completed", null)
    else attempt.installer?.resolve()
  }
}
