// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

package com.medlive.location

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.location.Location
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.Timer
import kotlin.concurrent.schedule

class GeolocationPlugin(private val activity: Activity) {
  private val geolocation = Geolocation(activity)

  fun checkPermissions(): Map<String, String> {
    val response = mutableMapOf<String, String>()
    val coarseStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION)
    val fineStatus = ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)

    response["location"] = permissionToStatus(fineStatus)
    response["coarseLocation"] = permissionToStatus(coarseStatus)

    return response
  }

  fun requestPermissions(callback: (Map<String, String>) -> Unit) {
    val permissionsToRequest = mutableListOf<String>()

    try {
      if (ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
        permissionsToRequest.add(Manifest.permission.ACCESS_FINE_LOCATION)
      }

      if (ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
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
    val lastLocation = geolocation.getLastLocation(maximumAge)
    if (lastLocation != null) {
      successCallback(lastLocation)
      return
    }

    val timer = Timer()
    timer.schedule(timeout) {
      activity.runOnUiThread { errorCallback("Timeout waiting for location.") }
    }

    geolocation.sendLocation(
      enableHighAccuracy,
      { location ->
        timer.cancel()
        successCallback(location)
      },
      { error ->
        timer.cancel()
        errorCallback(error)
      },
    )
  }

  private fun permissionToStatus(value: Int): String =
    when (value) {
      PackageManager.PERMISSION_GRANTED -> "granted"
      PackageManager.PERMISSION_DENIED -> "denied"
      else -> "prompt"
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
    requestPermissions { _ ->
      // Permission state is read again by checkPermissionsJson on the next user action.
    }
    return checkPermissionsJson()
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

}
