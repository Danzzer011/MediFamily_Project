import { describe, expect, it, jest } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import DemoDataNotice from './DemoDataNotice';

jest.mock('../theme', () => ({ useThemeColors: () => ({ notice: '#eee', onNotice: '#111' }) }));

const views = join(__dirname, '..', 'views');
const screens = readdirSync(views, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.tsx'));

describe('DemoDataNotice', () => {
  it('shows in demo mode and is absent in Supabase mode', () => {
    expect(DemoDataNotice({ dataSource: 'demo' })).not.toBeNull();
    expect(DemoDataNotice({ dataSource: 'supabase' })).toBeNull();
  });

  it('is given the configured data source by every screen that uses it', () => {
    const uses = screens.flatMap((name) => (readFileSync(join(views, name), 'utf8').match(/<DemoDataNotice[^>]*>/g) ?? []).map((tag) => ({ name, tag })));
    expect(uses.length).toBeGreaterThanOrEqual(9);
    expect(uses.filter((use) => !use.tag.includes('dataSource={DATA_SOURCE}'))).toEqual([]);
  });
});
