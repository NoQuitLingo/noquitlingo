package expo.modules.apkupdates

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ApkUpdatesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoApkUpdates")
    AsyncFunction("installation") { null as String? }
  }
}
