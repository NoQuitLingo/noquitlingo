package expo.modules.noquitlingonativetabs

import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NoQuitLingoNativeTabsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoNativeTabs")
    View(NoQuitLingoTabsView::class) {
      Events("onSelectionRequest")
      Prop("modelJson") { view: NoQuitLingoTabsView, json: String -> view.applyFrame(json) }
      AsyncFunction("selectFromAccessibility") {
        view: NoQuitLingoTabsView, epoch: String, authority: Long, key: String ->
        view.selectFromAccessibility(epoch, authority, key)
      }
      GroupView {
        AddChildView { parent: NoQuitLingoTabsView, child: View, index: Int ->
          parent.insertReactChild(child, index)
        }
        GetChildCount { parent: NoQuitLingoTabsView -> parent.childCount }
        GetChildViewAt { parent: NoQuitLingoTabsView, index: Int -> parent.getChildAt(index) }
        RemoveChildView { parent: NoQuitLingoTabsView, child: View -> parent.removeReactChild(child) }
        RemoveChildViewAt { parent: NoQuitLingoTabsView, index: Int ->
          parent.removeReactChild(parent.getChildAt(index))
        }
      }
      OnViewDestroys { view: NoQuitLingoTabsView -> view.dispose() }
    }
  }
}
