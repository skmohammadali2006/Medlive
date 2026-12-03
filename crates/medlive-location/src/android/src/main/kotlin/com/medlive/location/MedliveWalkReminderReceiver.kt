package com.medlive.location

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

class MedliveWalkReminderReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent?) {
    val pushPrefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
    val enabled = pushPrefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true)
    if (!enabled) return

    val hour = pushPrefs.getInt(KEY_WALK_REMINDER_HOUR, DEFAULT_HOUR).coerceIn(0, 23)
    val minute = pushPrefs.getInt(KEY_WALK_REMINDER_MINUTE, DEFAULT_MINUTE).coerceIn(0, 59)
    val dailyGoal = pushPrefs.getInt(KEY_WALK_DAILY_GOAL, 10000).coerceIn(1000, 50000)

    val action = intent?.action
    if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
      scheduleDailyReminder(context, enabled = true, hour = hour, minute = minute, dailyGoal = dailyGoal)
      return
    }

    val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    val stepPrefs = context.getSharedPreferences("medlive_walk_steps_v1", Context.MODE_PRIVATE)
    val todaySteps = stepPrefs.getLong("today_steps_$todayKey", 0L).coerceAtLeast(0L)

    val (title, body) = when {
      todaySteps <= 0L ->
        "Start your Walk & Earn streak" to
          "Take a walk today and open Medlive Walk & Earn to sync your steps for bonus coins."
      todaySteps < dailyGoal.toLong() ->
        "$todaySteps steps logged today" to
          "Keep walking toward your $dailyGoal step goal — sync in Walk & Earn before midnight to claim coins."
      else ->
        "Daily goal reached: $todaySteps steps!" to
          "Open Walk & Earn to claim your coins and redeem rewards to your MedLive Wallet."
    }

    MedliveFirebaseMessagingService.postLocalNotification(
      context = context,
      pushType = "walk_reminder",
      title = title,
      body = body,
      deepLink = "walk_earn"
    )

    // Schedule tomorrow's alarm at the configured local time.
    scheduleDailyReminder(context, enabled = true, hour = hour, minute = minute, dailyGoal = dailyGoal)
  }

  companion object {
    const val KEY_WALK_REMINDER_ENABLED = "walk_reminder_enabled"
    const val KEY_WALK_REMINDER_HOUR = "walk_reminder_hour"
    const val KEY_WALK_REMINDER_MINUTE = "walk_reminder_minute"
    const val KEY_WALK_DAILY_GOAL = "walk_reminder_goal"
    const val DEFAULT_HOUR = 18
    const val DEFAULT_MINUTE = 30
    private const val ACTION_WALK_REMINDER = "com.medlive.location.ACTION_WALK_REMINDER"
    private const val REQUEST_CODE_REMINDER = 9421

    fun scheduleDailyReminder(
      context: Context,
      enabled: Boolean,
      hour: Int = DEFAULT_HOUR,
      minute: Int = DEFAULT_MINUTE,
      dailyGoal: Int = 10000
    ) {
      val clampedHour = hour.coerceIn(0, 23)
      val clampedMinute = minute.coerceIn(0, 59)
      val clampedGoal = dailyGoal.coerceIn(1000, 50000)

      val prefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      prefs.edit()
        .putBoolean(KEY_WALK_REMINDER_ENABLED, enabled)
        .putInt(KEY_WALK_REMINDER_HOUR, clampedHour)
        .putInt(KEY_WALK_REMINDER_MINUTE, clampedMinute)
        .putInt(KEY_WALK_DAILY_GOAL, clampedGoal)
        .apply()

      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val alarmIntent = Intent(context, MedliveWalkReminderReceiver::class.java).apply {
        action = ACTION_WALK_REMINDER
      }
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val pendingIntent = PendingIntent.getBroadcast(context, REQUEST_CODE_REMINDER, alarmIntent, flags)

      alarmManager.cancel(pendingIntent)
      if (!enabled) return

      val next = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, clampedHour)
        set(Calendar.MINUTE, clampedMinute)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
        if (timeInMillis <= System.currentTimeMillis() + 5000L) {
          add(Calendar.DAY_OF_YEAR, 1)
        }
      }

      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next.timeInMillis, pendingIntent)
        } else {
          alarmManager.set(AlarmManager.RTC_WAKEUP, next.timeInMillis, pendingIntent)
        }
      } catch (_: Exception) {
      }
    }

    fun readSettingsJson(context: Context): String {
      val prefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      val obj = org.json.JSONObject()
      obj.put("enabled", prefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true))
      obj.put("hour", prefs.getInt(KEY_WALK_REMINDER_HOUR, DEFAULT_HOUR))
      obj.put("minute", prefs.getInt(KEY_WALK_REMINDER_MINUTE, DEFAULT_MINUTE))
      return obj.toString()
    }
  }
}
