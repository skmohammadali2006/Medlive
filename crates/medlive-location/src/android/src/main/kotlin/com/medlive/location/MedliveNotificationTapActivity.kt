package com.medlive.location

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle

class MedliveNotificationTapActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val rawPayload = intent?.getStringExtra(EXTRA_PUSH_JSON).orEmpty()
    if (rawPayload.isNotBlank()) {
      val payloadJson = try {
        org.json.JSONObject(rawPayload).apply { put("tapped", true) }.toString()
      } catch (_: Exception) {
        rawPayload
      }
      getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_PENDING_PUSH_JSON, payloadJson)
        .apply()
      GeolocationPlugin.dispatchPushEventToWebView(payloadJson)
    }

    val launchIntent = packageManager.getLaunchIntentForPackage(applicationContext.packageName)
    if (launchIntent != null) {
      launchIntent.addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      )
      startActivity(launchIntent)
    }

    finish()
  }

  companion object {
    const val PREFS_NAME = "medlive_push_v1"
    const val KEY_PENDING_PUSH_JSON = "pending_push_json"
    const val KEY_LATEST_FCM_TOKEN = "latest_fcm_token"
    const val EXTRA_PUSH_JSON = "medlive_push_json"
  }
}
