/**
 * src/chats/live-activity.ts on Android: a chat's reply as one ongoing notification (ChatNotifier). Same calls as the iPhone's
 * PerryChatActivity, so the controller above it is the same code: `show`, `end`, `current`, `watchPush`, and `onStop`. The system draws
 * the clock; JavaScript says only when the step or the state changes.
 *
 * Push: Android has no token for it yet. `onToken` and `onStartToken` never fire, and `watchPush` does nothing; ChatNotifier says where
 * the FCM message will land.
 */
package app.perry.liveactivity

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ChatActivityModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PerryChatActivity")
    Events("onStop", "onToken", "onStartToken")

    // `onStop` is the iPhone's. On Android a Stop on the notification never reaches JavaScript: it is carried out natively whatever the app is doing (perry-intents StopChatReceiver).

    /**
     * Starts the chat's notification, or changes the one up (one chat at a time: the same id). Times in seconds since 1970. `staleSeconds`:
     * when it should be called out of date. `push` is for the iPhone's token. False when notifications are off.
     */
    AsyncFunction("show") { chatId: String, title: String, state: String, step: String, startedAt: Double, endedAt: Double?, staleSeconds: Double, _push: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      ChatNotifier.update(context, Chat(chatId, title, state, step, (startedAt * 1000).toLong(), endedAt?.let { (it * 1000).toLong() }), staleSeconds)
    }

    /** Ends the chat's notification (any when none is named) after `afterSeconds`; what it last said stays until then. */
    AsyncFunction("end") { chatId: String?, afterSeconds: Double ->
      val context = appContext.reactContext ?: return@AsyncFunction null
      ChatNotifier.end(context, chatId, afterSeconds)
    }

    /** Nothing to watch yet: see ChatNotifier. */
    AsyncFunction("watchPush") { }

    /** The chat of the notification on screen, if any. */
    Function("current") { appContext.reactContext?.let { ChatNotifier.current(it) } }
  }
}
