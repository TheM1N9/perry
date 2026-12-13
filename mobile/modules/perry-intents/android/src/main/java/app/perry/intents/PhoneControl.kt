package app.perry.intents

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import app.perry.liveactivity.PerryNotify
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject

/** FCM only wakes the paired client. Its payload never contains input, screen data or credentials. */
class PhoneWake : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (remoteMessage.data["kind"] == "phone_use") PhoneControl.wake(applicationContext)
    else super.onMessageReceived(remoteMessage)
  }
}

class StopPhone : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    PhoneControl.revoke(context) { pending.finish() }
  }
}

internal object PhoneControl {
  const val ID = 2101
  @Volatile var statusChanged: (() -> Unit)? = null
  @Volatile var turn: String? = null
    private set
  // Both FCM and Expo can signal the same job. Keep at most one more wake, never a queue of actions.
  // No permanent threads. While usable, Accessibility or the projection service keeps the process alive.
  private val worker = ThreadPoolExecutor(0, 1, 1, TimeUnit.SECONDS, ArrayBlockingQueue(1), ThreadPoolExecutor.DiscardPolicy())
  fun wake(context: Context) {
    val app = context.applicationContext
    worker.execute { run(app) }
  }

  private fun prefs(context: Context) = context.getSharedPreferences("phone_access", Context.MODE_PRIVATE)
  fun enabled(context: Context) = prefs(context).getString("generation", null)
  fun enable(context: Context, generation: String) {
    check(notifications(context))
    prefs(context).edit().putString("generation", generation).apply()
  }

  fun stop(context: Context) {
    prefs(context).edit().clear().apply()
    turn = null
    context.stopService(Intent(context, ScreenCapture::class.java))
    PerryNotify.manager(context).cancel(ID)
    statusChanged?.invoke()
  }

  /** Notification Stop and removal of the system permission must also release the paired computer. */
  fun revoke(context: Context, finished: () -> Unit = {}) {
    val generation = enabled(context) ?: return finished()
    val activeTurn = turn
    stop(context)
    val app = context.applicationContext
    thread(name = "perry-phone-stop") {
      try {
        val server = PerryClient.reach(app, secureOnly = true)
        PerryClient.call("phoneUse:stop", JSONObject().put("generation", generation).put("turn", activeTurn), server)
      } catch (_: Exception) {
        // Local access is already revoked, even when offline.
      } finally { finished() }
    }
  }

  fun notifications(context: Context): Boolean {
    PerryNotify.ensureChannels(context)
    return PerryNotify.allowed(context) && (Build.VERSION.SDK_INT < 26 ||
      PerryNotify.manager(context).getNotificationChannel(PerryNotify.CHAT_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
  }

  fun notice(context: Context, title: String, timeout: Long = 0): Notification {
    PerryNotify.ensureChannels(context)
    val stop = PendingIntent.getBroadcast(context, 0, Intent(context, StopPhone::class.java), PendingIntent.FLAG_IMMUTABLE)
    val builder = PerryNotify.builder(context, PerryNotify.CHAT_CHANNEL)
      .setSmallIcon(PerryNotify.drawable(context, "perry_ic_chat"))
      .setContentTitle(title).setContentText("Stop to turn off phone access.")
      .setContentIntent(PerryNotify.open(context, "perry:///settings/phone"))
      .setOngoing(true).setOnlyAlertOnce(true)
      .addAction(PerryNotify.action(context, PerryNotify.drawable(context, "perry_ic_stop"), "Stop", stop))
    // Android also sends the delete intent on timeout. Only a dismissal should revoke access.
    if (timeout == 0L) builder.setDeleteIntent(stop)
    if (Build.VERSION.SDK_INT >= 26 && timeout > 0) builder.setTimeoutAfter(timeout)
    if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return PerryNotify.promote(builder, "Perry").build()
  }

  /** FCM and the foreground subscription can race. The server also atomically consumes each request once. */
  private fun run(context: Context) {
    val generation = enabled(context) ?: return
    fun ready() = generation == enabled(context) && notifications(context) &&
      !context.getSystemService(KeyguardManager::class.java).isDeviceLocked && context.getSystemService(PowerManager::class.java).isInteractive
    try {
      if (!ready()) return
      val server = PerryClient.reach(context, secureOnly = true)
      val job = PerryClient.call("phoneUse:claim", JSONObject().put("generation", generation), server) as? JSONObject ?: return
      val id = job.getString("id")
      val input = job.getJSONObject("input")
      val answer = JSONObject().put("id", id)
      if (!ready()) return
      turn = job.getString("turn")
      val manager = PerryNotify.manager(context)
      manager.notify(ID, notice(context, "Perry is using this phone"))
      try {
        // Re-check after the network round trip and before touching the foreground window.
        if (PerryClient.call("phoneUse:verify", JSONObject().put("id", id), server) != true || !ready()) return
        try {
          if (input.getString("action") == "screenshot") {
            val capture = checkNotNull(ScreenCapture.current)
            answer.put("jpeg", capture.jpeg())
            check(ScreenCapture.current === capture)
          } else {
            answer.put("text", checkNotNull(PhoneAccessibility.current).perform(input, ::ready))
          }
        } catch (_: Exception) {
          answer.remove("jpeg")
          answer.put("failed", true)
        }
        if (ready()) PerryClient.call("phoneUse:complete", answer, server)
      } finally {
        if (ScreenCapture.current != null && generation == enabled(context)) manager.notify(ID, notice(context, "Perry can see your shared screen"))
        else if (!ready()) manager.cancel(ID)
        else if (Build.VERSION.SDK_INT >= 26) manager.notify(ID, notice(context, "Perry used this phone", 15_000L))
        else manager.cancel(ID)
      }
    } catch (_: Exception) {
      // Fail closed. The MCP deadline releases the request if the paired server disappeared.
    }
  }
}
