import { describe, expect, it } from 'vitest';
import { renderCsv } from '../../../backend/src/server/study-report.js';
import { processedKey } from './handler.js';

describe('study plan export', () => {
  it('maps only unprocessed report keys to CSV keys', () => {
    const ids = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff/11111111-2222-4777-8000-ffffffffffff';
    expect(processedKey('reports/' + ids + '.json')).toBe('processed/' + ids + '.csv');
    expect(processedKey('processed/' + ids + '.csv')).toBeNull();
    expect(processedKey('reports/../' + ids + '.json')).toBeNull();
  });

  it('escapes delimiters and neutralizes spreadsheet formulas in user text', () => {
    const csv = renderCsv({
      createdAt: '2026-12-08',
      tasks: [{
        id: 'one', title: '=1+1', subject: 'Read "Scope", part 2',
        dueDate: '', completed: false, createdAt: '2026-12-08',
      }],
    });
    expect(csv).toBe('Task,Subject,Due date,Status\r\n"\'=1+1","Read ""Scope"", part 2","","To do"\r\n');
  });
});
