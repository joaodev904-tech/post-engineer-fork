export const REACH_REPORT_TYPE_ID = 'channel_reach_basic_a1';

const REQUIRED_COLUMNS = ['date', 'channel_id', 'video_id', 'video_thumbnail_impressions', 'video_thumbnail_impressions_ctr'] as const;

const COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const COUNT = /^\d{1,15}$/;
const DECIMAL = /^\d+(\.\d+)?([eE][-+]?\d+)?$/;

export interface ReachReportRow {
  date: string;
  videoId: string;
  impressions: number;
  ctr: number | null;
}

export class ReachReportFormatError extends Error {
  constructor(message: string) {
    super(`YouTube reach report: ${message}`);
    this.name = 'ReachReportFormatError';
  }
}

function splitRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (quoted) throw new ReachReportFormatError('a quoted field never closes');
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

function reportDate(value: string, line: number): string {
  const match = COMPACT_DATE.exec(value) ?? ISO_DATE.exec(value);
  if (match === null) throw new ReachReportFormatError(`line ${line}: date ${JSON.stringify(value)} is not YYYYMMDD`);
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new ReachReportFormatError(`line ${line}: date ${JSON.stringify(value)} is not a calendar day`);
  }
  return iso;
}

function impressionsOf(value: string, line: number): number {
  if (!COUNT.test(value)) throw new ReachReportFormatError(`line ${line}: impressions ${JSON.stringify(value)} is not a whole number`);
  return Number(value);
}

function ctrOf(value: string, impressions: number, line: number): number | null {
  if (impressions === 0) {
    if (value === '' || (DECIMAL.test(value) && Number(value) === 0)) return null;
    throw new ReachReportFormatError(`line ${line}: a CTR of ${JSON.stringify(value)} without impressions`);
  }
  if (!DECIMAL.test(value)) throw new ReachReportFormatError(`line ${line}: CTR ${JSON.stringify(value)} is not a number`);
  const ctr = Number(value);
  if (!Number.isFinite(ctr) || ctr > 1) throw new ReachReportFormatError(`line ${line}: CTR ${value} is not a fraction between 0 and 1`);
  return ctr;
}

type Column = (typeof REQUIRED_COLUMNS)[number];

function columnIndexes(header: readonly string[]): Record<Column, number> {
  const seen = new Set<string>();
  for (const name of header) {
    if (seen.has(name)) throw new ReachReportFormatError(`column ${name} appears twice`);
    seen.add(name);
  }
  const indexOf = (column: Column): number => {
    const index = header.indexOf(column);
    if (index === -1) throw new ReachReportFormatError(`the header has no ${column} column`);
    return index;
  };
  return {
    date: indexOf('date'),
    channel_id: indexOf('channel_id'),
    video_id: indexOf('video_id'),
    video_thumbnail_impressions: indexOf('video_thumbnail_impressions'),
    video_thumbnail_impressions_ctr: indexOf('video_thumbnail_impressions_ctr'),
  };
}

export function parseReachReport(text: string, channelId: string): ReachReportRow[] {
  const records = splitRecords(text.startsWith('\uFEFF') ? text.slice(1) : text);
  const header = records[0];
  if (header === undefined) throw new ReachReportFormatError('the file is empty');
  const columns = columnIndexes(header);
  const rows: ReachReportRow[] = [];
  const keys = new Set<string>();
  records.slice(1).forEach((record, offset) => {
    const line = offset + 2;
    if (record.length === 1 && record[0] === '') return;
    if (record.length !== header.length) {
      throw new ReachReportFormatError(`line ${line} has ${record.length} fields, the header has ${header.length}`);
    }
    if (record[columns.channel_id] !== channelId) {
      throw new ReachReportFormatError(`line ${line} belongs to another channel`);
    }
    const videoId = record[columns.video_id];
    if (!VIDEO_ID.test(videoId)) throw new ReachReportFormatError(`line ${line}: video id ${JSON.stringify(videoId)} is invalid`);
    const date = reportDate(record[columns.date], line);
    const key = `${date}:${videoId}`;
    if (keys.has(key)) throw new ReachReportFormatError(`line ${line} repeats video ${videoId} on ${date}`);
    keys.add(key);
    const impressions = impressionsOf(record[columns.video_thumbnail_impressions], line);
    rows.push({ date, videoId, impressions, ctr: ctrOf(record[columns.video_thumbnail_impressions_ctr], impressions, line) });
  });
  return rows;
}
