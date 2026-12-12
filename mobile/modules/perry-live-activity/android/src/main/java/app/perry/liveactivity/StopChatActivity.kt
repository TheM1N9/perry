package app.perry.liveactivity

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Stop on a chat's notification. It has no screen: with the app running the press goes to its JavaScript at once (the chat's own
 * Stop); with the app ended it is kept, and the app is opened on the chat (as the iPhone's press starts the app) to carry it out.
 */
class StopChatActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val chatId = intent.getStringExtra(PerryNotify.EXTRA_CHAT)
    val live = ActionBridge.chat
    if (chatId != null) {
      if (live != null) live(chatId)
      else {
        ChatNotifier.keepStop(this, chatId)
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("perry:///chat/$chatId")).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }
    finish()
  }
}
