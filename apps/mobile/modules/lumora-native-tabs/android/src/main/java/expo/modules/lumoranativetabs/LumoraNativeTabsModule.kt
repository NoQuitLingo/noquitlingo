package expo.modules.lumoranativetabs

import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LumoraNativeTabsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LumoraNativeTabs")
    View(LumoraTabsView::class) {
      Events("onSelectionRequest")
      Prop("modelJson") { view: LumoraTabsView, json: String -> view.applyFrame(json) }
      AsyncFunction("selectFromAccessibility") {
        view: LumoraTabsView, epoch: String, authority: Long, key: String ->
        view.selectFromAccessibility(epoch, authority, key)
      }
      GroupView {
        AddChildView { parent: LumoraTabsView, child: View, index: Int ->
          parent.insertReactChild(child, index)
        }
        GetChildCount { parent: LumoraTabsView -> parent.childCount }
        GetChildViewAt { parent: LumoraTabsView, index: Int -> parent.getChildAt(index) }
        RemoveChildView { parent: LumoraTabsView, child: View -> parent.removeReactChild(child) }
        RemoveChildViewAt { parent: LumoraTabsView, index: Int ->
          parent.removeReactChild(parent.getChildAt(index))
        }
      }
      OnViewDestroys { view: LumoraTabsView -> view.dispose() }
    }
  }
}
