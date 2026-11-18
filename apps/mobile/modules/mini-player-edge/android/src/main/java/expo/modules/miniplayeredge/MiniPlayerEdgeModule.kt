package expo.modules.miniplayeredge

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MiniPlayerEdgeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MiniPlayerEdge")

    View(MiniPlayerEdgeView::class) {
      Prop("active") { view: MiniPlayerEdgeView, active: Boolean ->
        view.exclusionActive = active
      }
    }
  }
}
