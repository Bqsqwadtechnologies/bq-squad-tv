// Seasonal calendar, worked out from the viewer's own device clock and time zone.
// Christmas look: 15 December to the New Year countdown.
// New Year greetings (countdown, "Happy New Year" splash and letter) are switched off.
// Nothing from 1 January to 14 December.

export type SeasonPhase = "christmas" | "newyear" | "none";

/** Switch for the New Year countdown, splash and letter on the website. Off by request. */
export const NEW_YEAR_GREETINGS_ENABLED: boolean = false;

export function seasonPhase(now: Date = new Date()): SeasonPhase {
  const month = now.getMonth(); // 0 = January
  const day = now.getDate();
  if (month === 11 && day >= 15) return "christmas";
  if (NEW_YEAR_GREETINGS_ENABLED && (month === 0 || month === 1)) return "newyear";
  return "none";
}

/** Milliseconds until local midnight on 1 January of next year. */
export function msUntilNewYear(now: Date = new Date()): number {
  const target = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0, 0);
  return target.getTime() - now.getTime();
}

/** The year that starts at the coming midnight on 1 January (or the current year once it has started). */
export function celebratedYear(now: Date = new Date()): number {
  return now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();
}

export function christmasLetter(appName: string): { title: string; body: string } {
  return {
    title: "Merry Christmas from " + appName,
    body:
      "On behalf of the " +
      appName +
      " team, Bq Sqwad Technologies and Bq Sqwad, we wish you a Merry Christmas and a prosperous New Year.",
  };
}

export function newYearLetter(appName: string, year: number): { title: string; body: string } {
  return {
    title: "Happy New Year " + year,
    body:
      "On behalf of the " +
      appName +
      " team, Bq Sqwad Technologies and Bq Sqwad as a whole, we wish you a prosperous New Year " +
      year +
      ".",
  };
}
