package app.perry.liveactivity

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The recording's buttons, the "out of date" alarm of a chat's notification, and the answer to its Stop (made in modules/perry-intents). A recording only exists while the app's process
 * does (expo-audio's service keeps it), so a button reaches JavaScript here, in that process; with none listening it does nothing.
 */
class ActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      PerryNotify.ACTION_PAUSE -> ActionBridge.recording?.invoke("pause")
      PerryNotify.ACTION_RESUME -> ActionBridge.recording?.invoke("resume")
      PerryNotify.ACTION_STOP -> ActionBridge.recording?.invoke("stop")
      PerryNotify.ACTION_CHAT_STALE -> ChatNotifier.markStale(context)
      PerryNotify.ACTION_CHAT_STOPPED -> intent.getStringExtra(PerryNotify.EXTRA_CHAT)?.let { ChatNotifier.stopped(context, it) }
      PerryNotify.ACTION_CHAT_STOP_FAILED -> intent.getStringExtra(PerryNotify.EXTRA_CHAT)?.let { ChatNotifier.stopFailed(context, it, intent.getStringExtra("note")) }
    }
  }
}
