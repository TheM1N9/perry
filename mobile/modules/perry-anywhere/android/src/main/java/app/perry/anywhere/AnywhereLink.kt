/**
 * "Reach Perry from anywhere", the phone's end on Android: ios/AnywhereLink.swift, which says how and why, in Kotlin. A port
 * on this phone's own loopback, where each connection becomes one stream of an iroh connection to the paired Perry, called
 * only when something connects and let go when nothing uses it. No part of Android or Expo is used here.
 */
package app.perry.anywhere

import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointAddr
import computer.iroh.EndpointId
import computer.iroh.EndpointOptions
import computer.iroh.RelayMode
import computer.iroh.SecretKey
import computer.iroh.presetN0
import java.io.IOException
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** `secret`: this phone's iroh key, 32 bytes as hex. `perry`: his public key. `relays`: in place of iroh's public ones. */
data class AnywhereSetup(val secret: String, val perry: String, val relays: List<String>?) {
  companion object {
    fun newKey(): Pair<String, String> = SecretKey.generate().let { key -> key.toBytes().joinToString("") { "%02x".format(it) } to key.public().toString() }
  }
}

@OptIn(ExperimentalCoroutinesApi::class)
class AnywhereLink(val setup: AnywhereSetup, ports: List<Int>) {
  private class Line(val endpoint: Endpoint, val connection: Connection) {
    var streams = 0
    var usedAt = now()
    /** When something was first sent that Perry's end hasn't been heard since. */
    var askedAt: Long? = null
  }

  // Everything below runs one at a time, but for reading and writing the app's sockets.
  private val one = Dispatchers.Default.limitedParallelism(1)
  private val scope = CoroutineScope(SupervisorJob() + one)
  private val io = Dispatchers.IO.limitedParallelism(128)
  private val listener = listen(ports)
  val port: Int get() = listener.localPort
  private var line: Line? = null
  private var dialling: Deferred<Unit>? = null
  private var ended = false
  private var removed = false

  init {
    scope.launch(io) {
      while (true) {
        val socket = try { listener.accept() } catch (_: IOException) {
          if (listener.isClosed) break
          delay(100) // Too many files open, say: it passes.
          continue
        }
        scope.launch { carry(socket) }
      }
    }
  }

  val open: Boolean get() = !listener.isClosed

  /** "direct", "relayed", or null while not connected; and whether Perry said that this phone was removed. */
  suspend fun status(): Pair<String?, Boolean> = withContext(one) {
    val used = line?.connection?.takeIf { it.closeReason() == null }?.paths()?.firstOrNull { it.isSelected }
    used?.let { if (it.isRelay) "relayed" else "direct" } to removed
  }

  fun hangUp() { scope.launch { line?.let(::letGo) } }

  fun close() {
    listener.close()
    scope.launch { ended = true; line?.let(::letGo) }
  }

  private suspend fun live(): Line {
    while (!ended) {
      line?.let { if (it.connection.closeReason() == null) return it else letGo(it) }
      val call = dialling ?: scope.async { try { dial() } finally { dialling = null } }.also { dialling = it }
      call.await()
    }
    throw CancellationException("closed")
  }

  private suspend fun dial() {
    val secret = setup.secret.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    val endpoint = Endpoint.bind(EndpointOptions(preset = presetN0(), secretKey = secret, relayMode = setup.relays?.let { RelayMode.customFromUrls(it) }))
    // Closing the endpoint is what ends a dial under way.
    val limit = scope.launch { delay(DIAL_LIMIT); quietly { endpoint.shutdown() } }
    try {
      val made = Line(endpoint, endpoint.connect(EndpointAddr(EndpointId.fromString(setup.perry), null, emptyList()), ALPN))
      if (ended) throw CancellationException("closed")
      line = made
      scope.launch { watch(made) }
    } catch (error: Exception) {
      scope.launch { quietly { endpoint.shutdown() } }
      throw error
    } finally {
      limit.cancel()
    }
  }

  private fun letGo(old: Line) {
    if (line === old) line = null
    // Said by Perry himself, whose key the connection was made to.
    if (old.connection.closeReason()?.contains("removed") == true) removed = true
    try { old.connection.close(0L, ByteArray(0)) } catch (_: Exception) { }
    scope.launch { quietly { old.endpoint.shutdown() } }
  }

  /** Until the line is closed, dead (nothing at all comes back, not even an acknowledgement) or unused. */
  private suspend fun watch(line: Line) {
    var received = -1L
    var heardAt = now()
    var lookedAt = heardAt
    while (line.connection.closeReason() == null) {
      delay(500)
      val now = now()
      val count = line.connection.stats().udpRxDatagrams
      // The app itself was stopped for a while: what came meanwhile is read only now.
      val stopped = now - lookedAt > 2_000
      if (count != received || stopped) {
        received = count
        heardAt = now
        // What was sent since the last look may be newer than what was heard.
        if (stopped || line.askedAt?.let { it < lookedAt } == true) line.askedAt = null
      }
      lookedAt = now
      if (line.streams == 0) {
        if (now - line.usedAt > IDLE) break
        line.askedAt = null
        continue
      }
      if (line.askedAt == null && now - heardAt > QUIET) line.askedAt = now
      val askedAt = line.askedAt ?: continue
      if (now - askedAt > SILENCE && now - heardAt > SILENCE) break
      // One byte nobody reads, for its acknowledgement.
      if (now - heardAt > 1_000) try { line.connection.sendDatagram(byteArrayOf(0)) } catch (_: Exception) { }
    }
    letGo(line)
  }

  /** One connection of the app's, for as long as either end wants it. */
  private suspend fun carry(socket: Socket) {
    val line = try {
      socket.tcpNoDelay = true
      live()
    } catch (_: Exception) {
      return cut(socket)
    }
    // Counted before the stream is opened, so the idle watcher doesn't let go of the line meanwhile.
    line.streams++
    val stream = try {
      line.connection.openBi()
    } catch (_: Exception) {
      line.streams--
      line.usedAt = now()
      return cut(socket)
    }
    val send = stream.send()
    val recv = stream.recv()
    val up = scope.launch {
      var stopped = false
      val buffer = ByteArray(CHUNK)
      while (true) {
        val count = withContext(io) { try { socket.getInputStream().read(buffer) } catch (_: IOException) { -1 } }
        if (count < 0) break
        // Perry may stop an upload and still be answering: the rest of it is dropped, and the answer read to its end.
        if (stopped) continue
        if (line.askedAt == null) line.askedAt = now()
        try { send.writeAll(buffer.copyOf(count)) } catch (_: Exception) { stopped = true }
      }
      // The app is done with it, or left: Perry's end is told, and lets go of what it was doing.
      quietly { send.reset(0uL) }
    }
    try {
      var whole = false
      while (true) {
        val bytes = try { recv.read(CHUNK.toUInt()) } catch (_: Exception) { break }
        if (bytes.isEmpty()) { whole = true; break }
        if (!withContext(io) { try { socket.getOutputStream().write(bytes); true } catch (_: IOException) { false } }) break
      }
      // Half an answer ends as a broken connection, never as a whole one.
      if (!whole) return cut(socket)
      try { socket.shutdownOutput() } catch (_: IOException) { }
      // Closed with some of an upload unread, the answer would be lost with it.
      val limit = scope.launch { delay(DIAL_LIMIT); cut(socket) }
      up.join()
      limit.cancel()
      try { socket.close() } catch (_: IOException) { }
    } finally {
      up.join()
      line.streams--
      line.usedAt = now()
    }
  }

  private companion object {
    /** Both ends say it; the worker's is the same. */
    val ALPN = "perry/phone/1".toByteArray()
    const val CHUNK = 65_536
    const val DIAL_LIMIT = 10_000L
    const val SILENCE = 3_000L
    const val QUIET = 5_000L
    const val IDLE = 30_000L

    fun now() = System.nanoTime() / 1_000_000

    suspend fun quietly(run: suspend () -> Unit) { try { run() } catch (_: Exception) { } }

    /** A reset, not an end. */
    fun cut(socket: Socket) { try { socket.setSoLinger(true, 0); socket.close() } catch (_: IOException) { } }

    /** The first of `ports` nobody else has, on 127.0.0.1. */
    fun listen(ports: List<Int>): ServerSocket {
      for (port in ports) {
        val socket = ServerSocket()
        try {
          socket.reuseAddress = true
          socket.bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), port), 64)
          return socket
        } catch (_: IOException) {
          socket.close()
        }
      }
      throw BindException("no port is free")
    }
  }
}
