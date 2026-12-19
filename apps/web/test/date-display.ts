/**
 * What the dashboard prints for a day in `year`: "Jul 1" in the viewer's
 * current year, "Jul 1, 2026" in any other. Tests build expected dates with
 * this so a 2026 fixture keeps passing after New Year, when it starts showing
 * its year. The rule itself is pinned with fixed clocks in
 * section-chart-instant-dates.test.tsx.
 */
export function shownDay(monthDay: string, year: number): string {
  return year === new Date().getFullYear() ? monthDay : `${monthDay}, ${year}`
}
