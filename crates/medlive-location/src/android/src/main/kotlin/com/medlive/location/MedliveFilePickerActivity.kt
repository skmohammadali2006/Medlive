package com.medlive.location

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class MedliveFilePickerActivity : Activity() {
  private val handled = AtomicBoolean(false)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState != null) {
      return
    }

    val acceptCsv = intent.getStringExtra(EXTRA_ACCEPT_CSV).orEmpty()
    val mimeTypes = acceptCsv
      .split(",")
      .map { it.trim() }
      .filter { it.contains("/") }
      .toTypedArray()

    val pickIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
      if (mimeTypes.isNotEmpty()) {
        putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
      }
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    try {
      startActivityForResult(pickIntent, REQUEST_CODE_PICK)
    } catch (_: Exception) {
      finishWithPayload(JSONObject(mapOf("error" to "No file manager is available on this device.")).toString())
    }
  }

  @Deprecated("Uses classic startActivityForResult for standalone translucent Activity.")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != REQUEST_CODE_PICK) {
      return
    }
    if (resultCode != RESULT_OK || data?.data == null) {
      finishWithPayload(JSONObject(mapOf("cancelled" to true)).toString())
      return
    }

    val uri: Uri = data.data!!
    val maxBytes = intent.getIntExtra(EXTRA_MAX_BYTES, DEFAULT_MAX_BYTES).coerceAtLeast(1024)

    // ContentResolver reads and Base64 encoding can take several seconds for a
    // 20 MB document. Never perform either operation in onActivityResult's UI thread.
    Thread({
      val payload = try {
        val displayName = resolveDisplayName(uri)
        val mimeType = resolveMimeType(uri, displayName)
        val inputStream = contentResolver.openInputStream(uri)
          ?: throw IllegalStateException("The selected file could not be opened.")

        val buffer = ByteArray(16 * 1024)
        val out = ByteArrayOutputStream()
        var total = 0
        var tooLarge = false
        inputStream.use { stream ->
          while (true) {
            val read = stream.read(buffer)
            if (read <= 0) break
            total += read
            if (total > maxBytes) {
              tooLarge = true
              break
            }
            out.write(buffer, 0, read)
          }
        }

        when {
          tooLarge -> {
            val mb = maxBytes / (1024 * 1024)
            JSONObject(mapOf("error" to "Files must be smaller than $mb MB.")).toString()
          }
          total == 0 -> JSONObject(mapOf("error" to "The selected file is empty.")).toString()
          else -> {
            val encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            JSONObject().apply {
              put("name", displayName)
              put("mimeType", mimeType)
              put("base64", encoded)
            }.toString()
          }
        }
      } catch (_: Exception) {
        JSONObject(mapOf("error" to "The selected file could not be read.")).toString()
      }
      finishWithPayload(payload)
    }, "MedliveFilePickerRead").start()
  }

  override fun onDestroy() {
    if (handled.compareAndSet(false, true)) {
      activeRequest.getAndSet(null)?.complete(JSONObject(mapOf("cancelled" to true)).toString())
    }
    super.onDestroy()
  }

  private fun finishWithPayload(payload: String) {
    runOnUiThread {
      if (handled.compareAndSet(false, true)) {
        activeRequest.getAndSet(null)?.complete(payload)
      }
      if (!isFinishing) finish()
    }
  }

  private fun resolveDisplayName(uri: Uri): String {
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0) {
            val name = cursor.getString(idx)?.trim()
            if (!name.isNullOrEmpty()) return name
          }
        }
      }
    } catch (_: Exception) {
    }
    return uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { "document" } ?: "document"
  }

  private fun resolveMimeType(uri: Uri, fileName: String): String {
    val detected = try { contentResolver.getType(uri) } catch (_: Exception) { null }
    if (!detected.isNullOrBlank()) return detected
    return when (fileName.substringAfterLast('.', "").lowercase()) {
      "pdf" -> "application/pdf"
      "png" -> "image/png"
      "jpg", "jpeg" -> "image/jpeg"
      else -> "application/octet-stream"
    }
  }

  class PendingPick {
    private val latch = CountDownLatch(1)
    private val result = AtomicReference<String?>()

    fun complete(payload: String) {
      result.compareAndSet(null, payload)
      latch.countDown()
    }

    fun await(): String {
      return try {
        if (latch.await(5, TimeUnit.MINUTES)) {
          result.get() ?: JSONObject(mapOf("cancelled" to true)).toString()
        } else {
          JSONObject(mapOf("error" to "File selection timed out.")).toString()
        }
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        JSONObject(mapOf("cancelled" to true)).toString()
      }
    }
  }

  companion object {
    const val REQUEST_CODE_PICK = 9102
    const val EXTRA_ACCEPT_CSV = "accept_csv"
    const val EXTRA_MAX_BYTES = "max_bytes"
    const val DEFAULT_MAX_BYTES = 20 * 1024 * 1024
    private val activeRequest = AtomicReference<PendingPick?>()

    fun launchAndAwait(host: Activity, acceptCsv: String, maxBytes: Int): String {
      if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
        return JSONObject(mapOf("error" to "File picker must run off the main thread.")).toString()
      }
      val pending = PendingPick()
      activeRequest.getAndSet(pending)?.complete(JSONObject(mapOf("cancelled" to true)).toString())
      host.runOnUiThread {
        try {
          val intent = Intent(host, MedliveFilePickerActivity::class.java).apply {
            putExtra(EXTRA_ACCEPT_CSV, acceptCsv)
            putExtra(EXTRA_MAX_BYTES, maxBytes)
          }
          host.startActivity(intent)
        } catch (_: Exception) {
          activeRequest.getAndSet(null)?.complete(
            JSONObject(mapOf("error" to "Could not open file selector.")).toString()
          )
        }
      }
      return pending.await()
    }
  }
}
