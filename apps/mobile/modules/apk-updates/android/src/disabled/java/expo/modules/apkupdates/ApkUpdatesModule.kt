package expo.modules.apkupdates

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ApkUpdatesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LumoraApkUpdates")
    AsyncFunction("installation") { null as String? }
  }
}
