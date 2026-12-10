// Calendar helpers. All arithmetic is on the proleptic Gregorian calendar in UTC.

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

/** Validates y/m/d as a real Gregorian date with a four-digit year >= 1000. Returns ISO yyyy-mm-dd or null. */
export function toIsoDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const SLASH_DATE = /^([0-9]{4})\/([0-9]{2})\/([0-9]{2})$/;
const DASH_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const COMPACT_DATE = /^([0-9]{4})([0-9]{2})([0-9]{2})$/;

/** yyyy/mm/dd (Fayda text format) -> ISO, or null. Input must already be length-capped by the caller. */
export function parseSlashDate(s: string): string | null {
  return fromMatch(SLASH_DATE.exec(s));
}

/** yyyy-mm-dd -> ISO (validated), or null. */
export function parseDashDate(s: string): string | null {
  return fromMatch(DASH_DATE.exec(s));
}

/** YYYYMMDD (MOSIP Claim 169) -> ISO, or null. */
export function parseCompactDate(s: string): string | null {
  return fromMatch(COMPACT_DATE.exec(s));
}

function fromMatch(m: RegExpExecArray | null): string | null {
  if (!m) return null;
  return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/**
 * True when someone born on `isoDob` has reached `years` full years on the UTC calendar date of `now`.
 * A 29 February birthday is reached on 1 March in non-leap years. Using the UTC date is conservative
 * for Ethiopia (UTC+3): the local date is never earlier than the UTC date, so this never says
 * "old enough" before the local calendar does.
 */
export function hasReachedAge(isoDob: string, years: number, now: Date): boolean | null {
  const m = DASH_DATE.exec(isoDob);
  if (!m || Number.isNaN(now.getTime())) return null;
  const by = Number(m[1]);
  const bm = Number(m[2]);
  const bd = Number(m[3]);
  let ty = by + years;
  let tm = bm;
  let td = bd;
  if (bm === 2 && bd === 29 && !isLeapYear(ty)) {
    tm = 3;
    td = 1;
  }
  const ny = now.getUTCFullYear();
  const nm = now.getUTCMonth() + 1;
  const nd = now.getUTCDate();
  if (ny !== ty) return ny > ty;
  if (nm !== tm) return nm > tm;
  return nd >= td;
}

/** Seconds since the epoch -> ISO 8601 UTC string, or null when out of the representable range. */
export function epochSecondsToIso(sec: number): string | null {
  if (!Number.isFinite(sec)) return null;
  const d = new Date(sec * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
