/**
 * A running chat reply as one ongoing notification, drawn from what src/chats/live-activity.ts says (the same words as the iPhone's
 * ChatWidget.swift). Everything it needs is kept in a small SharedPreferences file, so the ones that run without JavaScript (the
 * "out of date" alarm, the answer to a Stop) and a push that updates it later work from the same state.
 *
 * PUSH HOOK (phase 3, FCM): a FirebaseMessagingService that gets Perry's "chat activity" message calls [update] with the chat's
 * fields. It posts or changes the notification exactly as the app's own JavaScript does and, like it, keeps the one-at-a-time rule.
 * Nothing here asks for a token or registers with Firebase yet; `watchPush` in ChatActivityModule is where the app will.
 */
package app.perry.liveactivity

import android.app.AlarmManager
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

internal data class Chat(
  val chatId: String,
  val title: String,
  /** "working", "needs-you", "done", "failed" or "stopped". */
  val state: String,
  val step: String,
  /** Milliseconds since 1970. */
  val startedAt: Long,
  val endedAt: Long? = null,
) {
  val running get() = state == "working" || state == "needs-you"
}

internal object ChatNotifier {
  private const val FILE = "perry_chat_activity"
  private const val STALE_MIN_SECONDS = 600.0

  private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  /** The chat whose notification is up, or the one last up. */
  fun load(context: Context): Chat? {
    val prefs = prefs(context)
    val id = prefs.getString("chatId", null) ?: return null
    return Chat(
      id, prefs.getString("title", "") ?: "", prefs.getString("state", "working") ?: "working", prefs.getString("step", "") ?: "",
      prefs.getLong("startedAt", 0), if (prefs.contains("endedAt")) prefs.getLong("endedAt", 0) else null,
    )
  }

  private fun save(context: Context, chat: Chat?) {
    val edit = prefs(context).edit()
    // The pending Stop is its own key: it outlives a notification that is replaced.
    for (key in listOf("chatId", "title", "state", "step", "startedAt", "endedAt")) edit.remove(key)
    if (chat != null) {
      edit.putString("chatId", chat.chatId).putString("title", chat.title).putString("state", chat.state).putString("step", chat.step).putLong("startedAt", chat.startedAt)
      chat.endedAt?.let { edit.putLong("endedAt", it) }
    }
    edit.apply()
  }

  /** The chat on screen, if its notification is still up. */
  fun current(context: Context): String? {
    val chat = load(context) ?: return null
    val up = PerryNotify.manager(context).activeNotifications.any { it.id == PerryNotify.CHAT_ID }
    return if (up) chat.chatId else null
  }

  /**
   * Says this chat's state: starts the notification, or changes the one up. One at a time: a different chat's replaces it, as the
   * same id does. `staleSeconds` > 0 sets the alarm that marks it out of date if nothing says more by then (no process need be alive);
   * 0 clears it. False when the person turned notifications off.
   */
  fun update(context: Context, chat: Chat, staleSeconds: Double = 0.0): Boolean {
    if (!PerryNotify.allowed(context)) return false
    // A reply that was stopped from the notification stays "Stopped": the app's own watch, awake, then sees the chat idle and says "Reply ready" over it.
    val saved = load(context)
    if (saved?.chatId == chat.chatId && saved.state == "stopped" && (chat.state == "done" || chat.state == "failed")) return true
    PerryNotify.ensureChannels(context)
    save(context, chat)
    PerryNotify.manager(context).notify(PerryNotify.CHAT_ID, build(context, chat, stale = false, timeoutMs = 0))
    // The app's timers do not run while it is in the background (React Native pauses them), so JavaScript cannot refresh the notification
    // every 45 s as it does on the iPhone: the window is much longer, and only the owner's absence of any news for that long marks it out of date.
    if (staleSeconds > 0 && chat.running) scheduleStale(context, maxOf(staleSeconds, STALE_MIN_SECONDS)) else cancelStale(context)
    return true
  }

  /** What it last said stays `afterSeconds`, then it goes (at once for 0). Not for a reply still running. */
  fun end(context: Context, chatId: String?, afterSeconds: Double) {
    val chat = load(context)
    if (chatId != null && chat?.chatId != chatId) return
    cancelStale(context)
    val manager = PerryNotify.manager(context)
    if (afterSeconds > 0 && chat != null && !chat.running && PerryNotify.allowed(context)) {
      manager.notify(PerryNotify.CHAT_ID, build(context, chat, stale = false, timeoutMs = (afterSeconds * 1000).toLong()))
      return
    }
    manager.cancel(PerryNotify.CHAT_ID)
    save(context, null)
  }

  /** The alarm's turn: a step long gone is not shown as the current one. Same words as the iPhone's "Open Perry to see progress". */
  fun markStale(context: Context) {
    val chat = load(context) ?: return
    if (!chat.running || current(context) == null) return
    PerryNotify.manager(context).notify(PerryNotify.CHAT_ID, build(context, chat, stale = true, timeoutMs = 0))
  }

  private fun alarm(context: Context): Pair<AlarmManager, PendingIntent> =
    context.getSystemService(AlarmManager::class.java) to PerryNotify.broadcast(context, PerryNotify.ACTION_CHAT_STALE)

  private fun scheduleStale(context: Context, seconds: Double) {
    val (manager, intent) = alarm(context)
    // Inexact and allowed in Doze: no permission, and the phone may batch it with others. Replaces the one set before.
    val at = System.currentTimeMillis() + (seconds * 1000).toLong()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) manager.setAndAllowWhileIdle(AlarmManager.RTC, at, intent) else manager.set(AlarmManager.RTC, at, intent)
  }

  private fun cancelStale(context: Context) {
    val (manager, intent) = alarm(context)
    manager.cancel(intent)
  }

  /** What is said under the title (ChatWidget.swift `line`). */
  private fun line(chat: Chat, stale: Boolean): String {
    if (stale && chat.running) return "Open Perry to see progress"
    return when (chat.state) {
      "needs-you" -> if (chat.step.isEmpty()) "Needs you" else "Needs you · ${chat.step}"
      "done" -> if (chat.step.isEmpty()) "Reply ready" else "Reply ready\n${chat.step}"
      else -> chat.step
    }
  }

  private fun build(context: Context, chat: Chat, stale: Boolean, timeoutMs: Long): Notification {
    val text = line(chat, stale)
    val builder = PerryNotify.builder(context, PerryNotify.CHAT_CHANNEL)
      .setSmallIcon(PerryNotify.drawable(context, "perry_ic_chat"))
      .setContentTitle(chat.title.ifEmpty { "Perry" })
      .setContentText(text.substringBefore('\n'))
      // A tap opens the chat, as the iPhone's widgetURL does.
      .setContentIntent(PerryNotify.open(context, "perry:///chat/${chat.chatId}"))
      .setOnlyAlertOnce(true)
      .setLocalOnly(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
    if (text.contains('\n')) builder.setStyle(Notification.BigTextStyle().bigText(text))
    when (chat.state) {
      "needs-you" -> builder.setColor(0xFFF5A524.toInt())
      "done" -> builder.setColor(0xFF30A46C.toInt())
      "failed" -> builder.setColor(0xFFE5484D.toInt())
      else -> {}
    }
    if (chat.running) {
      builder.setOngoing(true).setWhen(chat.startedAt).setShowWhen(true).setUsesChronometer(true)
      builder.addAction(PerryNotify.action(context, PerryNotify.drawable(context, "perry_ic_stop"), "Stop", stopIntent(context, chat.chatId)))
      if (Build.VERSION.SDK_INT >= 36 && chat.state == "working") {
        // Android 16's progress style, with no end to it: the reply's length is not known.
        builder.setStyle(Notification.ProgressStyle().setProgressIndeterminate(true))
      }
      PerryNotify.promote(builder, if (chat.state == "needs-you") "Needs you" else null)
    } else {
      // The clock stands still where the reply ended.
      val ended = chat.endedAt ?: System.currentTimeMillis()
      builder.setOngoing(false).setAutoCancel(true).setShowWhen(false).setUsesChronometer(false).setSubText(PerryNotify.clock(ended - chat.startedAt))
      if (timeoutMs > 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(timeoutMs)
    }
    return builder.build()
  }

  /**
   * Stop is carried out by a receiver of its own that asks Perry itself, with no JavaScript (app.perry.intents.StopChatReceiver, in
   * another module and so named): the app's JavaScript is not reached for a press an hour after the app went to the background.
   * It answers to ActionReceiver, which comes to [stopped] or [stopFailed].
   */
  private fun stopIntent(context: Context, chatId: String): PendingIntent {
    val intent = Intent().setClassName(context.packageName, "app.perry.intents.StopChatReceiver").putExtra(PerryNotify.EXTRA_CHAT, chatId).setAction("app.perry.chat.STOP.$chatId")
    return PendingIntent.getBroadcast(context, chatId.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** Perry stopped the reply: it says so for a moment, as the app's own Stop does (src/chats/live-activity-watch.tsx). */
  fun stopped(context: Context, chatId: String) {
    val chat = load(context) ?: return
    if (chat.chatId != chatId || !chat.running || current(context) == null) return
    update(context, chat.copy(state = "stopped", step = "Stopped", endedAt = System.currentTimeMillis()))
    end(context, chatId, STOPPED_SECONDS)
  }

  /** Stop did not get through: why, in the notification, whose Stop can be pressed again. */
  fun stopFailed(context: Context, chatId: String, note: String?) {
    val chat = load(context) ?: return
    if (chat.chatId != chatId || !chat.running || current(context) == null) return
    // The reply goes on: its "out of date" alarm is set again, as the app's own update would.
    update(context, chat.copy(step = note ?: "Couldn't stop it"), STOP_FAILED_STALE_SECONDS)
  }

  private const val STOPPED_SECONDS = 20.0
  private const val STOP_FAILED_STALE_SECONDS = 600.0
}
