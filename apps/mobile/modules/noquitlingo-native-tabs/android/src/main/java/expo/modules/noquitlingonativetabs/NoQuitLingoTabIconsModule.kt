package expo.modules.noquitlingonativetabs

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The image boundary is separate from the native navigation/gesture owner. */
class NoQuitLingoTabIconsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoTabIcons")
    View(NoQuitLingoTabIconView::class) {
      Prop("icon") { view: NoQuitLingoTabIconView, name: String -> view.setIcon(name) }
      Prop("tabKey") { view: NoQuitLingoTabIconView, key: String -> view.updateTabKey(key) }
      Prop("selectedTemplate") { view: NoQuitLingoTabIconView, selected: Boolean -> view.setSelectedTemplate(selected) }
      Prop("color") { view: NoQuitLingoTabIconView, color: Int -> view.setColor(color) }
      OnViewDestroys { view: NoQuitLingoTabIconView -> view.dispose() }
    }
  }
}
