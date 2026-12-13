package app.perry.intents

import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One virtual display per system grant. Keep no frame history and compress only on demand. */
class ScreenCapture : Service() {
  private var projection: MediaProjection? = null
  private var display: VirtualDisplay? = null
  private var reader: ImageReader? = null
  private val callback = object : MediaProjection.Callback() {
    override fun onStop() { stopSelf() }
    override fun onCapturedContentResize(width: Int, height: Int) {
      if (width > 0 && height > 0) resize(width, height)
    }
  }

  override fun onBind(intent: Intent?) = null

  @Suppress("DEPRECATION")
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      startForeground(PhoneControl.ID, PhoneControl.notice(this, "Perry can see your shared screen"))
      if (current === this) return START_NOT_STICKY
      check(intent != null && PhoneControl.notifications(this) &&
        intent.getStringExtra("generation") != null && PhoneControl.enabled(this) == intent.getStringExtra("generation"))
      val grant = checkNotNull(intent.getParcelableExtra<Intent>("grant"))
      val session = checkNotNull(getSystemService(MediaProjectionManager::class.java).getMediaProjection(-1, grant))
      projection = session
      session.registerCallback(callback, Handler(Looper.getMainLooper()))
      val metrics = resources.displayMetrics
      resize(metrics.widthPixels, metrics.heightPixels)
      display = session.createVirtualDisplay("Perry", reader!!.width, reader!!.height, metrics.densityDpi,
        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, null, null, null)
      current = this
      PhoneControl.statusChanged?.invoke()
    } catch (_: Exception) { stopSelf() }
    return START_NOT_STICKY
  }

  @Synchronized private fun resize(w: Int, h: Int) {
    val scale = minOf(1.0, 1280.0 / maxOf(w, h))
    val width = maxOf(1, (w * scale).toInt())
    val height = maxOf(1, (h * scale).toInt())
    if (projection == null || reader?.let { it.width == width && it.height == height } == true) return
    val old = reader
    reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
    display?.resize(width, height, resources.displayMetrics.densityDpi)
    display?.surface = null
    old?.setOnImageAvailableListener(null, null)
    old?.close()
  }

  @Synchronized private fun bitmap(): Bitmap {
    val frame = checkNotNull(reader?.acquireLatestImage())
    frame.use {
      val plane = it.planes[0]
      val wide = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, it.height, Bitmap.Config.ARGB_8888)
      wide.copyPixelsFromBuffer(plane.buffer)
      val result = Bitmap.createBitmap(wide, 0, 0, it.width, it.height)
      if (wide !== result) wide.recycle()
      return result
    }
  }

  fun jpeg(): String {
    // Leave the display detached between requests. A full idle reader can otherwise return old pixels.
    val ready = CountDownLatch(1)
    val source = synchronized(this) {
      val source = checkNotNull(reader)
      source.acquireLatestImage()?.close()
      source.setOnImageAvailableListener({ ready.countDown() }, Handler(Looper.getMainLooper()))
      display?.surface = source.surface
      source
    }
    val image = try {
      check(ready.await(2, TimeUnit.SECONDS))
      synchronized(this) {
        check(source === reader)
        bitmap()
      }
    } finally {
      synchronized(this) {
        if (source === reader) {
          display?.surface = null
          source.setOnImageAvailableListener(null, null)
        }
      }
    }
    return try {
      val bytes = ByteArrayOutputStream()
      check(image.compress(Bitmap.CompressFormat.JPEG, 72, bytes))
      Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
    } finally { image.recycle() }
  }

  @Synchronized override fun onDestroy() {
    current = null
    display?.release()
    reader?.setOnImageAvailableListener(null, null)
    reader?.close()
    reader = null
    display = null
    projection?.unregisterCallback(callback)
    projection?.stop()
    projection = null
    PhoneControl.statusChanged?.invoke()
    super.onDestroy()
  }

  companion object {
    @Volatile var current: ScreenCapture? = null
      private set
  }
}
