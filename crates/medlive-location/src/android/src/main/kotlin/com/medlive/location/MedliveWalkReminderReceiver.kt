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
import java.util.TimeZone

class MedliveWalkReminderReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent?) {
    val pendingResult = goAsync()
    val appContext = context.applicationContext
    Thread({
      try {
        handleReceive(appContext, intent)
      } catch (_: Exception) {
        // Broadcast failures must not crash the receiver or strand the pending result.
      } finally {
        pendingResult.finish()
      }
    }, "MedliveWalkReminderReceiver").start()
  }

  private fun handleReceive(context: Context, intent: Intent?) {
    val pushPrefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
    val enabled = pushPrefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true)
    val dailyGoal = pushPrefs.getInt(KEY_WALK_DAILY_GOAL, 6000).coerceIn(1000, 50000)

    val action = intent?.action
    if (
      action == Intent.ACTION_BOOT_COMPLETED ||
      action == Intent.ACTION_MY_PACKAGE_REPLACED ||
      action == Intent.ACTION_DATE_CHANGED ||
      action == Intent.ACTION_TIME_CHANGED ||
      action == Intent.ACTION_SHUTDOWN
    ) {
      // Snapshot current hardware step counter cleanly across boot / date / shutdown boundaries.
      GeolocationPlugin.probeHardwareStepCounterStatic(context.applicationContext, maxWaitMs = 700L)
      if (action != Intent.ACTION_SHUTDOWN) {
        val hour = pushPrefs.getInt(KEY_WALK_REMINDER_HOUR, DEFAULT_HOUR).coerceIn(0, 23)
        val minute = pushPrefs.getInt(KEY_WALK_REMINDER_MINUTE, DEFAULT_MINUTE).coerceIn(0, 59)
        scheduleDailyReminder(context, enabled = enabled, hour = hour, minute = minute, dailyGoal = dailyGoal)
      }
      return
    }

    val isMidnightSnapshot = intent?.getBooleanExtra(EXTRA_MIDNIGHT_SNAPSHOT, false) == true ||
      action == ACTION_STEP_MIDNIGHT_SNAPSHOT
    val slotIndex = intent?.getIntExtra(EXTRA_SLOT_INDEX, -1) ?: -1

    // Probe live hardware step sensor so daily counters stay accurate even when the app hasn't been opened.
    val liveSteps = GeolocationPlugin.probeHardwareStepCounterStatic(context.applicationContext, maxWaitMs = 800L)

    if (isMidnightSnapshot) {
      scheduleMidnightSnapshot(context)
      return
    }

    if (!enabled) return

    val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
      timeZone = IST_TIME_ZONE
    }.format(Date())
    val stepPrefs = context.getSharedPreferences("medlive_walk_steps_v1", Context.MODE_PRIVATE)
    val todaySteps = maxOf(liveSteps, stepPrefs.getLong("today_steps_$todayKey", 0L).coerceAtLeast(0L))

    val effectiveSlot = if (slotIndex in SLOTS.indices) slotIndex else inferClosestSlotIndex()
    val daySeed = Calendar.getInstance(IST_TIME_ZONE).get(Calendar.DAY_OF_YEAR)
    val (title, body) = buildGenZReminderCopy(
      slotIndex = effectiveSlot,
      daySeed = daySeed,
      todaySteps = todaySteps,
      dailyGoal = dailyGoal.toLong(),
    )

    MedliveFirebaseMessagingService.postLocalNotification(
      context = context,
      pushType = "walk_reminder_slot_$effectiveSlot",
      title = title,
      body = body,
      deepLink = "walk_earn"
    )

    // Re-arm the user's configured reminder time for tomorrow.
    scheduleSlotAlarm(context, effectiveSlot)
  }

  companion object {
    const val KEY_WALK_REMINDER_ENABLED = "walk_reminder_enabled"
    const val KEY_WALK_REMINDER_HOUR = "walk_reminder_hour"
    const val KEY_WALK_REMINDER_MINUTE = "walk_reminder_minute"
    const val KEY_WALK_DAILY_GOAL = "walk_reminder_goal"
    const val DEFAULT_HOUR = 8
    const val DEFAULT_MINUTE = 0
    private val IST_TIME_ZONE: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")
    private const val ACTION_WALK_REMINDER = "com.medlive.location.ACTION_WALK_REMINDER"
    private const val ACTION_STEP_MIDNIGHT_SNAPSHOT = "com.medlive.location.ACTION_STEP_MIDNIGHT_SNAPSHOT"
    private const val EXTRA_SLOT_INDEX = "slot_index"
    private const val EXTRA_MIDNIGHT_SNAPSHOT = "midnight_snapshot"
    private const val REQUEST_CODE_BASE = 9421
    private const val REQUEST_CODE_MIDNIGHT_SNAPSHOT = 9440

    // Five daily reminders in Indian Standard Time (Asia/Kolkata).
    // Morning, mid-morning, noon, afternoon/evening, and night.
    private val SLOTS = listOf(
      8 to 0,
      10 to 15,
      13 to 0,
      17 to 30,
      21 to 0,
    )

    private fun inferClosestSlotIndex(): Int {
      val nowMin = Calendar.getInstance(IST_TIME_ZONE).let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }
      var bestIdx = 0
      var bestDiff = Int.MAX_VALUE
      SLOTS.forEachIndexed { idx, (h, m) ->
        val diff = kotlin.math.abs((h * 60 + m) - nowMin)
        if (diff < bestDiff) {
          bestDiff = diff
          bestIdx = idx
        }
      }
      return bestIdx
    }

    private fun buildGenZReminderCopy(
      slotIndex: Int,
      daySeed: Int,
      todaySteps: Long,
      dailyGoal: Long,
    ): Pair<String, String> {
      val nextMilestone = ((todaySteps / 1000L) + 1L) * 1000L
      val toNext1k = (nextMilestone - todaySteps).coerceIn(1L, 1000L)
      val remainingGoal = (dailyGoal - todaySteps).coerceAtLeast(0L)
      val todayCoins = ((todaySteps.coerceIn(0L, 100_000L)) * 20L) / 1000L
      val variant = (daySeed + slotIndex) % 2

      if (todaySteps >= dailyGoal) {
        return when (slotIndex) {
          4 -> "Certified Step Icon: $todaySteps steps 🏆" to
            "+${todayCoins}c safely auto-synced for today. Sleep guilt-free, legend ✨🪙"
          else -> "$todaySteps steps already? Main character energy 🔥" to
            "Daily $dailyGoal goal crushed (+${todayCoins} coins). Bonus steps keep stacking +20c per 1,000!"
        }
      }

      return when (slotIndex) {
        0 -> if (todaySteps <= 150L) {
          if (variant == 0) {
            "Subah ka step count = Zero? Bold choice 😭" to
              "Walk 1,000 steps before chai gets cold and bag +20 coins automatically ☕👟"
          } else {
            "Wake up, bestie — your Wallet wants steps ☀️" to
              "Every 1,000 steps = +20 MedLive coins (₹2 toward doctor calls). No manual sync needed!"
          }
        } else {
          "$todaySteps steps before 10 AM? Respect 👀🔥" to
            "Only $toNext1k more steps to unlock your next +20 coins drop automatically."
        }

        1 -> if (todaySteps < 1500L) {
          if (variant == 0) {
            "10:15 check-in: take a quick movement break ☀️" to
              "A short mid-morning walk adds steps automatically. $toNext1k more to your next +20 coins."
          } else {
            "Your 10 AM reminder to move, not scroll 👟" to
              "Stretch your legs for five minutes. Every 1,000 steps earns 20 MedLive coins."
          }
        } else {
          "Mid-morning progress: $todaySteps steps logged ⚡" to
            "Just $toNext1k steps left to cross $nextMilestone and unlock +20 coins!"
        }

        2 -> if (variant == 0) {
          "Lunch break walk? Small steps, real rewards 🍽️" to
            "Take a short post-lunch walk. You're at $todaySteps steps, just $toNext1k away from +20 coins."
        } else {
          "Noon check-in: keep your daily goal moving 🪙" to
            "$remainingGoal steps to hit your $dailyGoal daily target. Steps auto-sync while you walk!"
        }

        3 -> if (todaySteps == 0L) {
          "Zero steps till dinner? Plot twist loading 👀" to
            "Take a 15-min post-dinner walk tonight — 1,000 steps drops +20 coins straight into Walk & Earn."
        } else if (variant == 0) {
          "POV: Your evening walk is paying med bills 😌" to
            "$todaySteps steps auto-synced today. Knock out $toNext1k more steps for another +20c drop!"
        } else {
          "Phone battery 60%, today's goal ${((todaySteps * 100) / dailyGoal).coerceIn(1, 99)}% 🔋" to
            "Don't stop now — $remainingGoal steps left to lock your full $dailyGoal streak!"
        }

        else -> if (variant == 0) {
          "Night check-in: finish the day with a walk 🌙" to
            "A relaxed evening walk can add $toNext1k steps toward your next +20 coins. No rush."
        } else {
          "One last walk before you wind down ✨" to
            "$todaySteps steps saved today. Keep moving safely and work toward your $dailyGoal step goal."
        }
      }
    }

    private fun scheduleSlotAlarm(context: Context, slotIndex: Int) {
      val pushPrefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      if (!pushPrefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true)) return
      if (slotIndex !in SLOTS.indices) return
      val (hour, minute) = SLOTS[slotIndex]

      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val alarmIntent = Intent(context, MedliveWalkReminderReceiver::class.java).apply {
        action = "${ACTION_WALK_REMINDER}_$slotIndex"
        putExtra(EXTRA_SLOT_INDEX, slotIndex)
      }
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val pendingIntent = PendingIntent.getBroadcast(context, REQUEST_CODE_BASE + slotIndex, alarmIntent, flags)
      alarmManager.cancel(pendingIntent)

      val next = Calendar.getInstance(IST_TIME_ZONE).apply {
        set(Calendar.HOUR_OF_DAY, hour)
        set(Calendar.MINUTE, minute)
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

    private fun scheduleMidnightSnapshot(context: Context) {
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val snapIntent = Intent(context, MedliveWalkReminderReceiver::class.java).apply {
        action = ACTION_STEP_MIDNIGHT_SNAPSHOT
        putExtra(EXTRA_MIDNIGHT_SNAPSHOT, true)
      }
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val pendingIntent = PendingIntent.getBroadcast(
        context,
        REQUEST_CODE_MIDNIGHT_SNAPSHOT,
        snapIntent,
        flags
      )
      alarmManager.cancel(pendingIntent)

      val next = Calendar.getInstance(IST_TIME_ZONE).apply {
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 2)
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

    fun scheduleDailyReminder(
      context: Context,
      enabled: Boolean,
      hour: Int = DEFAULT_HOUR,
      minute: Int = DEFAULT_MINUTE,
      dailyGoal: Int = 6000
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

      // Always keep midnight step rollover snapshot active so device step counts never drift overnight.
      scheduleMidnightSnapshot(context)

      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

      SLOTS.indices.forEach { slotIndex ->
        if (!enabled) {
          val alarmIntent = Intent(context, MedliveWalkReminderReceiver::class.java).apply {
            action = "${ACTION_WALK_REMINDER}_$slotIndex"
            putExtra(EXTRA_SLOT_INDEX, slotIndex)
          }
          val pendingIntent = PendingIntent.getBroadcast(context, REQUEST_CODE_BASE + slotIndex, alarmIntent, flags)
          alarmManager.cancel(pendingIntent)
        } else {
          scheduleSlotAlarm(context, slotIndex)
        }
      }
    }

    fun readSettingsJson(context: Context): String {
      val prefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      val obj = org.json.JSONObject()
      obj.put("enabled", prefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true))
      obj.put("hour", prefs.getInt(KEY_WALK_REMINDER_HOUR, DEFAULT_HOUR))
      obj.put("minute", prefs.getInt(KEY_WALK_REMINDER_MINUTE, DEFAULT_MINUTE))
      obj.put("timezone", "Asia/Kolkata")
      obj.put("dailyReminderCount", SLOTS.size)
      return obj.toString()
    }
  }
}
