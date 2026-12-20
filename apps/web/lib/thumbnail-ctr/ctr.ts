import { THUMBNAIL_CTR_GRACE_DAYS, THUMBNAIL_CTR_MIN_IMPRESSIONS, THUMBNAIL_CTR_WINDOW_DAYS } from '@/lib/contracts/experiment-tests';

export const YOUTUBE_REPORT_TIME_ZONE = 'America/Los_Angeles';

const DAY_MS = 24 * 60 * 60 * 1000;

const reportDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: YOUTUBE_REPORT_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export interface CtrDay {
  postId: string;
  reportDate: string;
  impressions: number;
  ctr: number | null;
}

export interface CtrWindow {
  first: string;
  last: string;
  closesAt: number;
  graceEndsAt: number;
}

export function reportDay(at: Date): string {
  return reportDayFormat.format(at);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function ctrWindow(publishedAt: string): CtrWindow {
  const published = Date.parse(publishedAt);
  if (Number.isNaN(published)) throw new Error(`Invalid publish time: ${JSON.stringify(publishedAt)}`);
  const first = reportDay(new Date(published));
  return {
    first,
    last: addDays(first, THUMBNAIL_CTR_WINDOW_DAYS - 1),
    closesAt: published + THUMBNAIL_CTR_WINDOW_DAYS * DAY_MS,
    graceEndsAt: published + (THUMBNAIL_CTR_WINDOW_DAYS + THUMBNAIL_CTR_GRACE_DAYS) * DAY_MS,
  };
}

export function inCtrWindow(window: CtrWindow, day: string): boolean {
  return day >= window.first && day <= window.last;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function thumbnailCtrPercent(days: readonly CtrDay[], publishedAt: string, now: Date): number | null {
  const window = ctrWindow(publishedAt);
  const inWindow = days.filter((day) => inCtrWindow(window, day.reportDate));
  if (now.getTime() < window.closesAt) return null;
  if (now.getTime() < window.graceEndsAt && !inWindow.some((day) => day.reportDate === window.last)) return null;
  let impressions = 0;
  let clicks = 0;
  for (const day of inWindow) {
    impressions += day.impressions;
    if (day.ctr !== null) clicks += day.impressions * day.ctr;
  }
  if (impressions < THUMBNAIL_CTR_MIN_IMPRESSIONS) return null;
  return roundTo((clicks / impressions) * 100, 2);
}

export function thumbnailCtrByPost(
  days: readonly CtrDay[],
  publishedAt: ReadonlyMap<string, string>,
  now: Date,
): Map<string, number> {
  const byPost = new Map<string, CtrDay[]>();
  for (const day of days) {
    const list = byPost.get(day.postId);
    if (list === undefined) byPost.set(day.postId, [day]);
    else list.push(day);
  }
  const result = new Map<string, number>();
  for (const [postId, list] of byPost) {
    const published = publishedAt.get(postId);
    if (published === undefined) continue;
    const ctr = thumbnailCtrPercent(list, published, now);
    if (ctr !== null) result.set(postId, ctr);
  }
  return result;
}
