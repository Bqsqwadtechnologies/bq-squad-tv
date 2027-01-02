/** Languages captions can be translated into, shared by the website, the API and the app. */
export const CAPTION_LANGUAGES = [
  { code: "en", name: "English" },
  { code: "fr", name: "Français (French)" },
  { code: "es", name: "Español (Spanish)" },
  { code: "pt", name: "Português (Portuguese)" },
  { code: "ar", name: "العربية (Arabic)" },
  { code: "sw", name: "Kiswahili (Swahili)" },
  { code: "ha", name: "Hausa" },
  { code: "yo", name: "Yorùbá" },
  { code: "ig", name: "Igbo" },
  { code: "pcm", name: "Naijá (Nigerian Pidgin)" },
  { code: "ak", name: "Twi (Akan)" },
  { code: "am", name: "አማርኛ (Amharic)" },
  { code: "so", name: "Soomaali (Somali)" },
  { code: "zu", name: "isiZulu (Zulu)" },
  { code: "xh", name: "isiXhosa (Xhosa)" },
  { code: "af", name: "Afrikaans" },
  { code: "wo", name: "Wolof" },
  { code: "ln", name: "Lingála" },
  { code: "rw", name: "Kinyarwanda" },
  { code: "sn", name: "chiShona (Shona)" },
  { code: "de", name: "Deutsch (German)" },
  { code: "it", name: "Italiano (Italian)" },
  { code: "nl", name: "Nederlands (Dutch)" },
  { code: "pl", name: "Polski (Polish)" },
  { code: "ru", name: "Русский (Russian)" },
  { code: "uk", name: "Українська (Ukrainian)" },
  { code: "tr", name: "Türkçe (Turkish)" },
  { code: "el", name: "Ελληνικά (Greek)" },
  { code: "he", name: "עברית (Hebrew)" },
  { code: "fa", name: "فارسی (Persian)" },
  { code: "hi", name: "हिन्दी (Hindi)" },
  { code: "ur", name: "اردو (Urdu)" },
  { code: "bn", name: "বাংলা (Bengali)" },
  { code: "zh", name: "中文 (Chinese)" },
  { code: "ja", name: "日本語 (Japanese)" },
  { code: "ko", name: "한국어 (Korean)" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "ms", name: "Bahasa Melayu (Malay)" },
  { code: "fil", name: "Filipino" },
  { code: "vi", name: "Tiếng Việt (Vietnamese)" },
  { code: "th", name: "ไทย (Thai)" },
] as const;

export type CaptionLanguageCode = (typeof CAPTION_LANGUAGES)[number]["code"];

const CODES = new Set<string>(CAPTION_LANGUAGES.map((language) => language.code));

export function isCaptionLanguage(value: unknown): value is CaptionLanguageCode {
  return typeof value === "string" && CODES.has(value);
}

export function captionLanguageName(code: string): string {
  return CAPTION_LANGUAGES.find((language) => language.code === code)?.name ?? code;
}
