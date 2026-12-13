/** src/intents/session.ts and src/intents/shortcuts.ts on Android: the pairing for the quick dialogs, and the launcher's shortcuts for recent chats. */
package app.perry.intents

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class IntentsModule : Module() {
  private var captureGeneration: String? = null
  override fun definition() = ModuleDefinition {
    Name("PerryIntents")
    Events("onPhoneStatus")
    OnStartObserving { PhoneControl.statusChanged = { sendEvent("onPhoneStatus", emptyMap<String, Any>()) } }
    OnStopObserving { PhoneControl.statusChanged = null }
    OnDestroy { PhoneControl.statusChanged = null }
    Function("phoneStatus") {
      val context = checkNotNull(appContext.reactContext)
      mapOf("enabled" to (PhoneControl.enabled(context) != null), "accessibility" to (PhoneAccessibility.current != null),
        "sharing" to (ScreenCapture.current != null), "notifications" to PhoneControl.notifications(context))
    }
    Function("enablePhone") { generation: String -> PhoneControl.enable(checkNotNull(appContext.reactContext), generation) }
    Function("stopPhone") { PhoneControl.stop(checkNotNull(appContext.reactContext)) }
    Function("openAccessibility") {
      checkNotNull(appContext.currentActivity).startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }
    AsyncFunction("phoneWake") {
      appContext.reactContext?.let { PhoneControl.wake(it.applicationContext) }
    }
    Function("shareScreen") {
      val activity = checkNotNull(appContext.currentActivity)
      check(ScreenCapture.current == null && PhoneControl.notifications(activity))
      captureGeneration = checkNotNull(PhoneControl.enabled(activity))
      activity.startActivityForResult(activity.getSystemService(android.media.projection.MediaProjectionManager::class.java).createScreenCaptureIntent(), 1689)
    }
    OnActivityResult { activity, result ->
      if (result.requestCode == 1689) {
        val generation = captureGeneration
        captureGeneration = null
        if (result.resultCode == android.app.Activity.RESULT_OK && result.data != null && generation != null &&
          generation == PhoneControl.enabled(activity) && PhoneControl.notifications(activity)) {
          val service = Intent(activity, ScreenCapture::class.java).putExtra("grant", result.data).putExtra("generation", generation)
          if (Build.VERSION.SDK_INT >= 26) activity.startForegroundService(service) else activity.startService(service)
        }
      }
    }

    /** The pairing as JSON ({ urls, key, serverId }), sealed with a Keystore key. */
    AsyncFunction("keepSession") { json: String -> appContext.reactContext?.let { SessionVault.save(it, json) } }

    AsyncFunction("forgetSession") { appContext.reactContext?.let { PhoneControl.stop(it); SessionVault.clear(it) } }

    /**
     * The launcher's long-press list: the latest chats (up to three), then "Today's list". Replaces what was there; the three static
     * ones (Ask Perry, Add a to-do, Start notes) are in the manifest (plugins/android-shortcuts).
     */
    AsyncFunction("setRecentChats") { chats: List<Map<String, String>> ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      publish(context, chats.take(MAX_CHATS))
    }

    /** A perry://intent/todo or /today link the app itself received: the same dialog the shortcuts open. */
    AsyncFunction("openQuick") { link: String ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClassName(context.packageName, "app.perry.intents.QuickActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Unpairing, or the vault locking: no chat's name stays on the launcher. */
    AsyncFunction("clearRecentChats") {
      val context = appContext.reactContext ?: return@AsyncFunction null
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
        try {
          val manager = context.getSystemService(ShortcutManager::class.java)
          manager.removeAllDynamicShortcuts()
          // A chat the owner pinned to the home screen stays there after the dynamic list goes: it is switched off, so its name does not.
          val pinned = manager.pinnedShortcuts.filter { it.id.startsWith("chat-") }.map { it.id }
          if (pinned.isNotEmpty()) manager.disableShortcuts(pinned, "Perry was unpaired")
        } catch (error: Exception) {}
      }
    }
  }

  private fun publish(context: Context, chats: List<Map<String, String>>) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) return
    val icon = Icon.createWithResource(context, context.applicationInfo.icon)
    val shortcuts = ArrayList<ShortcutInfo>()
    chats.forEachIndexed { index, chat ->
      val id = chat["id"] ?: return@forEachIndexed
      val title = chat["title"].orEmpty().ifBlank { "Chat" }
      shortcuts.add(
        ShortcutInfo.Builder(context, "chat-$id").setShortLabel(title.take(25)).setLongLabel(title.take(60)).setIcon(icon).setRank(index)
          .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse("perry:///chat/$id")).setPackage(context.packageName)).build()
      )
    }
    val today = context.resources.getIdentifier("perry_shortcut_today", "drawable", context.packageName)
    shortcuts.add(
      ShortcutInfo.Builder(context, "today").setShortLabel("Today's list").setLongLabel("What's on my list today?").setRank(MAX_CHATS)
        .setIcon(if (today != 0) Icon.createWithResource(context, today) else icon)
        .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse("perry://intent/today")).setClassName(context.packageName, "app.perry.intents.QuickActivity")).build()
    )
    // Rate-limited when the app is in the background: the call throws then, JavaScript hears of it, and the next change tries again.
    context.getSystemService(ShortcutManager::class.java).dynamicShortcuts = shortcuts
  }

  private companion object {
    const val MAX_CHATS = 3
  }
}
