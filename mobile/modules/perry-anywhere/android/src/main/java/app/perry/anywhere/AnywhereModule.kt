/** AnywhereLink for the app (src/perry/anywhere.ts). Opened by the app's own code: no update of it comes before that on Android. */
package app.perry.anywhere

import android.os.SystemClock
import computer.iroh.IrohAndroid
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AnywhereModule : Module() {
  private var link: AnywhereLink? = null
  /** By the clock that goes on while the phone sleeps; the link's own stops with it. */
  private var leftAt: Long? = null

  override fun definition() = ModuleDefinition {
    Name("PerryAnywhere")

    AsyncFunction("newKey") {
      prepare()
      val (secret, id) = AnywhereSetup.newKey()
      mapOf("secret" to secret, "id" to id)
    }

    AsyncFunction("start") { secret: String, perry: String, relays: List<String>? ->
      prepare()
      val setup = AnywhereSetup(secret, perry, relays)
      synchronized(this@AnywhereModule) {
        val open = link?.takeIf { it.setup == setup && it.open } ?: run {
          link?.close()
          link = null
          AnywhereLink(setup, PORTS).also { link = it }
        }
        open.port
      }
    }

    AsyncFunction("stop") { stop() }

    AsyncFunction("status") Coroutine { ->
      val (path, removed) = synchronized(this@AnywhereModule) { link }?.status() ?: (null to false)
      mapOf("path" to path, "removed" to removed)
    }

    OnActivityEntersBackground { synchronized(this@AnywhereModule) { leftAt = SystemClock.elapsedRealtime() } }

    OnActivityEntersForeground {
      synchronized(this@AnywhereModule) {
        if (leftAt?.let { SystemClock.elapsedRealtime() - it > SUSPENDED } == true) link?.hangUp()
        leftAt = null
      }
    }

    OnDestroy { stop() }
  }

  private fun stop() = synchronized(this) {
    link?.close()
    link = null
  }

  /** iroh asks Android for the network's name servers. */
  private fun prepare() = IrohAndroid.installAndroidContext(appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost())

  private companion object {
    val PORTS = (47_377..47_386).toList()
    /** Away for longer than this, the phone may have slept, and the connection can't be counted on. */
    const val SUSPENDED = 10_000L
  }
}
