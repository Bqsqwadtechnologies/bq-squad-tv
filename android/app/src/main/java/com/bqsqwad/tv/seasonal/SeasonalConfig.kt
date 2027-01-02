package com.bqsqwad.tv.seasonal

import com.bqsqwad.tv.R

/** App-specific look for the seasonal decorations and greetings. */
object SeasonalConfig {
    const val APP_NAME = "BQ SQWAD TV"
    val SMALL_ICON: Int = R.drawable.ic_stat_bq_sqwad_tv
    val ACCENT_ARGB: Int = 0xFFE50914.toInt()
    val CHRISTMAS_PARTICLES: List<ParticleKind> = listOf(ParticleKind.SNOW, ParticleKind.PETAL, ParticleKind.SNOW)
    const val PARTICLE_COUNT = 26

    /** New Year countdown, "Happy New Year" splash, letter and notifications. Off by request. */
    const val NEW_YEAR_GREETINGS_ENABLED = false
}
