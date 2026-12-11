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

    val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    val stepPrefs = context.getSharedPreferences("medlive_walk_steps_v1", Context.MODE_PRIVATE)
    val todaySteps = maxOf(liveSteps, stepPrefs.getLong("today_steps_$todayKey", 0L).coerceAtLeast(0L))

    val effectiveSlot = if (slotIndex in SLOTS.indices) slotIndex else inferClosestSlotIndex()
    val daySeed = Calendar.getInstance().get(Calendar.DAY_OF_YEAR)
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
    const val DEFAULT_HOUR = 18
    const val DEFAULT_MINUTE = 30
    private const val ACTION_WALK_REMINDER = "com.medlive.location.ACTION_WALK_REMINDER"
    private const val ACTION_STEP_MIDNIGHT_SNAPSHOT = "com.medlive.location.ACTION_STEP_MIDNIGHT_SNAPSHOT"
    private const val EXTRA_SLOT_INDEX = "slot_index"
    private const val EXTRA_MIDNIGHT_SNAPSHOT = "midnight_snapshot"
    private const val REQUEST_CODE_BASE = 9421
    private const val REQUEST_CODE_MIDNIGHT_SNAPSHOT = 9440

    // One user-configured daily reminder. The configured time is the source of
    // truth, not five fixed internal notification slots.
    private val SLOTS = listOf(DEFAULT_HOUR to DEFAULT_MINUTE)

    private fun inferClosestSlotIndex(): Int {
      val nowMin = Calendar.getInstance().let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }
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
            "Post-lunch coma vs. Free ₹ coins ⚔️" to
              "A quick 10-min walk beats scrolling reels AND auto-syncs coins to your MedLive Wallet 🚶⚡"
          } else {
            "Delivery riders cover 15k steps; aap 500 bhi nahi? 🫠" to
              "Stand up for a 5-min stroll — $toNext1k steps away from +20 instant coins 🪙"
          }
        } else {
          "Smooth afternoon hustle: $todaySteps steps logged ⚡" to
            "Just $toNext1k steps left to cross $nextMilestone and unlock +20 coins!"
        }

        2 -> if (variant == 0) {
          "Chai break? Make it a 500-step plot twist ☕✨" to
            "Rapido nahi, apni legs book karo! You're at $todaySteps steps — just $toNext1k away from +20c."
        } else {
          "Couch era ends at 5:30 PM 🏃‍♂️🪙" to
            "$remainingGoal steps to hit your $dailyGoal daily target. Steps auto-sync silently while you walk!"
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
          "11:59 PM reset loading… don't fumble the bag 🚨" to
            "You're ONLY $toNext1k steps away from +20 coins before midnight resets today's step counter!"
        } else {
          "Night-owl quick lap? $toNext1k steps to +20c 🌙👟" to
            "$todaySteps steps saved cleanly for today. Cross $nextMilestone before midnight to level up!"
        }
      }
    }

    private fun scheduleSlotAlarm(context: Context, slotIndex: Int) {
      val pushPrefs = context.getSharedPreferences(MedliveNotificationTapActivity.PREFS_NAME, Context.MODE_PRIVATE)
      if (!pushPrefs.getBoolean(KEY_WALK_REMINDER_ENABLED, true)) return
      if (slotIndex !in SLOTS.indices) return
      val hour = pushPrefs.getInt(KEY_WALK_REMINDER_HOUR, DEFAULT_HOUR).coerceIn(0, 23)
      val minute = pushPrefs.getInt(KEY_WALK_REMINDER_MINUTE, DEFAULT_MINUTE).coerceIn(0, 59)

      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val alarmIntent = Intent(context, MedliveWalkReminderReceiver::class.java).apply {
        action = "${ACTION_WALK_REMINDER}_$slotIndex"
        putExtra(EXTRA_SLOT_INDEX, slotIndex)
      }
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val pendingIntent = PendingIntent.getBroadcast(context, REQUEST_CODE_BASE + slotIndex, alarmIntent, flags)
      alarmManager.cancel(pendingIntent)

      val next = Calendar.getInstance().apply {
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

      val next = Calendar.getInstance().apply {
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
      return obj.toString()
    }
  }
}
