package app.perry.intents

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors

/** Perry's own words for what went wrong (the iPhone's PerryIntentError). */
internal class Failure(message: String, val notPaired: Boolean = false, val offline: Boolean = false) : Exception(message)

internal class Reached(val urls: List<String>, val key: String, val origin: String)

/**
 * A small plain client for the few calls the quick dialogs make (the iPhone's PerryClient.swift): a probe of every address at once,
 * then one call. No React Native and no JavaScript, so it is quick and small.
 */
internal object PerryClient {
  private const val PROBE_MS = 5_000
  private const val CALL_MS = 15_000

  private fun notPaired() = Failure("Perry isn't set up on this phone yet. Open the Perry app and pair it with your computer.", notPaired = true)
  private fun offline() = Failure("I can't reach Perry on your computer. Check that it's on and that this phone can reach it.", offline = true)

  /** Plain http to anything but this device or Tailscale (which encrypts what it carries): the key is not sent over it while an encrypted address is still being asked. */
  private fun unencrypted(origin: String): Boolean {
    val url = try { URL(origin) } catch (error: Exception) { return false }
    if (url.protocol != "http") return false
    val host = url.host.lowercase().removePrefix("[").removeSuffix("]")
    if (host == "localhost" || host == "::1" || host.startsWith("127.") || host.endsWith(".ts.net") || host.startsWith("fd7a:115c:a1e0:")) return false
    val parts = host.split(".").mapNotNull { it.toIntOrNull() }
    if (parts.size == 4 && parts[0] == 100 && parts[1] in 64..127) return false
    return true
  }

  private fun open(url: String, timeout: Int): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
    connectTimeout = timeout
    readTimeout = timeout
    // Perry never redirects: one that does is a sign-in page on the network, and the key must not follow it.
    instanceFollowRedirects = false
  }

  private fun probe(origin: String, serverId: String): Boolean = try {
    val connection = open("${origin.trimEnd('/')}/api/version", PROBE_MS)
    try {
      connection.setRequestProperty("accept", "application/json")
      connection.responseCode == 200 && JSONObject(connection.inputStream.bufferedReader().readText()).optString("serverId") == serverId
    } finally {
      connection.disconnect()
    }
  } catch (error: Exception) {
    false
  }

  fun reach(context: Context, secureOnly: Boolean = false): Reached {
    val session = SessionVault.load(context)?.let { try { JSONObject(it) } catch (error: Exception) { null } } ?: throw notPaired()
    val urlsJson = session.optJSONArray("urls")
    val urls = (0 until (urlsJson?.length() ?: 0)).map { urlsJson!!.getString(it) }
      .filter { !secureOnly || !unencrypted(it) }
    val key = session.optString("key")
    val serverId = session.optString("serverId")
    if (urls.isEmpty() || key.isEmpty() || serverId.isEmpty()) throw notPaired()
    val pool = Executors.newFixedThreadPool(urls.size)
    try {
      val completion = ExecutorCompletionService<Pair<Int, Boolean>>(pool)
      urls.forEachIndexed { index, origin -> completion.submit { index to probe(origin, serverId) } }
      val answered = BooleanArray(urls.size)
      val good = BooleanArray(urls.size)
      repeat(urls.size) {
        val (index, ok) = completion.take().get()
        answered[index] = true
        good[index] = ok
        // The first in order that answered as Perry, unless it is plain http and an encrypted address is still being asked.
        var askingEncrypted = false
        for (position in urls.indices) {
          val open = unencrypted(urls[position])
          if (!answered[position]) { askingEncrypted = askingEncrypted || !open; continue }
          if (good[position] && !(open && askingEncrypted)) return Reached(urls, key, urls[position].trimEnd('/'))
        }
      }
    } finally {
      pool.shutdownNow()
    }
    throw offline()
  }

  /** One of Perry's functions (POST /api/backend/call), as the app makes them. Its key goes in the arguments, as the app's calls do. */
  fun call(path: String, args: JSONObject, reached: Reached): Any? {
    val connection = open("${reached.origin}/api/backend/call", CALL_MS)
    try {
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.setRequestProperty("content-type", "application/json")
      connection.outputStream.use { it.write(JSONObject().put("path", path).put("args", args.put("key", reached.key)).toString().toByteArray()) }
      val status = connection.responseCode
      val text = (if (status in 200..299) connection.inputStream else connection.errorStream)?.bufferedReader()?.readText() ?: ""
      val body = try { JSONObject(text) } catch (error: Exception) { null }
      if (status == 200 && body != null && !body.has("error")) return body.opt("value").takeUnless { it == JSONObject.NULL }
      val message = body?.optString("error").orEmpty().ifEmpty { "Perry answered $status." }
      // An older Perry has no such function (the app says the same: src/perry/skew.ts).
      if (status == 404 && Regex("\\bno (?:public )?(?:function|query|mutation|action) named\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)) throw Failure("Update Perry on your computer to use this.")
      if (status == 401 || status == 403) throw notPaired()
      throw Failure("Perry couldn't do that: $message")
    } catch (error: Failure) {
      throw error
    } catch (error: Exception) {
      throw offline()
    } finally {
      connection.disconnect()
    }
  }
}
