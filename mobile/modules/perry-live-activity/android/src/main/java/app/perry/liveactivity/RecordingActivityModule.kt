/**
 * src/library/live-activity.ts on Android: the meeting recording as an ongoing notification (a "Live Update" on Android 16) with the
 * system's own chronometer, "Recording" or "Paused", and Pause/Continue and Stop buttons that come back as `onAction`.
 *
 * It does not start a service of its own. While a meeting records, expo-audio's microphone service is the foreground service and
 * already shows a notification under PerryNotify.RECORDING_ID; this one is posted under that id and replaces it, so the service keeps
 * the process alive and the person sees one notification. The clock is the notification's `when` with a chronometer: nothing in
 * JavaScript or here ticks, and nothing runs between the few calls a meeting makes (start, pause, continue, writing, end).
 */
package app.perry.liveactivity

import android.app.Notification
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecordingActivityModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  /** What the recording notification should be now: put back if expo-audio's service posts its own over it (it starts a moment after the recording does). */
  private var latest: Notification? = null

  override fun definition() = ModuleDefinition {
    Name("PerryLiveActivity")
    Events("onAction")

    // The buttons are delivered while JavaScript listens, and to no one after it stops (a closed screen, a reload).
    OnStartObserving { ActionBridge.recording = { action -> sendEvent("onAction", mapOf("action" to action)) } }
    OnStopObserving { ActionBridge.recording = null }
    OnDestroy {
      ActionBridge.recording = null
      latest = null
      main.removeCallbacksAndMessages(null)
    }

    /** `startedAt` and `pausedAt` in milliseconds since 1970. False when the person turned notifications off. */
    AsyncFunction("show") { phase: String, startedAt: Double, pausedAt: Double? ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      if (!PerryNotify.allowed(context)) return@AsyncFunction false
      PerryNotify.ensureChannels(context)
      val manager = PerryNotify.manager(context)
      if (phase == "writing") {
        // Recording is over: the service takes its notification down with it, and "Writing notes…" is a plain one that goes by itself.
        latest = null
        main.removeCallbacksAndMessages(null)
        manager.cancel(PerryNotify.RECORDING_ID)
        manager.notify(PerryNotify.WRITING_ID, writing(context))
      } else {
        val notification = recording(context, phase == "paused", startedAt.toLong(), pausedAt?.toLong())
        latest = notification
        manager.notify(PerryNotify.RECORDING_ID, notification)
        assertOwnership(context)
      }
      true
    }

    /** Ends it at once; "Writing notes…" has its own timeout (a few seconds), so a later end leaves it be. */
    AsyncFunction("end") { afterSeconds: Double ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      val manager = PerryNotify.manager(context)
      latest = null
      main.removeCallbacksAndMessages(null)
      manager.cancel(PerryNotify.RECORDING_ID)
      if (afterSeconds <= 0) manager.cancel(PerryNotify.WRITING_ID)
    }
  }

  /**
   * expo-audio's service binds a moment after the recording starts and then posts its own notification under the same id, which would
   * replace this one. A few looks in the first seconds (not a timer that keeps running) put this one back if that happened.
   */
  private fun assertOwnership(context: Context) {
    main.removeCallbacksAndMessages(null)
    for (delay in longArrayOf(400, 1_200, 3_000)) main.postDelayed({
      val notification = latest ?: return@postDelayed
      val manager = PerryNotify.manager(context)
      // `channelId` is Android 8's: before it there is no one else's notification to tell this from, so it is posted again.
      val ours = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.activeNotifications.any { it.id == PerryNotify.RECORDING_ID && it.notification.channelId == PerryNotify.RECORDING_CHANNEL }
      if (!ours) manager.notify(PerryNotify.RECORDING_ID, notification)
    }, delay)
  }

  private fun recording(context: Context, paused: Boolean, startedAt: Long, pausedAt: Long?): Notification {
    val builder = PerryNotify.builder(context, PerryNotify.RECORDING_CHANNEL)
      .setSmallIcon(PerryNotify.drawable(context, "perry_ic_mic"))
      .setContentTitle(if (paused) "Paused" else "Recording")
      .setContentText(if (paused) "Paused at ${PerryNotify.clock((pausedAt ?: System.currentTimeMillis()) - startedAt)}" else "Perry is taking meeting notes")
      .setContentIntent(PerryNotify.open(context))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setLocalOnly(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setColor(0xFFE5484D.toInt())
    if (paused) {
      // A clock that stands still: the chronometer is off, and the chip says Paused.
      builder.setShowWhen(false).setUsesChronometer(false)
    } else {
      // The system draws the clock from this moment on; JavaScript and this module have nothing to update.
      builder.setWhen(startedAt).setShowWhen(true).setUsesChronometer(true)
    }
    val toggle = if (paused) PerryNotify.action(context, PerryNotify.drawable(context, "perry_ic_play"), "Continue", PerryNotify.broadcast(context, PerryNotify.ACTION_RESUME))
    else PerryNotify.action(context, PerryNotify.drawable(context, "perry_ic_pause"), "Pause", PerryNotify.broadcast(context, PerryNotify.ACTION_PAUSE))
    builder.addAction(toggle)
    builder.addAction(PerryNotify.action(context, PerryNotify.drawable(context, "perry_ic_stop"), "Stop", PerryNotify.broadcast(context, PerryNotify.ACTION_STOP)))
    return PerryNotify.promote(builder, if (paused) "Paused" else null).build()
  }

  private fun writing(context: Context): Notification {
    val builder = PerryNotify.builder(context, PerryNotify.RECORDING_CHANNEL)
      .setSmallIcon(PerryNotify.drawable(context, "perry_ic_mic"))
      .setContentTitle("Writing notes…")
      .setContentText("Perry is writing up your meeting")
      .setContentIntent(PerryNotify.open(context))
      .setShowWhen(false)
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
      .setLocalOnly(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setTimeoutAfter(WRITING_MS)
    return builder.build()
  }

  private companion object {
    /** A little longer than the six seconds src/library/live-activity.ts says it stays. */
    const val WRITING_MS = 8_000L
  }
}
