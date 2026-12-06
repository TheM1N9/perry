// From T3 Code's apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the tabs come from JS as items (an id, a label for VoiceOver, SF Symbols, a badge) in place of
// T3's fixed tab set and its icon bundle; each item shows its badge in the badges' colour; compose says what it does
// and can be disabled (it waits for the connection); and, since Perry hides the system tab bar for this one, the
// tab bar controller beside it gets the bar's height as extra bottom safe area, so every tab's lists scroll clear
// of it as they did under the system bar, put back when the bar leaves the window.
import ExpoModulesCore
import UIKit

private final class WorkspaceTabBar: UITabBar {
  var onContentLayout: ((CGRect) -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    // iOS 26.6 doesn't copy item identifiers onto its tab buttons; the bar holds no other controls.
    let identified = tabButtons(in: self) { $0.accessibilityIdentifier?.hasPrefix("workspace-tab-") == true }
    let candidates = identified.isEmpty ? tabButtons(in: self) { _ in true } : identified
    // Pressing a tab adds a magnified copy of the row for the glass lens, without identifiers.
    // Sizing compose from it leaves compose enlarged until the bar lays out again.
    // The copy is many points larger; the tolerance only absorbs conversion rounding.
    let buttons = candidates.filter {
      let size = convert($0.bounds, from: $0).size
      return abs(size.width - $0.bounds.width) < 1 && abs(size.height - $0.bounds.height) < 1
    }
    let row = buttons.reduce(CGRect.null) { $0.union(convert($1.bounds, from: $1)) }
    if !row.isNull { onContentLayout?(row) }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    invalidateIntrinsicContentSize()
  }

  private func tabButtons(in view: UIView, matching match: (UIView) -> Bool) -> [UIView] {
    view.subviews.filter { !$0.isHidden }.flatMap { subview in
      if subview is UIControl, match(subview) { return [subview] }
      return tabButtons(in: subview, matching: match)
    }
  }
}

final class T3SidebarTabBarView: ExpoView, UITabBarDelegate {
  let onSelectionChange = EventDispatcher()
  let onCompose = EventDispatcher()
  private let tabBar = WorkspaceTabBar()
  private let composeButton = UIButton(type: .system)
  private lazy var tabBarTrailing = tabBar.trailingAnchor.constraint(equalTo: trailingAnchor)
  private var itemsByTab: [String: UITabBarItem] = [:]
  private var tabs: [String] = []
  /// The tab bar controller whose bottom safe area this bar extends, and by how much.
  private weak var insetController: UIViewController?
  private var appliedInset: CGFloat = 0
  var items: [T3SidebarTabItem] = [] {
    didSet { updateItems() }
  }
  var selectedTab = "" { didSet { updateSelection() } }
  var selectedColor: UIColor = .systemBlue { didSet { tabBar.tintColor = selectedColor } }
  var badgeColor: UIColor? {
    didSet { for item in itemsByTab.values { item.badgeColor = badgeColor } }
  }
  var compact = false {
    didSet {
      tabBarTrailing.constant = showsCompose ? (compact ? -64 : -76) : 0
      tabBar.setNeedsLayout()
    }
  }
  var showsCompose = false {
    didSet {
      composeButton.isHidden = !showsCompose
      tabBarTrailing.constant = showsCompose ? (compact ? -64 : -76) : 0
      setNeedsLayout()
      // JS moves this view's edge by the same amount, so the bar keeps its frame and won't lay
      // itself out; compose is placed only from that layout.
      tabBar.setNeedsLayout()
    }
  }
  var composeEnabled = true { didSet { composeButton.isEnabled = composeEnabled } }
  var composeLabel = "New chat" { didSet { composeButton.accessibilityLabel = composeLabel } }
  var appearance = "light" {
    didSet { overrideUserInterfaceStyle = appearance == "dark" ? .dark : .light }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tabBar.itemPositioning = .fill
    // iPad's regular bar uses a compressed inline row even with fill positioning.
    // This floating sidebar control needs the same full-size items as a phone bar.
    if #available(iOS 17.0, *) {
      tabBar.traitOverrides.horizontalSizeClass = .compact
    }
    tabBar.delegate = self
    tabBar.translatesAutoresizingMaskIntoConstraints = false
    addSubview(tabBar)
    NSLayoutConstraint.activate([
      tabBar.leadingAnchor.constraint(equalTo: leadingAnchor),
      tabBarTrailing,
      tabBar.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    // UIKit's floating row changes with window geometry. Follow its laid-out items
    // instead of estimating their position from a second set of safe-area updates.
    tabBar.onContentLayout = { [weak self] frame in
      self?.layoutCompose(alongside: frame)
      self?.updateContentInset()
    }
    composeButton.accessibilityLabel = composeLabel
    composeButton.addAction(UIAction { [weak self] _ in self?.onCompose() }, for: .touchUpInside)
    composeButton.isHidden = true
    addSubview(composeButton)
    configureCompose()
  }

  private func configureCompose() {
    var configuration: UIButton.Configuration
    if #available(iOS 26.0, *) {
      configuration = .glass()
    } else {
      configuration = .gray()
    }
    configuration.cornerStyle = .capsule
    configuration.baseForegroundColor = .label
    configuration.image = tabIcon(UIImage(systemName: "square.and.pencil"))
    composeButton.configuration = configuration
  }

  private func updateItems() {
    let ids = items.map(\.id)
    for record in items {
      let item = itemsByTab[record.id] ?? UITabBarItem(title: nil, image: nil, tag: 0)
      item.image = tabIcon(UIImage(systemName: record.icon))
      item.selectedImage = record.selectedIcon.flatMap { tabIcon(UIImage(systemName: $0)) }
      item.accessibilityLabel = record.label
      item.accessibilityIdentifier = "workspace-tab-\(record.id)"
      item.badgeValue = record.badge
      item.badgeColor = badgeColor
      itemsByTab[record.id] = item
    }
    // Only a change of tabs gives the bar new items; a badge changes on the item in place.
    guard ids != tabs else { return }
    tabs = ids
    tabBar.items = ids.enumerated().compactMap { index, id in
      guard let item = itemsByTab[id] else { return nil }
      item.tag = index
      return item
    }
    updateSelection()
  }

  private func layoutCompose(alongside frame: CGRect) {
    guard showsCompose, frame.height > 0 else { return }
    let row = convert(frame, from: tabBar)
    let size = row.height + 8
    composeButton.frame = CGRect(x: row.maxX + 16, y: row.midY - size / 2, width: size, height: size)
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if showsCompose, let target = composeButton.hitTest(convert(point, to: composeButton), with: event) {
      return target
    }
    return tabBar.hitTest(convert(point, to: tabBar), with: event)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateSelection()
    if window == nil {
      releaseContentInset()
    } else {
      // The tab bar controller beside this bar may join its parent after it.
      DispatchQueue.main.async { [weak self] in self?.updateContentInset() }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateContentInset()
  }

  /// What the system tab bar would add to the content's bottom safe area: the bar above the home indicator.
  private func updateContentInset() {
    guard window != nil, tabBar.frame.height > 0 else { return }
    guard let controller = insetController ?? findTabBarController() else { return }
    insetController = controller
    let inset = max(0, tabBar.frame.height - safeAreaInsets.bottom)
    guard abs(inset - appliedInset) > 0.5 else { return }
    controller.additionalSafeAreaInsets.bottom += inset - appliedInset
    appliedInset = inset
  }

  private func releaseContentInset() {
    insetController?.additionalSafeAreaInsets.bottom -= appliedInset
    appliedInset = 0
    insetController = nil
  }

  /// The tab bar controller this bar stands in for: the nearest one under the view controllers that hold it.
  private func findTabBarController() -> UITabBarController? {
    var responder: UIResponder? = superview
    while let current = responder {
      if let controller = current as? UIViewController, let found = descendantTabBarController(of: controller) {
        return found
      }
      responder = current.next
    }
    return nil
  }

  private func descendantTabBarController(of controller: UIViewController) -> UITabBarController? {
    if let tabs = controller as? UITabBarController { return tabs }
    for child in controller.children {
      if let found = descendantTabBarController(of: child) { return found }
    }
    return nil
  }

  // Give symbols and bitmap assets the same image box; UIKit otherwise scales symbols independently.
  private func tabIcon(_ image: UIImage?) -> UIImage? {
    guard let image else { return nil }
    let canvas = CGSize(width: 28, height: 28)
    let scale = min(24 / image.size.width, 24 / image.size.height)
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    return UIGraphicsImageRenderer(size: canvas).image { _ in
      image.draw(in: CGRect(x: (canvas.width - size.width) / 2, y: (canvas.height - size.height) / 2, width: size.width, height: size.height))
    }.withRenderingMode(.alwaysTemplate)
  }

  private func updateSelection() {
    guard let item = itemsByTab[selectedTab], tabBar.items?.contains(item) == true else { return }
    guard tabBar.selectedItem !== item else { return }
    tabBar.selectedItem = item
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard tabs.indices.contains(item.tag) else { return }
    onSelectionChange(["tab": tabs[item.tag]])
  }
}
