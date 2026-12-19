import { describe, expect, it } from 'vitest';
import { convertLegacySchedulesToProgramSlots } from '../src/core/program/migrate-schedules.js';

describe('Legacy schedules to Program Planner migration', () => {
  it('converts start_* entries into program slots and skips stop entries', () => {
    const result = convertLegacySchedulesToProgramSlots([
      {
        id: 's1',
        name: 'Morning Stream',
        enabled: true,
        days: [1, 3, 5],
        time: '09:00',
        timezone: 'Europe/Berlin',
        action: 'start_streamer',
        target: 'alice',
      },
      {
        id: 's2',
        name: 'Regie Abend',
        enabled: false,
        days: [0, 6],
        time: '23:30',
        timezone: 'Europe/Berlin',
        action: 'start_queue',
      },
      {
        id: 's3',
        name: 'Nacht Stop',
        enabled: true,
        days: [1],
        time: '02:00',
        timezone: 'Europe/Berlin',
        action: 'stop',
      },
    ]);

    expect(result.skippedIds).toEqual(['s3']);
    expect(result.slots).toHaveLength(2);
    expect(result.slots[0]).toMatchObject({
      name: 'Morning Stream',
      enabled: true,
      days: ['mon', 'wed', 'fri'],
      start_time: '09:00',
      end_time: '10:00',
      source_type: 'streamer',
      source_target: 'alice',
    });
    expect(result.slots[1]).toMatchObject({
      name: 'Regie Abend',
      enabled: false,
      days: ['sun', 'sat'],
      start_time: '23:30',
      end_time: '00:30',
      source_type: 'queue',
      source_target: '__regie__',
    });
  });
});
