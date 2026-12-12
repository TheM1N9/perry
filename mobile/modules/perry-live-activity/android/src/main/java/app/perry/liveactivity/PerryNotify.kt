/**
 * What the recording's and a chat's notifications share (src/library/live-activity.ts, src/chats/live-activity.ts): their channels,
 * the builder, and the Android 16 "Live Updates" request. Platform `Notification.Builder` throughout: the promoted-ongoing calls exist
 * only there, and the same builder runs from the app's minimum version (24) up.
 */
package app.perry.liveactivity

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle

internal object PerryNotify {
  const val RECORDING_CHANNEL = "perry_recording"
  const val CHAT_CHANNEL = "perry_chat_progress"

  /**
   * expo-audio's microphone service posts its foreground notification under this id (AudioRecordingService, NOTIFICATION_ID). Ours is
   * posted under the same one, so it replaces that notification in place: one notification for the recording, not two, and the
   * service taking it down when the recording ends takes ours too.
   */
  const val RECORDING_ID = 2001
  const val WRITING_ID = 2002
  const val CHAT_ID = 2100

  const val ACTION_PAUSE = "app.perry.recording.PAUSE"
  const val ACTION_RESUME = "app.perry.recording.RESUME"
  const val ACTION_STOP = "app.perry.recording.STOP"
  const val ACTION_CHAT_STALE = "app.perry.chat.STALE"
  /** Said by modules/perry-intents (StopChatReceiver) once Stop on a chat's notification was, or was not, carried out. */
  const val ACTION_CHAT_STOPPED = "app.perry.chat.STOPPED"
  const val ACTION_CHAT_STOP_FAILED = "app.perry.chat.STOP_FAILED"
  const val EXTRA_CHAT = "chatId"

  fun manager(context: Context): NotificationManager = context.getSystemService(NotificationManager::class.java)

  /** The phone lets Perry post (Android 13's permission, and the person's own switch). */
  fun allowed(context: Context): Boolean = manager(context).areNotificationsEnabled()

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = manager(context)
    // Low: no sound and no pop-up, yet shown on the lock screen and promoted. The notifications update in place, so nothing here needs to alert.
    for ((id, name, description) in listOf(
      Triple(RECORDING_CHANNEL, "Meeting recording", "Shows while Perry records a meeting, with Pause and Stop."),
      Triple(CHAT_CHANNEL, "Reply in progress", "Shows a reply Perry is working on while you are away from the chat.")
    )) {
      if (manager.getNotificationChannel(id) != null) continue
      manager.createNotificationChannel(NotificationChannel(id, name, NotificationManager.IMPORTANCE_LOW).apply {
        this.description = description
        setShowBadge(false)
        enableVibration(false)
        enableLights(false)
        setSound(null, null)
      })
    }
  }

  @Suppress("DEPRECATION")
  fun builder(context: Context, channel: String): Notification.Builder =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel)
    else Notification.Builder(context).setPriority(Notification.PRIORITY_LOW)

  /**
   * Asks Android 16 to promote the notification: a chip in the status bar and a place on the lock screen and always-on display.
   * It needs a title, to be ongoing, and no custom views; `chip` is the chip's text when it should not be the running clock. Android
   * before 16 ignores the call, and so does 16 when the person turned Live Updates off for Perry: it is then an ordinary ongoing one.
   */
  fun promote(builder: Notification.Builder, chip: String?): Notification.Builder {
    if (Build.VERSION.SDK_INT >= 36) {
      // Not every build of Android 16 has the builder's setters (an emulator image of 16.0 has not, and a call to a missing method throws), so the
      // method is used where it exists, and the extras it writes are set either way (androidx does the same).
      try {
        Notification.Builder::class.java.getMethod("setRequestPromotedOngoing", java.lang.Boolean.TYPE).invoke(builder, true)
      } catch (error: ReflectiveOperationException) {
        // Left to the extras below.
      }
      builder.addExtras(Bundle().apply {
        putBoolean("android.requestPromotedOngoing", true)
        if (chip != null) putString("android.shortCriticalText", chip)
      })
    }
    return builder
  }

  fun action(context: Context, icon: Int, title: String, intent: PendingIntent): Notification.Action =
    Notification.Action.Builder(Icon.createWithResource(context, icon), title, intent).build()

  fun drawable(context: Context, name: String): Int = context.resources.getIdentifier(name, "drawable", context.packageName)

  /** A button that runs in the app's own process (ActionReceiver). */
  fun broadcast(context: Context, action: String, chatId: String? = null): PendingIntent {
    val intent = Intent(context, ActionReceiver::class.java).setAction(action)
    if (chatId != null) intent.putExtra(EXTRA_CHAT, chatId)
    return PendingIntent.getBroadcast(context, (action + chatId).hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** A tap: the app on the screen it was on, or on a link of its own (perry:///chat/<id>, which the router opens). */
  fun open(context: Context, link: String? = null): PendingIntent {
    val intent = if (link == null) context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
    else Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName)
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, link.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** 3:07, or 1:02:09. */
  fun clock(millis: Long): String {
    val total = (millis.coerceAtLeast(0) / 1000)
    val hours = total / 3600
    val minutes = (total % 3600) / 60
    val seconds = total % 60
    return if (hours > 0) "%d:%02d:%02d".format(hours, minutes, seconds) else "%d:%02d".format(minutes, seconds)
  }
}
