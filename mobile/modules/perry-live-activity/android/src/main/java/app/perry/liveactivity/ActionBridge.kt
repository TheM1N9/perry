package app.perry.liveactivity

/**
 * Where a button pressed on a notification goes: to the JavaScript of this process, while it listens (the modules set these when
 * the first listener is added and clear them when the last goes, so nothing holds a reload's module alive).
 */
internal object ActionBridge {
  /** "pause", "resume" or "stop" of the recording. */
  @Volatile var recording: ((String) -> Unit)? = null
  /** The chat whose Stop was pressed. */
  @Volatile var chat: ((String) -> Unit)? = null
}
