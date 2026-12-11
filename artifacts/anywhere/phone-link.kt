/** phone-link.swift, for Android's link (mobile/modules/perry-anywhere/android) on a desktop's Java. */
package app.perry.anywhere

import kotlinx.coroutines.runBlocking

private fun text(line: String, name: String) = Regex("\"$name\":\"([^\"]*)\"").find(line)?.groupValues?.get(1)

fun main(): Unit = runBlocking {
  var link: AnywhereLink? = null
  while (true) {
    val line = readlnOrNull() ?: break
    val ports = Regex("\"ports\":\\[([^\\]]*)]").find(line)?.groupValues?.get(1)?.split(",")?.map { it.toInt() } ?: emptyList()
    val said = try {
      when (text(line, "what")) {
        "newKey" -> AnywhereSetup.newKey().let { (secret, id) -> ",\"secret\":\"$secret\",\"id\":\"$id\"" }
        "start" -> {
          val setup = AnywhereSetup(text(line, "secret")!!, text(line, "perry")!!, null)
          if (link?.setup != setup) { link?.close(); link = AnywhereLink(setup, ports) }
          ",\"port\":${link!!.port}"
        }
        // Android leaves an app its port.
        "reopen" -> ",\"port\":${link!!.port}"
        "hangUp" -> { link!!.hangUp(); "" }
        "stop" -> { link?.close(); link = null; "" }
        "status" -> (link?.status() ?: (null to false)).let { (path, removed) -> (if (path == null) "" else ",\"path\":\"$path\"") + ",\"removed\":$removed" }
        else -> error(line)
      }
    } catch (error: Exception) {
      ",\"error\":\"${error.message}\""
    }
    println("{\"n\":${Regex("\"n\":(\\d+)").find(line)!!.groupValues[1]}$said}")
  }
  link?.close()
  kotlin.system.exitProcess(0)
}
