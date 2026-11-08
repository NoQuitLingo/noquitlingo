package expo.modules.lumoranativetabs

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The image boundary is separate from the native navigation/gesture owner. */
class LumoraTabIconsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LumoraTabIcons")
    View(LumoraTabIconView::class) {
      Prop("icon") { view: LumoraTabIconView, name: String -> view.setIcon(name) }
      Prop("tabKey") { view: LumoraTabIconView, key: String -> view.updateTabKey(key) }
      Prop("selectedTemplate") { view: LumoraTabIconView, selected: Boolean -> view.setSelectedTemplate(selected) }
      Prop("color") { view: LumoraTabIconView, color: Int -> view.setColor(color) }
      OnViewDestroys { view: LumoraTabIconView -> view.dispose() }
    }
  }
}
