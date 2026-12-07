package com.medlive.location

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

class MedliveFirebaseMessagingService : FirebaseMessagingService() {

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    if (token.isBlank()) return
    getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(MedliveNotificationTapActivity.KEY_LATEST_FCM_TOKEN, token)
      .apply()

    val eventJson = JSONObject().apply {
      put("notification_type", "fcm_token")
      put("fcm_token", token)
    }.toString()
    GeolocationPlugin.dispatchPushEventToWebView(eventJson)
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    super.onMessageReceived(remoteMessage)
    ensureChannels(applicationContext)

    val data = remoteMessage.data
    val pushType = data["notification_type"] ?: data["type"] ?: "general"
    val consultationId = data["consultation_id"] ?: ""
    val callSessionId = data["call_session_id"] ?: ""
    val roomId = data["room_id"] ?: ""
    val deepLink = data["deep_link"] ?: ""
    val priorityOverride = data["priority"] ?: ""
    val status = data["status"] ?: ""
    val campaignId = data["campaign_id"] ?: data["notification_id"] ?: ""
    val title = data["title"] ?: remoteMessage.notification?.title ?: "Medlive"
    val body = data["body"] ?: remoteMessage.notification?.body ?: ""

    if (campaignId.isNotBlank()) {
      GeolocationPlugin.markNotificationSeenStatic(applicationContext, campaignId)
    }

    postLocalNotification(
      context = applicationContext,
      pushType = pushType,
      title = title,
      body = body,
      deepLink = deepLink,
      consultationId = consultationId,
      callSessionId = callSessionId,
      roomId = roomId,
      status = status,
      urgentOverride = priorityOverride == "urgent" || data["channel"] == CHANNEL_CALLS
    )
  }

  companion object {
    const val CHANNEL_CALLS = "medlive_calls"
    const val CHANNEL_UPDATES = "medlive_updates"

    fun postLocalNotification(
      context: Context,
      pushType: String,
      title: String,
      body: String,
      deepLink: String = "",
      consultationId: String = "",
      callSessionId: String = "",
      roomId: String = "",
      status: String = "",
      urgentOverride: Boolean = false
    ) {
      ensureChannels(context)

      val payloadJson = JSONObject().apply {
        put("notification_type", pushType)
        put("consultation_id", consultationId)
        put("call_session_id", callSessionId)
        put("room_id", roomId)
        put("deep_link", deepLink)
        put("status", status)
        put("title", title)
        put("body", body)
      }.toString()

      // Forward live updates directly to the WebView if the app is running.
      GeolocationPlugin.dispatchPushEventToWebView(payloadJson)

      val manager = NotificationManagerCompat.from(context)
      val notifId = stableNotificationId(pushType, consultationId, callSessionId)
      if (pushType == "call_ended") {
        if (consultationId.isNotBlank() || callSessionId.isNotBlank()) {
          manager.cancel(stableNotificationId("incoming_call", consultationId, callSessionId))
          manager.cancel(stableNotificationId("incoming_offer", consultationId, ""))
        }
        return
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
        ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
        PackageManager.PERMISSION_GRANTED
      ) {
        return
      }

      val isUrgentCall = urgentOverride ||
        pushType == "incoming_call" ||
        pushType == "incoming_offer" ||
        pushType == "emergency_broadcast"
      val channelId = if (isUrgentCall) CHANNEL_CALLS else CHANNEL_UPDATES

      val tapIntent = Intent(context, MedliveNotificationTapActivity::class.java).apply {
        putExtra(MedliveNotificationTapActivity.EXTRA_PUSH_JSON, payloadJson)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      }
      val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val tapPendingIntent = PendingIntent.getActivity(context, notifId, tapIntent, pendingFlags)

      val smallIcon = context.applicationInfo.icon
      val accentColor = if (isUrgentCall) 0xFFB91C1C.toInt() else 0xFF0F172A.toInt()

      val builder = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(if (smallIcon != 0) smallIcon else android.R.drawable.ic_dialog_info)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setColor(accentColor)
        .setContentIntent(tapPendingIntent)
        .setAutoCancel(true)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

      if (isUrgentCall) {
        builder
          .setCategory(NotificationCompat.CATEGORY_CALL)
          .setPriority(NotificationCompat.PRIORITY_MAX)
          .setDefaults(NotificationCompat.DEFAULT_VIBRATE or NotificationCompat.DEFAULT_LIGHTS)
          .setTimeoutAfter(if (pushType == "emergency_broadcast") 300_000L else 45_000L)
          .setFullScreenIntent(tapPendingIntent, true)
      } else {
        builder
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
      }

      try {
        manager.notify(notifId, builder.build())
      } catch (_: SecurityException) {
        // Ignored if notification permission was revoked concurrently.
      }
    }

    private fun stableNotificationId(type: String, consultationId: String, callSessionId: String): Int {
      val key = when {
        callSessionId.isNotBlank() && type == "incoming_call" -> "call:$callSessionId"
        consultationId.isNotBlank() && type == "incoming_offer" -> "offer:$consultationId"
        consultationId.isNotBlank() -> "$type:$consultationId"
        type.startsWith("walk_reminder") -> "$type:${System.currentTimeMillis()}"
        else -> "$type:${System.currentTimeMillis()}"
      }
      return key.hashCode()
    }

    fun ensureChannels(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

      if (nm.getNotificationChannel(CHANNEL_CALLS) == null) {
        val ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val audioAttrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
        val callsChannel = NotificationChannel(
          CHANNEL_CALLS,
          "Incoming Calls & Consultations",
          NotificationManager.IMPORTANCE_HIGH
        ).apply {
          description = "Urgent alerts for incoming audio calls, consultation offers, and emergency alerts."
          enableLights(true)
          enableVibration(true)
          vibrationPattern = longArrayOf(0L, 600L, 300L, 600L, 300L, 600L)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
          if (ringtoneUri != null) {
            setSound(ringtoneUri, audioAttrs)
          }
        }
        nm.createNotificationChannel(callsChannel)
      }

      if (nm.getNotificationChannel(CHANNEL_UPDATES) == null) {
        val updatesChannel = NotificationChannel(
          CHANNEL_UPDATES,
          "Messages, Walk & Earn & Health Updates",
          NotificationManager.IMPORTANCE_HIGH
        ).apply {
          description = "Instant alerts for consultation chat, prescriptions, wallet, Walk & Earn reminders, and announcements."
          enableLights(true)
          enableVibration(true)
          lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }
        nm.createNotificationChannel(updatesChannel)
      }
    }
  }
}
