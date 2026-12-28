import { describe, expect, it } from 'vitest';

import { publicFilter, visibleMemberIds, type VisibilityGroup } from './signage-visibility';

const all = (visible: boolean): VisibilityGroup => ({ is_all: true, visible, slides: [], telops: [] });
const group = (visible: boolean, slides: number[], telops: number[] = []): VisibilityGroup => ({
  is_all: false,
  visible,
  slides,
  telops,
});
const quake = (slides: number[], visible = false): VisibilityGroup => ({ is_quake: true, visible, slides, telops: [] });

describe('visibleMemberIds (slides)', () => {
  const enabled = [1, 2, 3, 4];

  it('「すべて」が表示中なら有効なスライドを全部返す', () => {
    expect(visibleMemberIds(enabled, [all(true), group(false, [1])], 'slides')).toEqual([1, 2, 3, 4]);
  });

  it('「すべて」が非表示なら表示中の通常のグループの所属だけを返す', () => {
    expect(visibleMemberIds(enabled, [all(false), group(true, [2, 3]), group(false, [4])], 'slides')).toEqual([2, 3]);
  });

  it('表示中のグループに属さないスライドは出ない', () => {
    expect(visibleMemberIds(enabled, [all(false), group(true, [1])], 'slides')).toEqual([1]);
    expect(visibleMemberIds(enabled, [all(false)], 'slides')).toEqual([]);
  });

  it('表示中と非表示の両方に属するスライドは出続ける', () => {
    expect(visibleMemberIds(enabled, [all(false), group(true, [2]), group(false, [2])], 'slides')).toEqual([2]);
  });

  it('無効なスライドは所属があっても出ない', () => {
    expect(visibleMemberIds([1, 3], [all(false), group(true, [1, 2])], 'slides')).toEqual([1]);
  });

  it('有効なスライドの並びを保つ', () => {
    expect(visibleMemberIds([4, 1, 3], [all(false), group(true, [1, 3, 4])], 'slides')).toEqual([4, 1, 3]);
  });

  it('「すべて」の所属は参照しない', () => {
    expect(visibleMemberIds(enabled, [{ is_all: true, visible: false, slides: [1], telops: [] }], 'slides')).toEqual([]);
  });

  it('緊急地震速報のグループの所属は、「すべて」が表示中でも除く', () => {
    expect(visibleMemberIds(enabled, [all(true), quake([2])], 'slides')).toEqual([1, 3, 4]);
    expect(visibleMemberIds(enabled, [all(true), quake([2], true)], 'slides')).toEqual([1, 3, 4]);
  });

  it('緊急地震速報のグループは通常のグループの所属としても数えず、他のグループの所属からも除く', () => {
    expect(visibleMemberIds(enabled, [all(false), quake([1, 2], true), group(true, [2, 3])], 'slides')).toEqual([3]);
  });
});

describe('visibleMemberIds (telops)', () => {
  const enabled = [1, 2, 3];

  it('「すべて」が表示中なら有効なテロップを全部返す', () => {
    expect(visibleMemberIds(enabled, [all(true)], 'telops')).toEqual([1, 2, 3]);
  });

  it('「すべて」が非表示なら表示中の通常グループの所属だけを、元の並びで返す', () => {
    const groups = [all(false), group(true, [], [3, 1]), group(false, [], [2])];
    expect(visibleMemberIds(enabled, groups, 'telops')).toEqual([1, 3]);
  });

  it('未所属・非表示グループのみ所属は出ない', () => {
    expect(visibleMemberIds(enabled, [all(false), group(false, [], [1])], 'telops')).toEqual([]);
  });

  it('スライドの所属はテロップの判定に影響しない', () => {
    expect(visibleMemberIds(enabled, [all(false), group(true, [1], [])], 'telops')).toEqual([]);
  });
});

describe('publicFilter', () => {
  const groups = [all(true), { is_quake: true, visible: true, slides: [2], telops: [2] }];
  const reader = {
    find: async ({ collection }: { collection: string }) => ({
      docs: collection === 'signage_groups' ? groups : [{ id: 1 }, { id: 2 }, { id: 3 }],
    }),
  } as never;

  it('緊急地震速報のグループの所属は、スライドもテロップも読ませない', async () => {
    expect(await publicFilter(reader, 'signage_slides')).toEqual({ id: { in: [1, 3] } });
    expect(await publicFilter(reader, 'telops')).toEqual({ id: { in: [1, 3] } });
  });
});
