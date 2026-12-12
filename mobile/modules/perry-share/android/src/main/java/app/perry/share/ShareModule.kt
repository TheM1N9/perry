/** What another app sent to Perry (ACTION_SEND, plugins/share): its text, and each file copied once into the app's cache by stream. */
package app.perry.share

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

class ShareModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PerryShare")
    Events("onShared")

    /** What the activity was opened with, or what came while nobody listened (unpaired), once: a second call finds nothing. Off the main thread: it copies files. */
    AsyncFunction("takeShared") {
      val waiting = synchronized(lock) { pending.toList().also { pending.clear() } }
      val all = waiting + listOfNotNull(read(appContext.currentActivity?.intent))
      if (all.isEmpty()) null else merge(all)
    }

    /** The share inbox is only there while the phone is paired. */
    OnStartObserving("onShared") { synchronized(lock) { listening = true } }
    OnStopObserving("onShared") { synchronized(lock) { listening = false } }

    /** The app was already running when something was sent to it. Kept for the inbox when none is listening, not dropped. */
    OnNewIntent { intent ->
      Thread {
        val shared = read(intent) ?: return@Thread
        // Whether anyone listens and keeping it for later are one step: the inbox starting to listen between them would find nothing.
        val kept = synchronized(lock) { (!listening).also { if (it) pending.add(shared) } }
        if (!kept) sendEvent("onShared", shared)
      }.start()
    }
  }

  private val lock = Any()
  private var listening = false
  /** Every share that came while nobody listened, in order: the owner may share twice before pairing. */
  private val pending = mutableListOf<Map<String, Any?>>()

  /** Shares as one: the words on lines of their own, the files together. */
  private fun merge(shares: List<Map<String, Any?>>): Map<String, Any?> = mapOf(
    "text" to shares.mapNotNull { it["text"] as? String }.joinToString("\n").ifEmpty { null },
    "files" to shares.flatMap { (it["files"] as? List<*>) ?: emptyList<Any?>() },
  )

  @Suppress("DEPRECATION")
  private fun read(intent: Intent?): Map<String, Any?>? {
    val context = appContext.reactContext ?: return null
    val uris: List<Uri> = when (intent?.action) {
      Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
      Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()
      else -> return null
    }
    val text = intent.getStringExtra(Intent.EXTRA_TEXT)
    // Taken: the same intent is not read again when the app comes back to the front.
    intent.action = Intent.ACTION_MAIN
    val folder = File(context.cacheDir, "shared").apply { mkdirs() }
    // Only as many as the app takes (its MOST_FILES): copying the rest of a large share would be for nothing.
    val files = uris.take(10).mapNotNull { uri -> copy(context, uri, folder) }
    if (text == null && files.isEmpty()) return null
    return mapOf("text" to text, "files" to files)
  }

  private fun copy(context: Context, uri: Uri, folder: File): Map<String, Any?>? = try {
    val name = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) cursor.getString(0) else null
    } ?: uri.lastPathSegment ?: "file"
    val target = File(folder, "${UUID.randomUUID()}-${name.replace('/', '_')}")
    context.contentResolver.openInputStream(uri)?.use { input -> target.outputStream().use { output -> input.copyTo(output) } } ?: throw java.io.IOException("no stream")
    mapOf("uri" to "file://${target.absolutePath}", "name" to name, "mime" to (context.contentResolver.getType(uri) ?: "application/octet-stream"), "size" to target.length())
  } catch (error: Exception) {
    null
  }
}
