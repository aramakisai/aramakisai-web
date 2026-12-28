import { describe, expect, it } from 'vitest';
import { buildOfficialSiteQrUrl } from './signage-official-qr';

describe('buildOfficialSiteQrUrl', () => {
  it('トップに公式サイト用の utm を付ける', () => {
    expect(buildOfficialSiteQrUrl('https://aramakisai.example.com')).toBe(
      'https://aramakisai.example.com/?utm_source=signage&utm_medium=qr&utm_campaign=official_site',
    );
  });
});
