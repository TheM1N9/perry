/**
 * "Add a to-do" and "Today's list" (perry://intent/todo, perry://intent/today: the launcher's shortcuts and voice) without opening Perry's
 * screens, as the iPhone's intents answer in Siri. A transparent activity with one dialog, and Perry reached by plain HTTP (PerryClient):
 * no React Native starts. Anything it cannot do (not paired, Perry not reachable) says so and offers to open the app on the to-dos.
 *
 * Teardown: the work runs on one thread that the activity stops when it goes (the connection is shut, so the call ends), and its answer
 * is dropped if the activity is already gone.
 */
package app.perry.intents

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class QuickActivity : Activity() {
  private var worker: ExecutorService? = null
  private var dialog: AlertDialog? = null
  /** Which look at the list is the current one: a slower answer to an earlier link must not replace the dialog of a newer. */
  private var looks = 0

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    handle(intent)
  }

  /** A second link while one is open (singleTask): the first dialog gives way. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    dialog?.setOnDismissListener(null)
    dialog?.dismiss()
    looks++
    handle(intent)
  }

  private fun handle(intent: Intent) {
    val data = intent.data
    when (data?.path?.trimEnd('/')) {
      "/todo" -> askTodo(data.getQueryParameter("title") ?: data.getQueryParameter("text") ?: "")
      "/today" -> showToday()
      else -> openPerry("perry:///todos")
    }
  }

  private fun themed(): AlertDialog.Builder {
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    return AlertDialog.Builder(this, if (night) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
  }

  private fun show(builder: AlertDialog.Builder): AlertDialog {
    val shown = builder.create()
    // The dialog is all there is: whichever way it goes, the activity goes with it.
    shown.setOnDismissListener { finish() }
    shown.show()
    dialog = shown
    return shown
  }

  private fun openPerry(link: String) {
    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    finish()
  }

  /** What went wrong, with the way on: the to-dos in the app. */
  private fun problem(error: Throwable) {
    if (isFinishing || isDestroyed) return
    val failure = error as? Failure
    show(themed().setMessage(failure?.message ?: "Perry couldn't do that.").setPositiveButton("Open Perry") { _, _ -> openPerry(if (failure?.notPaired == true) "perry:///" else "perry:///todos") }.setNegativeButton("Close", null))
  }

  private fun work(job: () -> Unit) {
    worker?.shutdownNow()
    worker = Executors.newSingleThreadExecutor().also { it.execute(job); it.shutdown() }
  }

  /** The to-do's words, asked for (with what was said already in the box): what Perry keeps is the first 200 UTF-16 units, cut at a character. */
  private fun askTodo(said: String) {
    val box = EditText(this).apply {
      setText(said)
      setSelection(text.length)
      hint = "What should I add to your list?"
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
      maxLines = 3
    }
    val pad = (20 * resources.displayMetrics.density).toInt()
    val frame = FrameLayout(this).apply { setPadding(pad, pad / 2, pad, 0); addView(box) }
    val shown = show(themed().setTitle("Add a to-do").setView(frame).setPositiveButton("Add") { _, _ -> add(box.text.toString()) }.setNegativeButton("Cancel", null))
    shown.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
    box.requestFocus()
  }

  private fun add(words: String) {
    val parts = words.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
    val saved = StringBuilder()
    var index = 0
    while (index < parts.length) {
      val next = parts.offsetByCodePoints(index, 1)
      if (saved.length + (next - index) > 200) break
      saved.append(parts, index, next)
      index = next
    }
    val title = saved.toString().trim()
    if (title.isEmpty()) { Toast.makeText(applicationContext, "There was nothing to add.", Toast.LENGTH_LONG).show(); return }
    val context = applicationContext
    // The activity is gone a moment after the dialog, so the add is a thread of its own (it ends with the call, at most ~20 s) and
    // its answer a toast, which needs no activity.
    Thread {
      try {
        val reached = PerryClient.reach(context)
        PerryClient.call("todos:add", JSONObject().put("title", title), reached)
        Handler(Looper.getMainLooper()).post { Toast.makeText(context, "Added “$title” to your list.", Toast.LENGTH_LONG).show() }
      } catch (error: Throwable) {
        Handler(Looper.getMainLooper()).post { toastProblem(context, error) }
      }
    }.start()
  }

  private fun toastProblem(context: Context, error: Throwable) {
    Toast.makeText(context, (error as? Failure)?.message ?: "Perry couldn't do that.", Toast.LENGTH_LONG).show()
  }

  private fun showToday() {
    val context = applicationContext
    val look = ++looks
    show(themed().setMessage("Looking at your list…").setNegativeButton("Close", null))
    work {
      try {
        val reached = PerryClient.reach(context)
        val board = PerryClient.call("todos:board", JSONObject(), reached) as? JSONObject
        val text = today(board)
        runOnUiThread {
          if (isFinishing || isDestroyed || look != looks) return@runOnUiThread
          dialog?.setOnDismissListener(null)
          dialog?.dismiss()
          show(themed().setTitle("Today").setMessage(text).setPositiveButton("Open to-dos") { _, _ -> openPerry("perry:///todos") }.setNegativeButton("Close", null))
        }
      } catch (error: Throwable) {
        runOnUiThread {
          if (look != looks) return@runOnUiThread
          dialog?.setOnDismissListener(null); dialog?.dismiss(); problem(error)
        }
      }
    }
  }

  /** Due before midnight on Perry's clock, late ones included (src/todos/list.ts); said as the iPhone says it. */
  private fun today(board: JSONObject?): String {
    val zone = TimeZone.getTimeZone(board?.optString("timezone").orEmpty().ifEmpty { TimeZone.getDefault().id })
    val end = Calendar.getInstance(zone).apply {
      set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
      add(Calendar.DAY_OF_MONTH, 1)
    }.timeInMillis
    val open = board?.optJSONArray("open")
    val titles = (0 until (open?.length() ?: 0)).mapNotNull { index ->
      val todo = open!!.optJSONObject(index) ?: return@mapNotNull null
      if (todo.has("dueAt") && !todo.isNull("dueAt") && todo.optDouble("dueAt") < end) todo.optString("title") else null
    }
    if (titles.isEmpty()) return "Nothing is due today."
    val shown = titles.take(5).joinToString(", ")
    val more = if (titles.size > 5) ", and ${titles.size - 5} more" else ""
    val count = if (titles.size == 1) "1 thing" else "${titles.size} things"
    return "You have $count today: $shown$more."
  }

  override fun onDestroy() {
    super.onDestroy()
    // Stops what is under way (a connection is shut by its own timeout at the latest), and the dialog cannot leak the window.
    worker?.shutdownNow()
    dialog?.setOnDismissListener(null)
    dialog?.dismiss()
    dialog = null
  }
}
