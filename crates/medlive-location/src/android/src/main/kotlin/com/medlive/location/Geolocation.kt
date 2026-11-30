// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

package com.medlive.location

import android.annotation.SuppressLint
import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import android.content.Context
import android.location.Location
import android.location.LocationManager
import android.os.SystemClock
import androidx.core.location.LocationManagerCompat
import android.util.Log
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

class Geolocation(private val context: Context) {
  fun isLocationServicesEnabled(): Boolean {
    return try {
      val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      lm != null && LocationManagerCompat.isLocationEnabled(lm)
    } catch (_: SecurityException) {
      false
    } catch (_: RuntimeException) {
      false
    }
  }

  @SuppressWarnings("MissingPermission")
  fun sendLocation(
    enableHighAccuracy: Boolean,
    successCallback: (location: Location) -> Unit,
    errorCallback: (error: String) -> Unit,
  ) {
    try {
      val fineGranted = ContextCompat.checkSelfPermission(
        context, Manifest.permission.ACCESS_FINE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      val coarseGranted = ContextCompat.checkSelfPermission(
        context, Manifest.permission.ACCESS_COARSE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      if (!fineGranted && !coarseGranted) {
        errorCallback("Location permission is not granted.")
        return
      }

      if (!isLocationServicesEnabled()) {
        errorCallback("Location services are disabled.")
        return
      }

      val resultCode = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
      if (resultCode != ConnectionResult.SUCCESS) {
        errorCallback("Google Play Services are unavailable on this device.")
        return
      }

      var networkEnabled = false
      try {
        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        networkEnabled = lm?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true
      } catch (error: SecurityException) {
        Log.w("Geolocation", "Network provider access was denied", error)
      } catch (error: RuntimeException) {
        Log.w("Geolocation", "Network provider state is unavailable", error)
      }

      val lowPriority =
        if (networkEnabled) Priority.PRIORITY_BALANCED_POWER_ACCURACY else Priority.PRIORITY_LOW_POWER
      val priority = if (enableHighAccuracy) Priority.PRIORITY_HIGH_ACCURACY else lowPriority

      LocationServices
        .getFusedLocationProviderClient(context)
        .getCurrentLocation(priority, null)
        .addOnFailureListener { error ->
          errorCallback(error.localizedMessage ?: "The device could not determine its location.")
        }
        .addOnSuccessListener { location ->
          if (location == null) {
            errorCallback("Location is unavailable. Check GPS and try again.")
          } else if (!location.latitude.isFinite() || !location.longitude.isFinite() ||
            location.latitude !in -90.0..90.0 || location.longitude !in -180.0..180.0) {
            errorCallback("The device returned invalid coordinates.")
          } else {
            successCallback(location)
          }
        }
    } catch (_: SecurityException) {
      errorCallback("Location permission was revoked. Grant access and try again.")
    } catch (error: RuntimeException) {
      errorCallback(error.localizedMessage ?: "Location is temporarily unavailable.")
    }
  }

  @SuppressLint("MissingPermission")
  fun getLastLocation(maximumAge: Long): Location? {
    return try {
      val fineGranted = ContextCompat.checkSelfPermission(
        context, Manifest.permission.ACCESS_FINE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      val coarseGranted = ContextCompat.checkSelfPermission(
        context, Manifest.permission.ACCESS_COARSE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      if (!fineGranted && !coarseGranted) return null

      val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return null
      val maxAgeNano = maximumAge.coerceAtLeast(0L) * 1_000_000L
      var lastLoc: Location? = null

      for (provider in lm.allProviders) {
        val candidate = try {
          lm.getLastKnownLocation(provider)
        } catch (_: SecurityException) {
          null
        } catch (_: RuntimeException) {
          null
        }
        if (candidate != null) {
          val locationAge = (SystemClock.elapsedRealtimeNanos() - candidate.elapsedRealtimeNanos).coerceAtLeast(0L)
          if (locationAge <= maxAgeNano &&
            (lastLoc == null || lastLoc.elapsedRealtimeNanos < candidate.elapsedRealtimeNanos)) {
            lastLoc = candidate
          }
        }
      }
      lastLoc
    } catch (_: SecurityException) {
      null
    } catch (_: RuntimeException) {
      null
    }
  }
}
