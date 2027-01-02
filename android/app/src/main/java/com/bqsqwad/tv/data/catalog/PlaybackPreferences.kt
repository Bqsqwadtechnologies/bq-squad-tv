package com.bqsqwad.tv.data.catalog

/** Subtitle and audio choices saved on the account, shared with the website. */
data class PlaybackPreferences(
    val subtitlesEnabled: Boolean = false,
    /** "original" shows captions as uploaded; a language code translates them automatically. */
    val subtitleLanguage: String = "original",
    /** "original" keeps the main audio; a code picks that audio track when a title has it. */
    val audioLanguage: String = "original",
    /** "small", "medium" or "large". */
    val captionSize: String = "medium",
)

/** Languages captions can be translated into; the same list as the website. */
object CaptionLanguages {
    val all: List<Pair<String, String>> =
        listOf(
            "en" to "English",
            "fr" to "Français (French)",
            "es" to "Español (Spanish)",
            "pt" to "Português (Portuguese)",
            "ar" to "العربية (Arabic)",
            "sw" to "Kiswahili (Swahili)",
            "ha" to "Hausa",
            "yo" to "Yorùbá",
            "ig" to "Igbo",
            "pcm" to "Naijá (Nigerian Pidgin)",
            "ak" to "Twi (Akan)",
            "am" to "አማርኛ (Amharic)",
            "so" to "Soomaali (Somali)",
            "zu" to "isiZulu (Zulu)",
            "xh" to "isiXhosa (Xhosa)",
            "af" to "Afrikaans",
            "wo" to "Wolof",
            "ln" to "Lingála",
            "rw" to "Kinyarwanda",
            "sn" to "chiShona (Shona)",
            "de" to "Deutsch (German)",
            "it" to "Italiano (Italian)",
            "nl" to "Nederlands (Dutch)",
            "pl" to "Polski (Polish)",
            "ru" to "Русский (Russian)",
            "uk" to "Українська (Ukrainian)",
            "tr" to "Türkçe (Turkish)",
            "el" to "Ελληνικά (Greek)",
            "he" to "עברית (Hebrew)",
            "fa" to "فارسی (Persian)",
            "hi" to "हिन्दी (Hindi)",
            "ur" to "اردو (Urdu)",
            "bn" to "বাংলা (Bengali)",
            "zh" to "中文 (Chinese)",
            "ja" to "日本語 (Japanese)",
            "ko" to "한국어 (Korean)",
            "id" to "Bahasa Indonesia",
            "ms" to "Bahasa Melayu (Malay)",
            "fil" to "Filipino",
            "vi" to "Tiếng Việt (Vietnamese)",
            "th" to "ไทย (Thai)",
        )

    fun nameOf(code: String): String = all.firstOrNull { it.first == code }?.second ?: code
}

/** Thrown when captions cannot be loaded; [message] is safe to show the viewer. */
class CaptionLoadException(
    message: String,
) : Exception(message)
