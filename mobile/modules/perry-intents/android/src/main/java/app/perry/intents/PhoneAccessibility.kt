package app.perry.intents

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo as Node
import org.json.JSONArray
import org.json.JSONObject

/** No event stream. Read only the current, unlocked window for an approved request. */
class PhoneAccessibility : AccessibilityService() {
  companion object {
    @Volatile var current: PhoneAccessibility? = null
      private set
  }

  override fun onServiceConnected() { current = this; PhoneControl.statusChanged?.invoke() }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  override fun onInterrupt() {} // No spoken feedback to interrupt.
  override fun onDestroy() {
    if (current === this) {
      current = null
      PhoneControl.revoke(this)
    }
    super.onDestroy()
  }

  // Walk at most 160 visible controls. Skip passwords and all their descendants.
  private fun visit(root: Node, each: (Node, Rect) -> Unit) {
    var left = 160
    fun walk(node: Node, depth: Int) {
      if (--left < 0 || depth > 24 || !node.isVisibleToUser || node.isPassword) return
      val rect = Rect().also { node.getBoundsInScreen(it) }
      each(node, rect)
      for (index in 0 until node.childCount.coerceAtMost(left.coerceAtLeast(0))) {
        if (left <= 0) break
        node.getChild(index)?.let { walk(it, depth + 1) }
      }
    }
    walk(root, 0)
  }

  fun perform(input: JSONObject, ready: () -> Boolean): String {
    val action = input.getString("action")
    if (action == "global") {
      val key = when (input.getString("key")) {
        "back" -> GLOBAL_ACTION_BACK
        "home" -> GLOBAL_ACTION_HOME
        "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
        else -> error("Unknown key")
      }
      check(ready() && performGlobalAction(key))
      return "Done"
    }
    val root = checkNotNull(rootInActiveWindow)
    val app = checkNotNull(root.packageName).toString()
    // Never operate on Perry's own approvals, the notification shade or system permission dialogs.
    check(app != packageName && app != "com.android.systemui" && !app.endsWith(".permissioncontroller") &&
      app != "com.android.settings" && !app.endsWith(".packageinstaller"))
    if (action == "read_ui") {
      val nodes = JSONArray()
      visit(root) { node, bounds ->
        if (node.packageName == app) {
          val label = (node.text ?: node.contentDescription ?: "").take(160).toString()
          if (label.isNotEmpty() || node.isClickable || node.isScrollable || node.isEditable) {
            nodes.put(JSONObject().put("label", label).put("bounds", bounds.flattenToString())
              .put("tap", node.isClickable).put("scroll", node.isScrollable).put("edit", node.isEditable))
          }
        }
      }
      check(ready())
      return JSONObject().put("app", app).put("nodes", nodes).toString()
    }
    check(app == input.getString("app"))
    var target: Node? = null
    val command = when (action) {
      "tap" -> {
        val x = input.getInt("x")
        val y = input.getInt("y")
        visit(root) { node, bounds -> if (node.isClickable && bounds.contains(x, y)) target = node }
        Node.ACTION_CLICK
      }
      "type" -> {
        target = root.findFocus(Node.FOCUS_INPUT)?.takeIf { it.isEditable && it.isFocused }
        Node.ACTION_SET_TEXT
      }
      "scroll" -> {
        visit(root) { node, _ -> if (target == null && node.isScrollable) target = node }
        if (input.getString("direction") == "down") Node.ACTION_SCROLL_FORWARD else Node.ACTION_SCROLL_BACKWARD
      }
      else -> error("Unsupported action")
    }
    val node = checkNotNull(target)
    check(node.refresh() && node.packageName == app && node.isEnabled && node.isVisibleToUser && !node.isPassword)
    // Refresh can change focus, bounds or the active window after the tree walk.
    check(rootInActiveWindow?.windowId == node.windowId)
    if (action == "tap") {
      val bounds = Rect().also { node.getBoundsInScreen(it) }
      check(node.isClickable && bounds.contains(input.getInt("x"), input.getInt("y")))
    }
    val args = if (action == "type") Bundle().apply {
      check(node.isFocused && node.isEditable)
      putCharSequence(Node.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, input.getString("text"))
    } else null
    check(ready() && node.performAction(command, args))
    return "Done"
  }
}
