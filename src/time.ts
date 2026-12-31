const JST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** 日本時間で、年から分までと時差を書く。例：2099-12-31T23:59+09:00（LMS-04）。 */
export function formatJst(date: Date | number): string {
  return `${new Date(Number(date) + JST_OFFSET_MS).toISOString().slice(0, 16)}+09:00`;
}

/** 日本時間の日付。例：2099-12-31。 */
export function dateJst(date: Date | number): string {
  return formatJst(date).slice(0, 10);
}

/** `date` の `days` 日後の日付。 */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** 今の年度と学期。4月から9月を前期、10月から3月を後期とする。 */
export function currentTerm(now: Date): { year: number; semester: 1 | 2 } {
  const [year = 0, month = 0] = dateJst(now).split("-").map(Number);
  return { year: month <= 3 ? year - 1 : year, semester: month >= 4 && month <= 9 ? 1 : 2 };
}

/** 学期の初めの日時。 */
export function termStart(year: number, semester: number): number {
  return Date.parse(`${year}-${semester === 1 ? "04" : "10"}-01T00:00:00+09:00`);
}
