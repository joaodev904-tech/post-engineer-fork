import { describe, expect, it } from 'vitest';

import { findDirectReplay, type DirectSlotDeps } from '../direct-slot';

const USER = 'user-uuid-1';
const SCHEDULE_ID = '55555555-5555-4555-8555-555555555555';

type Result = { data: unknown; error: { message: string } | null };

function fakeDb(results: Record<string, Result>) {
  const filters: Array<[string, string, unknown]> = [];
  const client = {
    from(table: string) {
      const chain = {
        select: () => chain,
        eq(column: string, value: unknown) {
          filters.push([table, column, value]);
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => results[table] ?? { data: null, error: null },
      };
      return chain;
    },
  };
  return { client: client as unknown as DirectSlotDeps['supabase'], filters };
}

describe('findDirectReplay', () => {
  it('returns the slot of the caller schedule with its current status', async () => {
    const db = fakeDb({
      schedules: { data: { id: SCHEDULE_ID }, error: null },
      scheduled_posts: { data: { id: 'slot-1', slot_at: '2026-12-11T10:00:00+00:00', status: 'published' }, error: null },
    });
    expect(await findDirectReplay(db.client, USER, SCHEDULE_ID)).toEqual({
      id: 'slot-1',
      slotAt: '2026-12-11T10:00:00+00:00',
      status: 'published',
    });
    expect(db.filters).toEqual([
      ['schedules', 'id', SCHEDULE_ID],
      ['schedules', 'user_id', USER],
      ['scheduled_posts', 'schedule_id', SCHEDULE_ID],
      ['scheduled_posts', 'user_id', USER],
    ]);
  });

  it('returns null when the key was never used or its slot is not stored yet', async () => {
    expect(await findDirectReplay(fakeDb({}).client, USER, SCHEDULE_ID)).toBeNull();
    const noSlot = fakeDb({ schedules: { data: { id: SCHEDULE_ID }, error: null } });
    expect(await findDirectReplay(noSlot.client, USER, SCHEDULE_ID)).toBeNull();
  });

  it('throws when a lookup fails', async () => {
    await expect(findDirectReplay(fakeDb({ schedules: { data: null, error: { message: 'down' } } }).client, USER, SCHEDULE_ID)).rejects.toThrow(
      'direct publish replay lookup failed: down',
    );
    const slotDown = fakeDb({
      schedules: { data: { id: SCHEDULE_ID }, error: null },
      scheduled_posts: { data: null, error: { message: 'down' } },
    });
    await expect(findDirectReplay(slotDown.client, USER, SCHEDULE_ID)).rejects.toThrow('direct publish replay slot lookup failed: down');
  });
});
