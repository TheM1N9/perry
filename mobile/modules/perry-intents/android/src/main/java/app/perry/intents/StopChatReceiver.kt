package app.perry.intents

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Stop on a chat's notification, carried out here and not by the app's JavaScript. A press that waits for the JavaScript of an app
 * that has been in the background for minutes waits for a connection that is gone (the phone freezes cached apps, and the socket
 * with them), and reached Perry only once the app was opened again. This is one plain HTTPS-less call, as the quick dialogs make it
 * (PerryClient): the pairing is read from the vault, every address is tried at once, and `dashboard:stopChat` is called, in the few
 * seconds a receiver may keep running (goAsync). It says how it went to the chat's notification (modules/perry-live-activity),
 * which is in another module and so named, not linked: "Stopped" when it went, or why not, with Stop left there to press again.
 */
class StopChatReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val chatId = intent.getStringExtra("chatId")?.takeIf { it.isNotEmpty() } ?: return
    val app = context.applicationContext
    val pending = goAsync()
    thread(name = "perry-stop-chat") {
      try {
        val note = try {
          PerryClient.call("dashboard:stopChat", JSONObject().put("id", chatId), PerryClient.reach(app))
          null
        } catch (error: Failure) {
          if (error.notPaired) "Open Perry to stop it" else if (error.offline) "Couldn't reach Perry to stop it" else error.message ?: "Couldn't stop it"
        } catch (error: Exception) {
          "Couldn't reach Perry to stop it"
        }
        app.sendBroadcast(
          Intent(if (note == null) ACTION_STOPPED else ACTION_STOP_FAILED).setClassName(app.packageName, "app.perry.liveactivity.ActionReceiver")
            .putExtra("chatId", chatId).putExtra("note", note)
        )
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    // Read by name in modules/perry-live-activity (PerryNotify.ACTION_CHAT_STOPPED, ACTION_CHAT_STOP_FAILED): change together.
    const val ACTION_STOPPED = "app.perry.chat.STOPPED"
    const val ACTION_STOP_FAILED = "app.perry.chat.STOP_FAILED"
  }
}
