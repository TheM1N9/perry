package app.perry.intents

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The pairing (addresses, key, server id: src/intents/session.ts) for the quick dialogs, which run without JavaScript. Sealed with a key
 * of the Android Keystore that never leaves it: what sits in the app's preferences cannot be read without it, nor on another phone.
 */
internal object SessionVault {
  private const val ALIAS = "perry.intents.session"
  private const val FILE = "perry_intents"
  private const val NAME = "session"

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
    )
    return generator.generateKey()
  }

  fun save(context: Context, json: String) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
    val sealed = cipher.doFinal(json.toByteArray())
    val value = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(NAME, value).apply()
  }

  /** Null when there is none, or it cannot be opened (a restore on another phone, a key lost): the dialogs then say Perry is not set up. */
  fun load(context: Context): String? = try {
    val value = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(NAME, null)
    value?.split(":")?.takeIf { it.size == 2 }?.let { (iv, sealed) ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP))) }
      String(cipher.doFinal(Base64.decode(sealed, Base64.NO_WRAP)))
    }
  } catch (error: Exception) {
    null
  }

  fun clear(context: Context) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().remove(NAME).apply()
  }
}
