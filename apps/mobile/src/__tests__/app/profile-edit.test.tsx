import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { MasterListsResponse, MyProfile } from '@matrimony/shared';
import {
  mockGetMasterLists,
  mockGetMyProfile,
  mockUpdateProfile,
  resetScreenMocks,
} from '../../testing/screen-mocks';
// Imported after the mocks above: the helper registers them, and this pulls the
// screen in behind it.
import ProfileEditScreen from '../../app/profile-edit';

// Rendering the full edit form pulls the expo-router graph on a cold run, as the
// other screen tests note.
jest.setTimeout(20_000);

const LISTS: MasterListsResponse['lists'] = [
  {
    key: 'RELIGION',
    label: 'Religion',
    is_sensitive: false,
    values: [
      { id: 'r1', value: 'Hindu', group: null },
      { id: 'r2', value: 'Muslim - Sunni', group: null },
    ],
  },
  {
    key: 'COMMUNITY',
    label: 'Community',
    is_sensitive: true,
    values: [
      { id: 'h1', value: 'Brahmin - Iyer', group: 'Hindu' },
      { id: 'm1', value: 'Muslim - Ansari', group: 'Muslim - Sunni' },
      { id: 's1', value: 'Vokkaliga', group: 'Other Sub Cast' },
    ],
  },
];

const PROFILE: MyProfile = {
  profile_id: 'p1',
  networth_category: 'TWO_CR_TO_FIVE_CR',
  first_name: 'Aarti',
  last_name: 'Rao',
  gender: 'FEMALE',
  date_of_birth: '1994-06-15',
  time_of_birth: null,
  place_of_birth: null,
  height_cm: null,
  marital_status: null,
  religion: null,
  sub_caste: null,
  community: null,
  mother_tongue: null,
  swagotra: null,
  maternal_gothra: null,
  rashi: null,
  nakshatra: null,
  gan: null,
  manglik_status: null,
  education: null,
  profession: null,
  company: null,
  annual_income: null,
  work_location: null,
  fathers_occupation: null,
  mothers_occupation: null,
  siblings: null,
  family_location: null,
  family_description: null,
  food_preference: null,
  smoking: null,
  drinking: null,
  employed_in: null,
  about_me: null,
  weight_kg: null,
  physical_status: null,
  languages_known: [],
  hobbies: [],
  favourite_music: [],
  sports: [],
  favourite_food: [],
  family_value: null,
  family_type: null,
  family_status: null,
  native_place: null,
  brothers_count: null,
  brothers_married_count: null,
  sisters_count: null,
  sisters_married_count: null,
  country: null,
  state: null,
  district: null,
  city: null,
  status: 'DRAFT',
  rejection_reason: null,
  visibility: 'ACTIVE',
  photos: [],
};

/**
 * The Community picker drives two stored fields. It shows the religion-scoped
 * sub-caste list as `community_id`, and it mirrors the label into `sub_caste`
 * for partner-preference matching. These render the real screen and read the
 * PATCH it sends, because a unit test of the option helper cannot show that the
 * picker's change handler writes both fields.
 */
describe('ProfileEditScreen Community picker', () => {
  beforeEach(resetScreenMocks);

  async function open(overrides: Partial<MyProfile>): Promise<void> {
    const profile = { ...PROFILE, ...overrides };
    mockGetMyProfile.mockResolvedValueOnce(profile);
    mockGetMasterLists.mockResolvedValueOnce({ lists: LISTS });
    mockUpdateProfile.mockResolvedValueOnce(profile);

    await render(<ProfileEditScreen />);
    await screen.findByRole('button', { name: 'Save changes' });
  }

  async function choose(field: string, option: string): Promise<void> {
    await fireEvent.press(screen.getByRole('button', { name: field }));
    await fireEvent.press(await screen.findByText(option));
  }

  it('sets both community_id and sub_caste when a Community value is picked', async () => {
    await open({ religion: 'Hindu' });

    await choose('Community', 'Brahmin - Iyer');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(mockUpdateProfile).toHaveBeenCalledWith(
        { sub_caste: 'Brahmin - Iyer', community_id: 'h1' },
        'access-token',
      ),
    );
  });

  it('clears both fields when a religion change makes the chosen value no longer fit', async () => {
    await open({
      religion: 'Muslim - Sunni',
      sub_caste: 'Muslim - Ansari',
      community: 'Muslim - Ansari',
    });

    // Muslim - Ansari belongs to Muslim - Sunni; choosing Hindu removes it from
    // the Community options, so the screen must drop the old id and label.
    await choose('Religion', 'Hindu');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(mockUpdateProfile).toHaveBeenCalledWith(
        { religion: 'Hindu', sub_caste: null, community_id: null },
        'access-token',
      ),
    );
  });
});
