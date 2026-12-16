/**
 * Password rules for new BQ SQWAD TV accounts. The Android app uses the same list
 * (android/.../domain/auth/PasswordRules.kt), so keep both in step.
 */
export type PasswordRule = { id: string; label: string; test: (password: string) => boolean };

export const PASSWORD_RULES: readonly PasswordRule[] = [
  { id: "length", label: "At least 8 characters", test: (p) => p.length >= 8 },
  { id: "upper", label: "One capital letter (A–Z)", test: (p) => /[A-Z]/.test(p) },
  { id: "lower", label: "One small letter (a–z)", test: (p) => /[a-z]/.test(p) },
  { id: "number", label: "One number (0–9)", test: (p) => /[0-9]/.test(p) },
  {
    id: "symbol",
    label: "One symbol, such as ! @ # $ %",
    test: (p) => /[^A-Za-z0-9\s]/.test(p),
  },
  {
    id: "spaces",
    label: "No spaces at the start or end",
    test: (p) => p.length > 0 && p.trim() === p,
  },
];

export function passwordRuleResults(password: string) {
  return PASSWORD_RULES.map((rule) => ({ ...rule, met: rule.test(password) }));
}

export function passwordMeetsRules(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

/** First unmet rule, as a sentence, or null when the password is acceptable. */
export function firstUnmetPasswordRule(password: string): string | null {
  const unmet = PASSWORD_RULES.find((rule) => !rule.test(password));
  return unmet ? `Password needs: ${unmet.label.toLowerCase()}.` : null;
}
