// From T3 Code's apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: only the SidebarTabBar view, which takes Perry's tabs as items (an id, a label, SF Symbols and a
// badge) with the badges' colour, and compose's label and whether it can be pressed.
import ExpoModulesCore
import UIKit

struct T3SidebarTabItem: Record {
  @Field var id: String = ""
  @Field var label: String = ""
  @Field var icon: String = "circle"
  @Field var selectedIcon: String? = nil
  @Field var badge: String? = nil
}

public final class T3NativeControlsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3NativeControls")

    View(T3SidebarTabBarView.self) {
      ViewName("SidebarTabBar")
      Events("onSelectionChange", "onCompose")
      Prop("items") { (view: T3SidebarTabBarView, value: [T3SidebarTabItem]) in view.items = value }
      Prop("selectedTab") { (view: T3SidebarTabBarView, value: String) in view.selectedTab = value }
      Prop("selectedColor") { (view: T3SidebarTabBarView, value: UIColor) in view.selectedColor = value }
      Prop("badgeColor") { (view: T3SidebarTabBarView, value: UIColor?) in view.badgeColor = value }
      Prop("showsCompose") { (view: T3SidebarTabBarView, value: Bool) in view.showsCompose = value }
      Prop("composeEnabled") { (view: T3SidebarTabBarView, value: Bool) in view.composeEnabled = value }
      Prop("composeLabel") { (view: T3SidebarTabBarView, value: String) in view.composeLabel = value }
      Prop("compact") { (view: T3SidebarTabBarView, value: Bool) in view.compact = value }
      Prop("appearance") { (view: T3SidebarTabBarView, value: String) in view.appearance = value }
    }
  }
}
