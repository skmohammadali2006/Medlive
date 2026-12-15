// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

package com.medlive.location

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.Calendar
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.Timer
import kotlin.concurrent.schedule

class GeolocationPlugin(private val activity: Activity) {
  private val geolocation = Geolocation(activity)

  fun checkPermissions(): Map<String, String> {
    val response = mutableMapOf<String, String>()
    val coarseStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION)
    val fineStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)

    response["location"] = permissionToStatus(Manifest.permission.ACCESS_FINE_LOCATION, fineStatus)
    response["coarseLocation"] = permissionToStatus(Manifest.permission.ACCESS_COARSE_LOCATION, coarseStatus)

    return response
  }

  fun requestPermissions(callback: (Map<String, String>) -> Unit) {
    val permissionsToRequest = mutableListOf<String>()

    try {
      val fineStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)
      val coarseStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION)
      if (permissionToStatus(Manifest.permission.ACCESS_FINE_LOCATION, fineStatus) != "denied" &&
        fineStatus != PackageManager.PERMISSION_GRANTED) {
        permissionsToRequest.add(Manifest.permission.ACCESS_FINE_LOCATION)
      }
      if (permissionToStatus(Manifest.permission.ACCESS_COARSE_LOCATION, coarseStatus) != "denied" &&
        coarseStatus != PackageManager.PERMISSION_GRANTED) {
        permissionsToRequest.add(Manifest.permission.ACCESS_COARSE_LOCATION)
      }

      if (permissionsToRequest.isEmpty()) {
        callback(checkPermissions())
        return
      }

      // Android permission dialogs must be launched on the main thread. Do not
      // block the caller while the user is deciding; the next location tap reads
      // the actual permission state again.
      activity.runOnUiThread {
        try {
          val permissionPrefs = activity.getSharedPreferences("medlive_permission_state_v1", Activity.MODE_PRIVATE)
          val editor = permissionPrefs.edit()
          permissionsToRequest.forEach { editor.putBoolean("requested:$it", true) }
          editor.apply()
          ActivityCompat.requestPermissions(activity, permissionsToRequest.toTypedArray(), 1001)
        } catch (_: SecurityException) {
          callback(checkPermissions())
        } catch (_: RuntimeException) {
          callback(checkPermissions())
        }
      }
    } catch (_: SecurityException) {
      callback(mapOf("location" to "denied", "coarseLocation" to "denied"))
    } catch (_: RuntimeException) {
      callback(mapOf("location" to "denied", "coarseLocation" to "denied"))
    }
  }

  fun getCurrentPosition(
    enableHighAccuracy: Boolean,
    timeout: Long,
    maximumAge: Long,
    successCallback: (Location) -> Unit,
    errorCallback: (String) -> Unit,
  ) {
    // Never run this blocking bridge on Android's UI thread. The Rust caller
    // executes it on a dedicated worker and waits on a bounded latch.
    if (Looper.myLooper() == Looper.getMainLooper()) {
      errorCallback("Location request must run off the main thread.")
      return
    }

    val finished = AtomicBoolean(false)
    fun finishWithError(message: String) {
      if (finished.compareAndSet(false, true)) {
        activity.runOnUiThread { errorCallback(message) }
      }
    }
    fun finishWithLocation(location: Location) {
      if (finished.compareAndSet(false, true)) {
        activity.runOnUiThread { successCallback(location) }
      }
    }

    try {
      if (activity.isFinishing || (android.os.Build.VERSION.SDK_INT >= 17 && activity.isDestroyed)) {
        finishWithError("The app screen is no longer available. Reopen Medlive and try again.")
        return
      }

      val lastLocation = geolocation.getLastLocation(maximumAge)
      if (lastLocation != null) {
        finishWithLocation(lastLocation)
        return
      }

      val boundedTimeout = timeout.coerceIn(1_000L, 60_000L)
      val timer = Timer("MedliveLocationTimeout", true)
      timer.schedule(boundedTimeout) {
        finishWithError("Location timed out. Check GPS and try again.")
      }

      try {
        geolocation.sendLocation(
          enableHighAccuracy,
          { location ->
            timer.cancel()
            finishWithLocation(location)
          },
          { error ->
            timer.cancel()
            finishWithError(error)
          },
        )
      } catch (error: SecurityException) {
        timer.cancel()
        finishWithError("Location permission was revoked. Grant access and try again.")
      } catch (error: RuntimeException) {
        timer.cancel()
        finishWithError(error.localizedMessage ?: "Location is temporarily unavailable.")
      }
    } catch (error: SecurityException) {
      finishWithError("Location permission was revoked. Grant access and try again.")
    } catch (error: RuntimeException) {
      finishWithError(error.localizedMessage ?: "Location is temporarily unavailable.")
    } catch (error: Exception) {
      finishWithError("The device could not read your location. Try again.")
    }
  }

  private fun permissionToStatus(permission: String, value: Int): String {
    if (value == PackageManager.PERMISSION_GRANTED) return "granted"
    val prefs = activity.getSharedPreferences("medlive_permission_state_v1", Activity.MODE_PRIVATE)
    val wasRequested = prefs.getBoolean("requested:$permission", false)
    if (!wasRequested) return "prompt"
    return if (ActivityCompat.shouldShowRequestPermissionRationale(activity, permission)) {
      "prompt"
    } else {
      "denied"
    }
  }

  // ---- Platform bridge helpers expected by Rust JNI layer ----

  // Called by Rust after constructing the plugin. No-op placeholder to match signature.
  fun load(webView: WebView?) { /* no-op */ }

  // Serialize current permission status as JSON string
  fun checkPermissionsJson(): String {
    val status = checkPermissions()
    val json = JSONObject()
    json.put("location", status["location"]) // granted|denied|prompt
    json.put("coarseLocation", status["coarseLocation"]) // granted|denied|prompt
    return json.toString()
  }

  // Request permissions without blocking the WebView UI thread.
  // The native dialog completes asynchronously. The Rust UI asks the user to tap
  // the location action again after the OS permission result has been applied.
  fun requestPermissionsJson(permissionsJson: String?): String {
    // Return the pre-dialog state. Android presents the permission prompt
    // asynchronously, and the next user action reads the actual result.
    val beforeRequest = checkPermissions()
    requestPermissions { _ ->
      // Permission state is read again by checkPermissionsJson on the next user action.
    }
    return JSONObject().apply {
      put("location", beforeRequest["location"] ?: "prompt")
      put("coarseLocation", beforeRequest["coarseLocation"] ?: "prompt")
    }.toString()
  }

  // Convert a Location to the Position JSON expected by Rust side
  private fun locationToPositionJson(location: Location): String {
    val coords = JSONObject()
    coords.put("latitude", location.latitude)
    coords.put("longitude", location.longitude)
    coords.put("accuracy", location.accuracy.toDouble())
    if (location.hasAltitude()) coords.put("altitude", location.altitude)
    if (android.os.Build.VERSION.SDK_INT >= 26) {
      val vAcc = try { location.verticalAccuracyMeters } catch (_: Exception) { null }
      if (vAcc != null) coords.put("altitudeAccuracy", vAcc.toDouble())
    }
    if (location.hasSpeed()) coords.put("speed", location.speed.toDouble())
    if (location.hasBearing()) coords.put("heading", location.bearing.toDouble())

    val obj = JSONObject()
    obj.put("timestamp", System.currentTimeMillis())
    obj.put("coords", coords)
    return obj.toString()
  }

  // Synchronous wrapper returning JSON for getCurrentPosition
  // Accepts a JSON string with options: {"enableHighAccuracy": bool, "timeout": number, "maximumAge": number}

  // Session credentials never touch plaintext preferences or files. AES-GCM
  // encrypts them with a non-exportable key held by Android Keystore.
  private fun sessionEncryptionKey(): javax.crypto.SecretKey {
    val alias = "com.medlive.auth.session.v1"
    val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    val existing = keyStore.getEntry(alias, null) as? java.security.KeyStore.SecretKeyEntry
    if (existing != null) return existing.secretKey

    val generator = javax.crypto.KeyGenerator.getInstance(
      android.security.keystore.KeyProperties.KEY_ALGORITHM_AES,
      "AndroidKeyStore"
    )
    val specification = android.security.keystore.KeyGenParameterSpec.Builder(
      alias,
      android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or
        android.security.keystore.KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(specification)
    return generator.generateKey()
  }

  private fun sessionPreferences() =
    activity.getSharedPreferences("medlive_secure_session_v1", Activity.MODE_PRIVATE)

  fun readStoredSessionJson(): String {
    return try {
      val preferences = sessionPreferences()
      val ivText = preferences.getString("iv", null) ?: return ""
      val cipherText = preferences.getString("ciphertext", null) ?: return ""
      val iv = android.util.Base64.decode(ivText, android.util.Base64.NO_WRAP)
      val encrypted = android.util.Base64.decode(cipherText, android.util.Base64.NO_WRAP)
      val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        javax.crypto.Cipher.DECRYPT_MODE,
        sessionEncryptionKey(),
        javax.crypto.spec.GCMParameterSpec(128, iv)
      )
      String(cipher.doFinal(encrypted), Charsets.UTF_8)
    } catch (_: Exception) {
      sessionPreferences().edit().clear().commit()
      ""
    }
  }

  // Use Int rather than Boolean across the generated JNI bridge. This avoids
  // JNI boolean/int ABI mismatches in Manganis on Android.
  fun saveStoredSessionJson(sessionJson: String?): Int {
    if (sessionJson.isNullOrBlank() || sessionJson.length > 65536) return 0
    return try {
      val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, sessionEncryptionKey())
      val encrypted = cipher.doFinal(sessionJson.toByteArray(Charsets.UTF_8))
      val saved = sessionPreferences().edit()
        .putString("iv", android.util.Base64.encodeToString(cipher.iv, android.util.Base64.NO_WRAP))
        .putString("ciphertext", android.util.Base64.encodeToString(encrypted, android.util.Base64.NO_WRAP))
        .commit()
      if (saved) 1 else 0
    } catch (_: Exception) {
      0
    }
  }

  fun clearStoredSession(): Int {
    return try {
      if (sessionPreferences().edit().clear().commit()) 1 else 0
    } catch (_: Exception) {
      0
    }
  }

  fun getCurrentPositionJson(optionsJson: String?): String {
    val options = try {
      if (optionsJson.isNullOrEmpty()) JSONObject() else JSONObject(optionsJson)
    } catch (_: Exception) {
      JSONObject()
    }
    val enableHighAccuracy = options.optBoolean("enableHighAccuracy", false)
    val timeout = options.optLong("timeout", 10000L).coerceIn(1000L, 60000L)
    val maximumAge = options.optLong("maximumAge", 0L).coerceAtLeast(0L)

    // This native bridge is synchronous. Waiting on Android's UI thread would
    // prevent fused-location callbacks from running and could freeze the app.
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return JSONObject(mapOf("error" to "Location request must run off the main thread.")).toString()
    }

    var output: String? = null
    val completed = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    val finish: (String) -> Unit = { value ->
      if (completed.compareAndSet(false, true)) {
        output = value
        latch.countDown()
      }
    }

    try {
      getCurrentPosition(
        enableHighAccuracy,
        timeout,
        maximumAge,
        { location -> finish(locationToPositionJson(location)) },
        { error -> finish(JSONObject(mapOf("error" to error)).toString()) },
      )
    } catch (_: SecurityException) {
      finish(JSONObject(mapOf("error" to "Location permission was revoked.")).toString())
    } catch (error: RuntimeException) {
      finish(JSONObject(mapOf("error" to (error.message ?: "Location is unavailable."))).toString())
    }

    try {
      // The timeout + buffer is bounded above, so this bridge cannot wait forever.
      latch.await(timeout + 2500L, TimeUnit.MILLISECONDS)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      finish(JSONObject(mapOf("error" to "Location request was interrupted.")).toString())
    }

    return output ?: JSONObject(mapOf("error" to "Timeout waiting for location.")).toString()
  }

  private fun resolveLocalityLabel(latitude: Double, longitude: Double): String {
    val fallback = String.format(java.util.Locale.US, "%.4f, %.4f", latitude, longitude)
    return try {
      if (!android.location.Geocoder.isPresent()) return fallback
      val geocoder = android.location.Geocoder(activity, java.util.Locale.getDefault())
      var address: android.location.Address? = null
      if (android.os.Build.VERSION.SDK_INT >= 33) {
        val latch = CountDownLatch(1)
        try {
          geocoder.getFromLocation(latitude, longitude, 1) { list ->
            address = list.firstOrNull()
            latch.countDown()
          }
          latch.await(2500L, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
        }
      } else {
        @Suppress("DEPRECATION")
        address = try { geocoder.getFromLocation(latitude, longitude, 1)?.firstOrNull() } catch (_: Exception) { null }
      }
      val resolved = address ?: return fallback
      val parts = listOfNotNull(
        resolved.subLocality?.trim()?.takeIf { it.isNotEmpty() },
        resolved.locality?.trim()?.takeIf { it.isNotEmpty() },
        resolved.subAdminArea?.trim()?.takeIf { it.isNotEmpty() },
        resolved.adminArea?.trim()?.takeIf { it.isNotEmpty() },
      ).distinct()
      when {
        parts.size >= 2 -> "${parts[0]}, ${parts[1]}"
        parts.size == 1 -> parts[0]
        else -> fallback
      }
    } catch (_: Exception) {
      fallback
    }
  }

  fun detectCurrentLocalityJson(optionsJson: String?): String {
    val rawPos = getCurrentPositionJson(optionsJson)
    return try {
      val parsed = JSONObject(rawPos)
      if (parsed.has("error")) {
        rawPos
      } else {
        val coords = parsed.getJSONObject("coords")
        val lat = coords.getDouble("latitude")
        val lng = coords.getDouble("longitude")
        val label = resolveLocalityLabel(lat, lng)
        JSONObject().apply {
          put("latitude", lat)
          put("longitude", lng)
          put("label", label)
        }.toString()
      }
    } catch (_: Exception) {
      JSONObject(mapOf("error" to "Could not resolve location label.")).toString()
    }
  }

  private fun launchOnUiThreadAndWait(action: () -> Boolean): Boolean {
    if (Looper.myLooper() == Looper.getMainLooper()) return try { action() } catch (_: Exception) { false }
    val launched = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    return try {
      activity.runOnUiThread {
        try {
          launched.set(action())
        } catch (_: Exception) {
          launched.set(false)
        } finally {
          latch.countDown()
        }
      }
      latch.await(5L, TimeUnit.SECONDS) && launched.get()
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      false
    } catch (_: Exception) {
      false
    }
  }

  fun openDialer(phoneNumber: String?): Int {
    val digits = phoneNumber?.trim().orEmpty().filter { it.isDigit() || it == '+' }
    if (digits.isEmpty()) return 0
    val launched = launchOnUiThreadAndWait {
      if (activity.isFinishing || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed)) {
        false
      } else {
        val intent = android.content.Intent(
          android.content.Intent.ACTION_DIAL,
          android.net.Uri.parse("tel:$digits")
        ).apply {
          addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
          activity.startActivity(intent)
          true
        } catch (_: Exception) {
          false
        }
      }
    }
    return if (launched) 1 else 0
  }

  fun openEmail(emailAddress: String?): Int {
    val address = emailAddress?.trim().orEmpty()
    if (address.isEmpty() || !address.contains("@")) return 0
    val launched = launchOnUiThreadAndWait {
      if (activity.isFinishing || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed)) {
        false
      } else {
        val mailtoUri = android.net.Uri.parse("mailto:$address")
        val sendTo = android.content.Intent(android.content.Intent.ACTION_SENDTO, mailtoUri).apply {
          putExtra(android.content.Intent.EXTRA_EMAIL, arrayOf(address))
          addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
          activity.startActivity(sendTo)
          true
        } catch (_: Exception) {
          val viewIntent = android.content.Intent(android.content.Intent.ACTION_VIEW, mailtoUri).apply {
            addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          try {
            activity.startActivity(viewIntent)
            true
          } catch (_: Exception) {
            false
          }
        }
      }
    }
    return if (launched) 1 else 0
  }

  fun clearDocumentCache(): Int {
    return try {
      val directory = java.io.File(activity.cacheDir, "medlive-documents")
      if (!directory.exists()) return 1
      val files = directory.listFiles() ?: return if (!directory.exists()) 1 else 0
      var removed = true
      files.forEach { file ->
        if (file.isFile && !file.delete()) removed = false
      }
      if (directory.listFiles()?.any { it.isFile } == true) 0 else if (removed) 1 else 0
    } catch (_: Exception) {
      0
    }
  }

  fun openDocument(documentUrl: String?): Int {
    val url = documentUrl?.trim().orEmpty()
    if (url.isEmpty() || url.length > 30 * 1024 * 1024) return 0

    // Decrypted medical files arrive as data URIs. Android intents cannot open
    // data: URLs, so persist only the already-authenticated plaintext into the
    // app cache and share it through a non-exported FileProvider.
    var mimeType = "application/octet-stream"
    var cachedDocumentFile: java.io.File? = null
    val uri: android.net.Uri = try {
      val parsed = android.net.Uri.parse(url)
      when (parsed.scheme?.lowercase()) {
        "https" -> {
          if (parsed.host.isNullOrBlank()) return 0
          mimeType = when (parsed.path?.lowercase()?.substringAfterLast('.', "")) {
            "pdf" -> "application/pdf"
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            else -> "application/octet-stream"
          }
          parsed
        }
        "data" -> {
          val comma = url.indexOf(',')
          if (comma <= 5) return 0
          val metadata = url.substring(5, comma)
          if (!metadata.endsWith(";base64", ignoreCase = true)) return 0
          mimeType = metadata.substringBefore(';').lowercase()
          if (mimeType !in setOf("application/pdf", "image/jpeg", "image/png")) return 0
          val encoded = url.substring(comma + 1)
          if (encoded.length > 28 * 1024 * 1024) return 0
          val bytes = try {
            android.util.Base64.decode(encoded, android.util.Base64.DEFAULT)
          } catch (_: IllegalArgumentException) {
            return 0
          }
          if (bytes.isEmpty() || bytes.size > 20 * 1024 * 1024) return 0
          val signatureValid = when (mimeType) {
            "application/pdf" -> bytes.size >= 5 &&
              bytes[0] == '%'.code.toByte() && bytes[1] == 'P'.code.toByte() &&
              bytes[2] == 'D'.code.toByte() && bytes[3] == 'F'.code.toByte() &&
              bytes[4] == '-'.code.toByte()
            "image/jpeg" -> bytes.size >= 3 &&
              bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte()
            "image/png" -> bytes.size >= 8 &&
              bytes.sliceArray(0..7).contentEquals(byteArrayOf(
                0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
              ))
            else -> false
          }
          if (!signatureValid) return 0

          val extension = when (mimeType) {
            "application/pdf" -> "pdf"
            "image/jpeg" -> "jpg"
            else -> "png"
          }
          val directory = java.io.File(activity.cacheDir, "medlive-documents")
          if (!directory.exists() && !directory.mkdirs()) return 0
          // Keep the cache bounded. Only stale files are removed; the just-created
          // document remains available to the external viewer after this method returns.
          val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
          directory.listFiles()?.forEach { file ->
            if (file.isFile && file.lastModified() < cutoff) file.delete()
          }
          val file = java.io.File(directory, "${java.util.UUID.randomUUID()}.$extension")
          file.writeBytes(bytes)
          cachedDocumentFile = file
          androidx.core.content.FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.medlive.fileprovider",
            file,
          )
        }
        else -> return 0
      }
    } catch (_: Exception) {
      cachedDocumentFile?.delete()
      return 0
    }

    fun launchDocumentIntent(): Boolean {
      if (activity.isFinishing || (Build.VERSION.SDK_INT >= 17 && activity.isDestroyed)) {
        return false
      }
      val viewIntent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mimeType)
        addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        clipData = android.content.ClipData.newUri(activity.contentResolver, "Medlive document", uri)
      }
      return try {
        activity.startActivity(viewIntent)
        true
      } catch (_: Exception) {
        false
      }
    }

    if (Looper.myLooper() == Looper.getMainLooper()) {
      val launched = launchDocumentIntent()
      if (!launched) cachedDocumentFile?.delete()
      return if (launched) 1 else 0
    }

    val launched = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    return try {
      activity.runOnUiThread {
        try {
          val success = launchDocumentIntent()
          launched.set(success)
          if (!success) cachedDocumentFile?.delete()
        } catch (_: Exception) {
          launched.set(false)
        } finally {
          latch.countDown()
        }
      }
      val completed = latch.await(5L, TimeUnit.SECONDS) && launched.get()
      if (!completed) cachedDocumentFile?.delete()
      if (completed) 1 else 0
    } catch (_: InterruptedException) {
      cachedDocumentFile?.delete()
      Thread.currentThread().interrupt()
      0
    } catch (_: Exception) {
      cachedDocumentFile?.delete()
      0
    }
  }

  fun moveTaskToBack(): Int {
    return try {
      activity.runOnUiThread {
        try {
          activity.moveTaskToBack(true)
        } catch (_: Exception) {
        }
      }
      1
    } catch (_: Exception) {
      0
    }
  }

  fun pickFileJson(optionsJson: String?): String {
    val options = try {
      if (optionsJson.isNullOrBlank()) JSONObject() else JSONObject(optionsJson)
    } catch (_: Exception) {
      JSONObject()
    }
    val acceptCsv = options.optString("acceptCsv", "application/pdf,image/jpeg,image/png")
    val maxBytes = options.optInt("maxBytes", MedliveFilePickerActivity.DEFAULT_MAX_BYTES)
    return MedliveFilePickerActivity.launchAndAwait(activity, acceptCsv, maxBytes)
  }

  private fun stepPrefs() = stepPrefsForContext(activity.applicationContext)

  private fun todayDateKey(): String = todayDateKeyStatic()

  private fun todayMidnightMs(): Long = todayMidnightMsStatic()

  private fun applyHardwareTotalLocked(hardwareTotal: Long): Long =
    applyHardwareTotalStatic(activity.applicationContext, hardwareTotal)

  private fun recordLiveStepDetectorTick(hasStepCounter: Boolean) {
    recordLiveStepDetectorTickStatic(activity.applicationContext, hasStepCounter)
  }

  private fun ensureContinuousStepListener(sensorManager: SensorManager): SensorEventListener? {
    if (!isActivityPermissionGranted()) return null
    synchronized(stepLock) {
      if (sharedStepListener != null) return sharedStepListener
      val counter = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
      val detector = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
      if (counter == null && detector == null) return null
      val hasCounter = counter != null

      if (stepHandlerThread == null) {
        stepHandlerThread = HandlerThread("MedliveStepSensorThread").apply { start() }
      }
      val handler = Handler(stepHandlerThread!!.looper)
      val appCtx = activity.applicationContext

      val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
          val sType = event?.sensor?.type ?: return
          if (sType == Sensor.TYPE_STEP_COUNTER) {
            val raw = event.values?.firstOrNull() ?: return
            val hw = raw.toLong().coerceAtLeast(0L)
            applyHardwareTotalStatic(appCtx, hw)
            pendingReadLatch?.countDown()
          } else if (sType == Sensor.TYPE_STEP_DETECTOR) {
            recordLiveStepDetectorTickStatic(appCtx, hasCounter)
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }

      try {
        if (counter != null) {
          sensorManager.registerListener(listener, counter, SensorManager.SENSOR_DELAY_UI, 0, handler)
        }
        if (detector != null) {
          sensorManager.registerListener(listener, detector, SensorManager.SENSOR_DELAY_UI, 0, handler)
        }
        sharedStepListener = listener
      } catch (_: SecurityException) {
        return null
      } catch (_: RuntimeException) {
        return null
      }
      return listener
    }
  }

  private fun currentEffectiveTodaySteps(appCtx: Context, baseSaved: Long): Long {
    val today = todayDateKeyStatic()
    val saved = stepPrefsForContext(appCtx).getLong("today_steps_$today", baseSaved)
    val detectorBonus = pendingDetectorSteps.get().coerceIn(0L, 50L)
    return saved + detectorBonus
  }

  private fun isActivityPermissionGranted(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
    return ContextCompat.checkSelfPermission(
      activity,
      Manifest.permission.ACTIVITY_RECOGNITION
    ) == PackageManager.PERMISSION_GRANTED
  }

  private fun activityPermissionStateString(): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "granted"
    val status = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACTIVITY_RECOGNITION)
    return permissionToStatus(Manifest.permission.ACTIVITY_RECOGNITION, status)
  }

  fun checkActivityPermissionJson(): String {
    val appCtx = activity.applicationContext
    val sensorManager = appCtx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    val stepSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
      ?: sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
    if (sensorManager != null && isActivityPermissionGranted()) {
      ensureContinuousStepListener(sensorManager)
    }
    val savedToday = currentEffectiveTodaySteps(appCtx, 0L)
    val json = JSONObject()
    json.put("available", stepSensor != null)
    json.put("permission", activityPermissionStateString())
    json.put("todaySteps", savedToday)
    json.put("hardwareTotal", latestHardwareTotal.get().coerceAtLeast(0L))
    return json.toString()
  }

  fun requestActivityPermissionJson(): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !isActivityPermissionGranted()) {
      try {
        activity.runOnUiThread {
          try {
            ActivityCompat.requestPermissions(
              activity,
              arrayOf(Manifest.permission.ACTIVITY_RECOGNITION),
              1002
            )
          } catch (_: Exception) {
          }
        }
      } catch (_: Exception) {
      }
    }
    return checkActivityPermissionJson()
  }

  fun readDeviceTodayStepsJson(): String {
    val appCtx = activity.applicationContext
    val prefs = stepPrefs()
    val today = todayDateKey()
    var savedToday = prefs.getLong("today_steps_$today", 0L)
    val sensorManager = appCtx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    val counterSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
    val detectorSensor = sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR)
    val hasSensor = counterSensor != null || detectorSensor != null
    val permState = activityPermissionStateString()
    if (sensorManager == null || !hasSensor || permState != "granted") {
      val fallback = JSONObject()
      fallback.put("available", hasSensor)
      fallback.put("permission", permState)
      fallback.put("todaySteps", savedToday)
      fallback.put("hardwareTotal", latestHardwareTotal.get().coerceAtLeast(0L))
      return fallback.toString()
    }

    val listener = ensureContinuousStepListener(sensorManager)
    val nowMs = System.currentTimeMillis()
    val ageMs = nowMs - lastHardwareEventAtMs.get()
    if (counterSensor != null && (latestHardwareTotal.get() < 0L || ageMs > 1200L)) {
      // TYPE_STEP_COUNTER only pushes its latched total immediately on new listener registration.
      probeHardwareStepCounterStatic(appCtx, maxWaitMs = if (latestHardwareTotal.get() < 0L) 1600L else 800L)
    } else if (listener != null) {
      val latch = CountDownLatch(1)
      pendingReadLatch = latch
      try {
        sensorManager.flush(listener)
        latch.await(350L, TimeUnit.MILLISECONDS)
      } catch (_: Exception) {
      } finally {
        if (pendingReadLatch === latch) {
          pendingReadLatch = null
        }
      }
    }

    savedToday = currentEffectiveTodaySteps(appCtx, savedToday)
    val hwTotal = latestHardwareTotal.get().coerceAtLeast(0L)
    val out = JSONObject()
    out.put("available", true)
    out.put("permission", "granted")
    out.put("todaySteps", savedToday)
    out.put("hardwareTotal", hwTotal)
    return out.toString()
  }

  private fun findWebView(view: android.view.View?): WebView? {
    if (view == null) return null
    if (view is WebView) return view
    if (view is android.view.ViewGroup) {
      for (i in 0 until view.childCount) {
        val found = findWebView(view.getChildAt(i))
        if (found != null) return found
      }
    }
    return null
  }

  private fun dispatchBackToWebView() {
    val webView = findWebView(activity.window?.decorView) ?: return
    webView.post {
      try {
        webView.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('medlive-back'));",
          null
        )
      } catch (_: Exception) {
      }
    }
  }

  fun installBackHandler(): Int {
    return try {
      activeActivityRef = java.lang.ref.WeakReference(activity)
      MedliveFirebaseMessagingService.ensureChannels(activity.applicationContext)
      activity.runOnUiThread {
        try {
          val window = activity.window ?: return@runOnUiThread
          configureAudioWebView(window.decorView, attempt = 0)
          val currentCallback = window.callback
          if (currentCallback != null && !installedBackActivities.contains(activity)) {
            installedBackActivities.add(activity)
            val proxy = java.lang.reflect.Proxy.newProxyInstance(
              android.view.Window.Callback::class.java.classLoader,
              arrayOf(android.view.Window.Callback::class.java)
            ) { _, method, args ->
              if (method.name == "dispatchKeyEvent" && args != null && args.size == 1) {
                val event = args[0] as? android.view.KeyEvent
                if (event != null && event.keyCode == android.view.KeyEvent.KEYCODE_BACK) {
                  if (event.action == android.view.KeyEvent.ACTION_DOWN) {
                    return@newProxyInstance true
                  }
                  if (event.action == android.view.KeyEvent.ACTION_UP && !event.isCanceled) {
                    dispatchBackToWebView()
                    return@newProxyInstance true
                  }
                }
              }
              val spreadArgs = args ?: emptyArray()
              try {
                method.invoke(currentCallback, *spreadArgs)
              } catch (targetError: java.lang.reflect.InvocationTargetException) {
                throw targetError.targetException ?: targetError
              }
            } as android.view.Window.Callback
            window.callback = proxy

            if (android.os.Build.VERSION.SDK_INT >= 33) {
              try {
                activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(
                  android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT
                ) {
                  dispatchBackToWebView()
                }
              } catch (_: Exception) {
              }
            }
          }
        } catch (_: Exception) {
        }
      }
      1
    } catch (_: Exception) {
      0
    }
  }

  fun checkNotificationPermissionJson(): String {
    val appCtx = activity.applicationContext
    MedliveFirebaseMessagingService.ensureChannels(appCtx)
    val notificationsEnabled = androidx.core.app.NotificationManagerCompat.from(appCtx).areNotificationsEnabled()
    val granted = if (android.os.Build.VERSION.SDK_INT >= 33) {
      androidx.core.content.ContextCompat.checkSelfPermission(
        appCtx,
        android.Manifest.permission.POST_NOTIFICATIONS
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED && notificationsEnabled
    } else {
      notificationsEnabled
    }
    val json = JSONObject()
    json.put("granted", granted)
    json.put("status", if (granted) "granted" else "denied")
    return json.toString()
  }

  fun requestNotificationPermissionJson(): String {
    val appCtx = activity.applicationContext
    MedliveFirebaseMessagingService.ensureChannels(appCtx)
    if (android.os.Build.VERSION.SDK_INT >= 33) {
      val already = androidx.core.content.ContextCompat.checkSelfPermission(
        appCtx,
        android.Manifest.permission.POST_NOTIFICATIONS
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED
      if (!already) {
        activity.runOnUiThread {
          try {
            androidx.core.app.ActivityCompat.requestPermissions(
              activity,
              arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
              9411
            )
          } catch (_: Exception) {
          }
        }
      }
    }
    return checkNotificationPermissionJson()
  }

  fun initFcmAndGetTokenJson(firebaseConfigJson: String?): String {
    val appCtx = activity.applicationContext
    activeActivityRef = java.lang.ref.WeakReference(activity)
    MedliveFirebaseMessagingService.ensureChannels(appCtx)
    val result = JSONObject()
    try {
      val cfg = try {
        if (firebaseConfigJson.isNullOrBlank()) JSONObject() else JSONObject(firebaseConfigJson)
      } catch (_: Exception) {
        JSONObject()
      }
      val projectId = cfg.optString("projectId", "").trim()
      val apiKey = cfg.optString("apiKey", "").trim()
      val appId = cfg.optString("applicationId", "").trim()
      val senderId = cfg.optString("messagingSenderId", "").trim()

      if (com.google.firebase.FirebaseApp.getApps(appCtx).isEmpty()) {
        if (projectId.isBlank() || apiKey.isBlank() || appId.isBlank() || senderId.isBlank()) {
          result.put("configured", false)
          result.put("token", "")
          return result.toString()
        }
        val options = com.google.firebase.FirebaseOptions.Builder()
          .setProjectId(projectId)
          .setApiKey(apiKey)
          .setApplicationId(appId)
          .setGcmSenderId(senderId)
          .build()
        com.google.firebase.FirebaseApp.initializeApp(appCtx, options)
      }

      val token = com.google.android.gms.tasks.Tasks.await(
        com.google.firebase.messaging.FirebaseMessaging.getInstance().token,
        12L,
        java.util.concurrent.TimeUnit.SECONDS
      ).orEmpty()

      if (token.isNotBlank()) {
        appCtx.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Activity.MODE_PRIVATE)
          .edit()
          .putString(MedliveNotificationTapActivity.KEY_LATEST_FCM_TOKEN, token)
          .apply()
      }
      result.put("configured", true)
      result.put("token", token)
    } catch (err: Exception) {
      val cached = appCtx.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Activity.MODE_PRIVATE)
        .getString(MedliveNotificationTapActivity.KEY_LATEST_FCM_TOKEN, "")
        .orEmpty()
      result.put("configured", true)
      result.put("token", cached)
      result.put("error", err.message ?: "FCM token retrieval failed")
    }
    return result.toString()
  }

  fun consumePendingPushIntentJson(): String {
    return try {
      val prefs = activity.applicationContext.getSharedPreferences(
        MedliveNotificationTapActivity.PREFS_NAME,
        Activity.MODE_PRIVATE
      )
      val payload = prefs.getString(MedliveNotificationTapActivity.KEY_PENDING_PUSH_JSON, "") ?: ""
      if (payload.isNotBlank()) {
        prefs.edit().remove(MedliveNotificationTapActivity.KEY_PENDING_PUSH_JSON).apply()
      }
      payload
    } catch (_: Exception) {
      ""
    }
  }

  fun getWalkReminderSettingsJson(): String {
    return try {
      MedliveWalkReminderReceiver.readSettingsJson(activity.applicationContext)
    } catch (_: Exception) {
      """{"enabled":true,"hour":18,"minute":30}"""
    }
  }

  fun scheduleWalkReminderJson(configJson: String?): String {
    val appCtx = activity.applicationContext
    return try {
      val cfg = if (configJson.isNullOrBlank()) JSONObject() else JSONObject(configJson)
      val enabled = cfg.optBoolean("enabled", true)
      val hour = cfg.optInt("hour", MedliveWalkReminderReceiver.DEFAULT_HOUR)
      val minute = cfg.optInt("minute", MedliveWalkReminderReceiver.DEFAULT_MINUTE)
      val goal = cfg.optInt("dailyGoal", 6000)
      MedliveWalkReminderReceiver.scheduleDailyReminder(appCtx, enabled, hour, minute, goal)
      MedliveWalkReminderReceiver.readSettingsJson(appCtx)
    } catch (_: Exception) {
      MedliveWalkReminderReceiver.readSettingsJson(appCtx)
    }
  }

  fun showLocalNotificationJson(payloadJson: String?): Int {
    val appCtx = activity.applicationContext
    return try {
      if (payloadJson.isNullOrBlank()) return 0
      val cfg = JSONObject(payloadJson)
      val type = cfg.optString("notificationType", "general")
      val title = cfg.optString("title", "Medlive")
      val body = cfg.optString("body", "")
      val deepLink = cfg.optString("deepLink", "")
      val urgent = cfg.optBoolean("urgent", false)
      MedliveFirebaseMessagingService.postLocalNotification(
        context = appCtx,
        pushType = type,
        title = title,
        body = body,
        deepLink = deepLink,
        urgentOverride = urgent
      )
      1
    } catch (_: Exception) {
      0
    }
  }

  private fun configureAudioWebView(decorView: android.view.View?, attempt: Int) {
    val webView = findWebViewStatic(decorView)
    if (webView == null) {
      if (attempt < 5 && decorView != null) {
        decorView.postDelayed({ configureAudioWebView(decorView, attempt + 1) }, 350L)
      }
      return
    }
    try {
      webView.settings.mediaPlaybackRequiresUserGesture = false
      webView.settings.javaScriptCanOpenWindowsAutomatically = true
    } catch (_: Exception) {
    }
    if (android.os.Build.VERSION.SDK_INT >= 26 && !configuredAudioWebViews.contains(webView)) {
      try {
        val delegate = webView.webChromeClient
        configuredAudioWebViews.add(webView)
        webView.webChromeClient = object : android.webkit.WebChromeClient() {
          override fun onPermissionRequest(request: android.webkit.PermissionRequest?) {
            if (request == null) return
            val audioResource = android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE
            val requestedResources = request.resources?.toSet().orEmpty()
            if (requestedResources != setOf(audioResource)) {
              request.deny()
              return
            }

            val requestOrigin = request.origin
            val pageUri = try {
              android.net.Uri.parse(webView.url ?: "")
            } catch (_: Exception) {
              null
            }
            fun effectivePort(uri: android.net.Uri): Int {
              if (uri.port >= 0) return uri.port
              return when (uri.scheme?.lowercase()) {
                "https" -> 443
                "http" -> 80
                else -> -1
              }
            }
            val sameOrigin = pageUri != null &&
              !pageUri.host.isNullOrBlank() &&
              requestOrigin.scheme.equals(pageUri.scheme, ignoreCase = true) &&
              requestOrigin.host.equals(pageUri.host, ignoreCase = true) &&
              effectivePort(requestOrigin) == effectivePort(pageUri)
            if (!sameOrigin) {
              request.deny()
              return
            }

            val hasMic = androidx.core.content.ContextCompat.checkSelfPermission(
              activity.applicationContext,
              android.Manifest.permission.RECORD_AUDIO
            ) == android.content.pm.PackageManager.PERMISSION_GRANTED
            if (hasMic) {
              try {
                request.grant(arrayOf(audioResource))
              } catch (_: Exception) {
                request.deny()
              }
              return
            }

            // Do not leave a WebView permission request pending while the OS
            // dialog is open. The page can request audio again after approval.
            request.deny()
            activity.runOnUiThread {
              try {
                androidx.core.app.ActivityCompat.requestPermissions(
                  activity,
                  arrayOf(android.Manifest.permission.RECORD_AUDIO),
                  9412
                )
              } catch (_: Exception) {
              }
            }
          }

          override fun onPermissionRequestCanceled(request: android.webkit.PermissionRequest?) {
            delegate?.onPermissionRequestCanceled(request) ?: super.onPermissionRequestCanceled(request)
          }

          override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage?): Boolean {
            return delegate?.onConsoleMessage(consoleMessage) ?: super.onConsoleMessage(consoleMessage)
          }

          override fun onProgressChanged(view: WebView?, newProgress: Int) {
            delegate?.onProgressChanged(view, newProgress) ?: super.onProgressChanged(view, newProgress)
          }

          override fun onReceivedTitle(view: WebView?, title: String?) {
            delegate?.onReceivedTitle(view, title) ?: super.onReceivedTitle(view, title)
          }

          override fun onShowFileChooser(
            webViewParam: WebView?,
            filePathCallback: android.webkit.ValueCallback<Array<android.net.Uri>>?,
            fileChooserParams: FileChooserParams?
          ): Boolean {
            return delegate?.onShowFileChooser(webViewParam, filePathCallback, fileChooserParams)
              ?: super.onShowFileChooser(webViewParam, filePathCallback, fileChooserParams)
          }

          override fun onJsAlert(
            view: WebView?,
            url: String?,
            message: String?,
            result: android.webkit.JsResult?
          ): Boolean {
            return delegate?.onJsAlert(view, url, message, result)
              ?: super.onJsAlert(view, url, message, result)
          }

          override fun onJsConfirm(
            view: WebView?,
            url: String?,
            message: String?,
            result: android.webkit.JsResult?
          ): Boolean {
            return delegate?.onJsConfirm(view, url, message, result)
              ?: super.onJsConfirm(view, url, message, result)
          }

          override fun onJsPrompt(
            view: WebView?,
            url: String?,
            message: String?,
            defaultValue: String?,
            result: android.webkit.JsPromptResult?
          ): Boolean {
            return delegate?.onJsPrompt(view, url, message, defaultValue, result)
              ?: super.onJsPrompt(view, url, message, defaultValue, result)
          }

          override fun onGeolocationPermissionsShowPrompt(
            origin: String?,
            callback: android.webkit.GeolocationPermissions.Callback?
          ) {
            if (delegate != null) {
              delegate.onGeolocationPermissionsShowPrompt(origin, callback)
            } else {
              callback?.invoke(origin, true, false)
            }
          }
        }
      } catch (_: Exception) {
      }
    }
  }

  fun checkMicrophonePermissionJson(): String {
    activity.runOnUiThread {
      configureAudioWebView(activity.window?.decorView, attempt = 0)
    }
    val granted = androidx.core.content.ContextCompat.checkSelfPermission(
      activity.applicationContext,
      android.Manifest.permission.RECORD_AUDIO
    ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    val json = JSONObject()
    json.put("granted", granted)
    json.put("status", if (granted) "granted" else "denied")
    return json.toString()
  }

  fun requestMicrophonePermissionJson(): String {
    val appCtx = activity.applicationContext
    val already = androidx.core.content.ContextCompat.checkSelfPermission(
      appCtx,
      android.Manifest.permission.RECORD_AUDIO
    ) == android.content.pm.PackageManager.PERMISSION_GRANTED
    if (already) {
      activity.runOnUiThread {
        configureAudioWebView(activity.window?.decorView, attempt = 0)
      }
    } else {
      activity.runOnUiThread {
        configureAudioWebView(activity.window?.decorView, attempt = 0)
        try {
          androidx.core.app.ActivityCompat.requestPermissions(
            activity,
            arrayOf(android.Manifest.permission.RECORD_AUDIO),
            9412
          )
        } catch (_: Exception) {
        }
      }
    }
    return checkMicrophonePermissionJson()
  }

  fun startNativeCallRingtoneJson(payloadJson: String?): Int {
    val appCtx = activity.applicationContext
    MedliveFirebaseMessagingService.ensureChannels(appCtx)
    return try {
      val cfg = try {
        if (payloadJson.isNullOrBlank()) JSONObject() else JSONObject(payloadJson)
      } catch (_: Exception) {
        JSONObject()
      }
      val ringKey = cfg.optString("key", "active_ring")
      val pushType = cfg.optString("notificationType", "incoming_call")
      val title = cfg.optString("title", "")
      val body = cfg.optString("body", "")
      val consultationId = cfg.optString("consultationId", "")

      val started = launchOnUiThreadAndWait {
        synchronized(ringtoneLock) {
          if (activeRingKey != ringKey || activeRingtone?.isPlaying != true) {
            stopRingtoneInternal(appCtx)
            val ringUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_RINGTONE)
              ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            if (ringUri != null) {
              val ringtone = android.media.RingtoneManager.getRingtone(appCtx, ringUri)
              if (ringtone != null) {
                ringtone.audioAttributes = android.media.AudioAttributes.Builder()
                  .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                  .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                  .build()
                if (android.os.Build.VERSION.SDK_INT >= 28) {
                  ringtone.isLooping = true
                }
                ringtone.play()
                activeRingtone = ringtone
                activeRingKey = ringKey
              }
            }
            startCallVibration(appCtx)
          }
        }

        if (title.isNotBlank()) {
          MedliveFirebaseMessagingService.postLocalNotification(
            context = appCtx,
            pushType = pushType,
            title = title,
            body = body,
            consultationId = consultationId,
            urgentOverride = true
          )
        }
        true
      }
      if (started) 1 else 0
    } catch (_: Exception) {
      0
    }
  }

  fun stopNativeCallRingtoneJson(): Int {
    val stopped = launchOnUiThreadAndWait {
      synchronized(ringtoneLock) {
        stopRingtoneInternal(activity.applicationContext)
      }
      true
    }
    return if (stopped) 1 else 0
  }

  fun setAudioCommunicationModeJson(configJson: String?): Int {
    return try {
      val cfg = if (configJson.isNullOrBlank()) JSONObject() else JSONObject(configJson)
      val inCall = cfg.optBoolean("inCall", false)
      val speakerOn = cfg.optBoolean("speakerOn", true)
      val appCtx = activity.applicationContext
      val audioManager = appCtx.getSystemService(android.content.Context.AUDIO_SERVICE)
        as? android.media.AudioManager ?: return 0

      if (inCall) {
        activity.runOnUiThread {
          configureAudioWebView(activity.window?.decorView, attempt = 0)
        }
        audioManager.mode = android.media.AudioManager.MODE_IN_COMMUNICATION
        try {
          val maxVoice = audioManager.getStreamMaxVolume(android.media.AudioManager.STREAM_VOICE_CALL)
          if (maxVoice > 0 && audioManager.getStreamVolume(android.media.AudioManager.STREAM_VOICE_CALL) == 0) {
            audioManager.setStreamVolume(
              android.media.AudioManager.STREAM_VOICE_CALL,
              kotlin.math.max(1, (maxVoice * 3) / 4),
              0
            )
          }
        } catch (_: Exception) {
        }
        if (android.os.Build.VERSION.SDK_INT >= 31) {
          try {
            if (speakerOn) {
              val speaker = audioManager.availableCommunicationDevices.firstOrNull {
                it.type == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
              }
              if (speaker != null) {
                audioManager.setCommunicationDevice(speaker)
              }
            } else {
              audioManager.clearCommunicationDevice()
            }
          } catch (_: Exception) {
          }
        }
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn = speakerOn
      } else {
        if (android.os.Build.VERSION.SDK_INT >= 31) {
          try {
            audioManager.clearCommunicationDevice()
          } catch (_: Exception) {
          }
        }
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn = false
        audioManager.mode = android.media.AudioManager.MODE_NORMAL
      }
      1
    } catch (_: Exception) {
      0
    }
  }

  private fun stopRingtoneInternal(appCtx: android.content.Context) {
    try {
      activeRingtone?.stop()
    } catch (_: Exception) {
    }
    activeRingtone = null
    activeRingKey = null
    stopCallVibration(appCtx)
  }

  @Suppress("DEPRECATION")
  private fun startCallVibration(appCtx: android.content.Context) {
    try {
      val pattern = longArrayOf(0L, 600L, 350L, 600L, 700L)
      val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31) {
        val vm = appCtx.getSystemService(android.content.Context.VIBRATOR_MANAGER_SERVICE)
          as? android.os.VibratorManager
        vm?.defaultVibrator
      } else {
        appCtx.getSystemService(android.content.Context.VIBRATOR_SERVICE) as? android.os.Vibrator
      } ?: return
      if (!vibrator.hasVibrator()) return
      if (android.os.Build.VERSION.SDK_INT >= 26) {
        vibrator.vibrate(android.os.VibrationEffect.createWaveform(pattern, 0))
      } else {
        vibrator.vibrate(pattern, 0)
      }
    } catch (_: Exception) {
    }
  }

  @Suppress("DEPRECATION")
  private fun stopCallVibration(appCtx: android.content.Context) {
    try {
      val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31) {
        val vm = appCtx.getSystemService(android.content.Context.VIBRATOR_MANAGER_SERVICE)
          as? android.os.VibratorManager
        vm?.defaultVibrator
      } else {
        appCtx.getSystemService(android.content.Context.VIBRATOR_SERVICE) as? android.os.Vibrator
      }
      vibrator?.cancel()
    } catch (_: Exception) {
    }
  }

  fun hasCompletedOnboarding(): Int {
    return try {
      val prefs = activity.applicationContext.getSharedPreferences("medlive_ui_prefs_v1", Activity.MODE_PRIVATE)
      if (prefs.getBoolean("onboarding_done_v1", false)) 1 else 0
    } catch (_: Exception) {
      0
    }
  }

  fun markCompletedOnboarding(): Int {
    return try {
      val prefs = activity.applicationContext.getSharedPreferences("medlive_ui_prefs_v1", Activity.MODE_PRIVATE)
      prefs.edit().putBoolean("onboarding_done_v1", true).apply()
      1
    } catch (_: Exception) {
      0
    }
  }

  fun claimUnseenNotificationId(notificationId: String?): Int {
    val cleanId = notificationId?.trim().orEmpty()
    if (cleanId.isEmpty()) return 0
    return if (claimUnseenNotificationIdStatic(activity.applicationContext, cleanId)) 1 else 0
  }

  companion object {
    @Volatile
    private var activeActivityRef: java.lang.ref.WeakReference<Activity>? = null
    private val configuredAudioWebViews = java.util.Collections.newSetFromMap(
      java.util.WeakHashMap<WebView, Boolean>()
    )
    private val ringtoneLock = Any()
    @Volatile
    private var activeRingtone: android.media.Ringtone? = null
    @Volatile
    private var activeRingKey: String? = null

    private fun findWebViewStatic(view: android.view.View?): WebView? {
      if (view is WebView) return view
      if (view is android.view.ViewGroup) {
        for (i in 0 until view.childCount) {
          val found = findWebViewStatic(view.getChildAt(i))
          if (found != null) return found
        }
      }
      return null
    }

    fun dispatchPushEventToWebView(payloadJson: String) {
      val act = activeActivityRef?.get() ?: return
      val webView = findWebViewStatic(act.window?.decorView) ?: return
      val quoted = JSONObject.quote(payloadJson)
      webView.post {
        try {
          webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('medlive-push', { detail: $quoted }));",
            null
          )
        } catch (_: Exception) {
        }
      }
    }

    private val installedBackActivities = java.util.Collections.newSetFromMap(
      java.util.WeakHashMap<Activity, Boolean>()
    )
    private val stepLock = Any()
    private val notifSeenLock = Any()
    private val latestHardwareTotal = AtomicLong(-1L)
    private val lastHardwareEventAtMs = AtomicLong(0L)
    private val pendingDetectorSteps = AtomicLong(0L)

    private fun recordLiveStepDetectorTickStatic(appCtx: Context, hasStepCounter: Boolean) {
      if (hasStepCounter) {
        // Keep the static listener independent of any Activity-owning plugin instance.
        pendingDetectorSteps.incrementAndGet()
        return
      }
      synchronized(stepLock) {
        val prefs = stepPrefsForContext(appCtx)
        val today = todayDateKeyStatic()
        val current = prefs.getLong("today_steps_$today", 0L) + 1L
        prefs.edit()
          .putString("baseline_date", today)
          .putLong("today_steps_$today", current)
          .apply()
      }
    }
    @Volatile
    private var sharedStepListener: SensorEventListener? = null
    @Volatile
    private var stepHandlerThread: HandlerThread? = null
    @Volatile
    private var pendingReadLatch: CountDownLatch? = null

    private fun stepPrefsForContext(appCtx: Context) =
      appCtx.getSharedPreferences("medlive_walk_steps_v1", Context.MODE_PRIVATE)

    fun todayDateKeyStatic(): String {
      val fmt = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
      return fmt.format(java.util.Date())
    }

    private fun todayMidnightMsStatic(): Long {
      val cal = Calendar.getInstance()
      cal.set(Calendar.HOUR_OF_DAY, 0)
      cal.set(Calendar.MINUTE, 0)
      cal.set(Calendar.SECOND, 0)
      cal.set(Calendar.MILLISECOND, 0)
      return cal.timeInMillis
    }

    fun applyHardwareTotalStatic(appCtx: Context, hardwareTotal: Long): Long {
      synchronized(stepLock) {
        val prefs = stepPrefsForContext(appCtx)
        val today = todayDateKeyStatic()
        val savedToday = prefs.getLong("today_steps_$today", 0L)
        val baselineDate = prefs.getString("baseline_date", null)
        val lastHwTotal = prefs.getLong("last_hw_total", -1L)
        val lastHwDate = prefs.getString("last_hw_date", null)
        var baselineHw = prefs.getLong("baseline_hw", -1L)
        var bootCarry = if (baselineDate == today) prefs.getLong("boot_carry", 0L) else 0L

        val bootTimeMs = System.currentTimeMillis() - SystemClock.elapsedRealtime()
        val bootedToday = bootTimeMs >= todayMidnightMsStatic()

        if (baselineDate == null || baselineHw < 0L) {
          baselineHw = if (bootedToday) 0L else hardwareTotal
          bootCarry = savedToday
        } else if (baselineDate != today) {
          if (bootedToday) {
            baselineHw = 0L
          } else if (lastHwTotal >= 0L && hardwareTotal >= lastHwTotal) {
            baselineHw = lastHwTotal
          } else if (hardwareTotal < baselineHw) {
            baselineHw = 0L
          } else {
            baselineHw = hardwareTotal
          }
          bootCarry = savedToday
        } else if (hardwareTotal < baselineHw || (lastHwDate == today && lastHwTotal > hardwareTotal)) {
          // Device rebooted mid-day: preserve steps recorded before reboot and add post-reboot steps from 0.
          bootCarry = savedToday
          baselineHw = 0L
        }

        val computed = ((hardwareTotal - baselineHw).coerceAtLeast(0L) + bootCarry).coerceAtLeast(savedToday)
        prefs.edit()
          .putString("baseline_date", today)
          .putLong("baseline_hw", baselineHw)
          .putLong("boot_carry", bootCarry)
          .putLong("last_hw_total", hardwareTotal)
          .putString("last_hw_date", today)
          .putLong("today_steps_$today", computed)
          .apply()
        latestHardwareTotal.set(hardwareTotal)
        lastHardwareEventAtMs.set(System.currentTimeMillis())
        pendingDetectorSteps.set(0L)
        return computed
      }
    }

    fun probeHardwareStepCounterStatic(appCtx: Context, maxWaitMs: Long = 900L): Long {
      val today = todayDateKeyStatic()
      val cached = stepPrefsForContext(appCtx).getLong("today_steps_$today", 0L)
      val permGranted = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        true
      } else {
        ContextCompat.checkSelfPermission(appCtx, Manifest.permission.ACTIVITY_RECOGNITION) ==
          PackageManager.PERMISSION_GRANTED
      }
      if (!permGranted) return cached
      val sensorManager = appCtx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return cached
      val counter = sensorManager.getDefaultSensor(Sensor.TYPE_STEP_COUNTER) ?: return cached

      synchronized(stepLock) {
        if (stepHandlerThread == null) {
          stepHandlerThread = HandlerThread("MedliveStepSensorThread").apply { start() }
        }
      }
      val handler = Handler(stepHandlerThread!!.looper)
      val probeLatch = CountDownLatch(1)
      var probeComputed = cached
      val probeListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
          if (event?.sensor?.type == Sensor.TYPE_STEP_COUNTER) {
            val raw = event.values?.firstOrNull() ?: return
            val hw = raw.toLong().coerceAtLeast(0L)
            probeComputed = applyHardwareTotalStatic(appCtx, hw)
            probeLatch.countDown()
          }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
      }

      try {
        sensorManager.registerListener(probeListener, counter, SensorManager.SENSOR_DELAY_NORMAL, 0, handler)
        probeLatch.await(maxWaitMs.coerceIn(200L, 2500L), TimeUnit.MILLISECONDS)
      } catch (_: Exception) {
      } finally {
        try {
          sensorManager.unregisterListener(probeListener)
        } catch (_: Exception) {
        }
      }
      return stepPrefsForContext(appCtx).getLong("today_steps_$today", probeComputed)
    }

    fun markNotificationSeenStatic(appCtx: Context, notificationId: String) {
      val clean = notificationId.trim()
      if (clean.isEmpty()) return
      claimUnseenNotificationIdStatic(appCtx, clean)
    }

    fun claimUnseenNotificationIdStatic(appCtx: Context, notificationId: String): Boolean {
      val clean = notificationId.trim()
      if (clean.isEmpty()) return false
      synchronized(notifSeenLock) {
        val prefs = appCtx.getSharedPreferences("medlive_seen_notifs_v1", Context.MODE_PRIVATE)
        val rawList = prefs.getString("seen_ids_csv", "") ?: ""
        val items = if (rawList.isBlank()) mutableListOf() else rawList.split(",").filter { it.isNotBlank() }.toMutableList()
        if (items.contains(clean)) {
          return false
        }
        items.add(0, clean)
        if (items.size > 120) {
          items.subList(120, items.size).clear()
        }
        prefs.edit().putString("seen_ids_csv", items.joinToString(",")).apply()
        return true
      }
    }
  }

}
