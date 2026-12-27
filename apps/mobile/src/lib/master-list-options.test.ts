import type { MasterList } from '@matrimony/shared';
import {
  SHARED_SUB_CASTE_GROUP,
  communityIdForLabel,
  subCasteIdOptions,
  subCasteOptions,
} from './master-list-options';

/**
 * The Community picker uses the sub-caste list (client decision, 26 December
 * 2026): its options are religion-scoped and carry master-list ids, and a
 * profile saved with only a sub-caste label must preselect the matching row.
 */
const communityList: MasterList = {
  key: 'COMMUNITY',
  label: 'Community',
  is_sensitive: true,
  values: [
    { id: 'h1', value: 'Brahmin - Dravida', group: 'Hindu' },
    { id: 'h2', value: "Don't wish to specify", group: 'Hindu' },
    { id: 'm1', value: 'Muslim - Ansari', group: 'Muslim - Sunni' },
    { id: 's1', value: 'Brahmin - Dravida', group: SHARED_SUB_CASTE_GROUP },
    { id: 's2', value: 'Vokkaliga', group: SHARED_SUB_CASTE_GROUP },
  ],
};

describe('subCasteIdOptions for the Community picker', () => {
  it('offers nothing until a religion is chosen', () => {
    expect(subCasteIdOptions(communityList, '')).toEqual([]);
  });

  it('offers the chosen religion block plus the shared sub-caste block, as ids', () => {
    expect(subCasteIdOptions(communityList, 'Hindu')).toEqual([
      { value: 'h1', label: 'Brahmin - Dravida' },
      { value: 'h2', label: "Don't wish to specify" },
      { value: 's1', label: 'Brahmin - Dravida' },
      { value: 's2', label: 'Vokkaliga' },
    ]);
  });

  it('shows the same labels as the sub-caste picker', () => {
    const labels = (religion: string) =>
      subCasteIdOptions(communityList, religion).map((o) => o.label);
    expect(labels('Muslim - Sunni')).toEqual(
      subCasteOptions(communityList, 'Muslim - Sunni').map((o) => o.label),
    );
    expect(labels('Hindu')).toEqual(subCasteOptions(communityList, 'Hindu').map((o) => o.label));
  });
});

describe('communityIdForLabel', () => {
  it('finds the id for a saved community label', () => {
    expect(communityIdForLabel(communityList, 'Muslim - Sunni', 'Muslim - Ansari')).toBe('m1');
    expect(communityIdForLabel(communityList, 'Hindu', 'Vokkaliga')).toBe('s2');
  });

  it('prefers the own-religion row when the label also exists in the shared block', () => {
    expect(communityIdForLabel(communityList, 'Hindu', 'Brahmin - Dravida')).toBe('h1');
  });

  it('returns empty for no label, a missing religion, or a label from another religion', () => {
    expect(communityIdForLabel(communityList, 'Hindu', null)).toBe('');
    expect(communityIdForLabel(communityList, 'Hindu', '')).toBe('');
    expect(communityIdForLabel(communityList, '', 'Vokkaliga')).toBe('');
    expect(communityIdForLabel(communityList, 'Hindu', 'Muslim - Ansari')).toBe('');
  });
});
