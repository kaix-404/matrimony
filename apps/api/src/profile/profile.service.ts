import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BadMasterListValueError, MasterDataService } from '../master-data/master-data.service';
import { StorageService } from '../storage/s3.service';
import {
  Gender,
  MaritalStatus,
  PrismaClient,
  ProfileStatus,
  ProfileVisibility,
} from '../prisma/prisma-client';
import type {
  CreateProfileInput,
  MyProfile,
  ProfileCompleteness,
  ProfileInterests,
  UpdateInterestsInput,
  UpdateProfileInput,
} from '@matrimony/shared';

/**
 * Profile creation and editing — spec sections 8, 9 and 12.
 *
 * WHAT THIS SERVICE REFUSES TO DO
 * ------------------------------
 * It never writes `User.networthCategory`. The contract has no field for it and
 * neither does the code below, so the B1 rule cannot be broken from the profile
 * screen even by a client that wanted to. The category is set once at
 * registration and is moved only by an audited admin action (section 25).
 *
 * WHY PATCH AND NOT PUT
 * --------------------
 * Section 8 is progressive: a user saves what they have and returns later. A PUT
 * would require the client to send every field on every save, so a form that has
 * not yet reached the income step would clear the income the user entered last
 * visit. Every write here is therefore a partial update built from the keys the
 * caller actually sent — `undefined` never appears in the Prisma data, so
 * absent means "untouched" and an explicit `null` means "clear".
 */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly masterData: MasterDataService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Creates the caller's profile.
   *
   * Rejects an existing profile with 409 rather than updating it, so a client
   * bug that calls create twice surfaces as an error rather than silently
   * overwriting data with whatever the second call happened to carry.
   */
  async create(userId: string, input: CreateProfileInput): Promise<MyProfile> {
    await this.assertEditable(userId);

    const existing = await this.prisma.profile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Profile already exists');
    }

    const resolved = await this.resolveMasterLists(input);
    const community = await this.communityFields(input, resolved, null);

    await this.prisma.profile.create({
      data: {
        userId,
        firstName: input.first_name,
        lastName: input.last_name ?? null,
        gender: input.gender as Gender,
        // The column is a DATE. Built as UTC so the stored value is the
        // calendar date the user typed: reading it back in a negative-offset
        // zone would otherwise shift a day earlier and display the wrong age.
        dateOfBirth: new Date(`${input.date_of_birth}T00:00:00.000Z`),
        timeOfBirth: input.time_of_birth ?? null,
        placeOfBirth: input.place_of_birth ?? null,
        heightCm: input.height_cm ?? null,
        maritalStatus: (input.marital_status ?? null) as MaritalStatus | null,

        religion: input.religion ?? null,
        subCaste: community.subCaste,
        communityId: community.communityId,
        motherTongue: input.mother_tongue ?? null,
        swagotra: input.swagotra ?? null,
        maternalGothra: input.maternal_gothra ?? null,
        rashi: input.rashi ?? null,
        nakshatra: input.nakshatra ?? null,
        gan: input.gan ?? null,
        manglikStatus: input.manglik_status ?? null,

        educationId: resolved.educationId ?? null,
        professionId: resolved.professionId ?? null,
        company: input.company ?? null,
        annualIncome: input.annual_income ?? null,
        workLocation: input.work_location ?? null,

        fathersOccupation: input.fathers_occupation ?? null,
        mothersOccupation: input.mothers_occupation ?? null,
        siblings: input.siblings ?? null,
        familyLocation: input.family_location ?? null,
        familyDescription: input.family_description ?? null,

        foodPreference: input.food_preference ?? null,
        smoking: input.smoking ?? null,
        drinking: input.drinking ?? null,
        aboutMe: input.about_me ?? null,

        // Point 4 of the client's feedback. Arrays default to empty rather than
        // null: the contract promises a list, and Prisma types it as one.
        weightKg: input.weight_kg ?? null,
        physicalStatus: input.physical_status ?? null,
        languagesKnown: input.languages_known ?? [],
        hobbies: input.hobbies ?? [],
        favouriteMusic: input.favourite_music ?? [],
        sports: input.sports ?? [],
        favouriteFood: input.favourite_food ?? [],
        employedIn: input.employed_in ?? null,
        familyValue: input.family_value ?? null,
        familyType: input.family_type ?? null,
        familyStatus: input.family_status ?? null,
        nativePlace: input.native_place ?? null,
        brothersCount: input.brothers_count ?? null,
        brothersMarriedCount: input.brothers_married_count ?? null,
        sistersCount: input.sisters_count ?? null,
        sistersMarriedCount: input.sisters_married_count ?? null,

        country: input.country ?? null,
        state: input.state ?? null,
        district: input.district ?? null,
        city: input.city ?? null,

        // DRAFT until the user submits for review. Section 26 makes only
        // APPROVED profiles discoverable, so a half-finished form is never
        // visible to anyone.
        status: ProfileStatus.DRAFT,
        visibility: ProfileVisibility.ACTIVE,
      },
    });

    return this.myProfile(userId);
  }

  /**
   * Section 26: the member puts their finished profile forward for review.
   *
   * Nothing moves a profile out of DRAFT on its own — editing one puts it back
   * to DRAFT, deliberately, because a moderator who approved an earlier version
   * has not approved this one. So this is the only way a profile can ever become
   * discoverable, and without it every profile stays DRAFT forever.
   *
   * Two refusals, for different reasons. Submitting while already under review is
   * not an error the member caused by pressing twice, so it returns the profile
   * unchanged rather than a 409. Submitting a profile a moderator has suspended is
   * refused outright: a suspension is not a draft the member can resubmit their
   * way out of.
   *
   * Resubmitting after a rejection is allowed and clears the reason — the member
   * is expected to have changed what was wrong.
   */
  async submitForReview(userId: string): Promise<MyProfile> {
    await this.assertEditable(userId);
    const profile = await this.requireProfile(userId);

    if (profile.status === ProfileStatus.SUSPENDED) {
      throw new ForbiddenException('A suspended profile cannot be submitted for review');
    }
    if (
      profile.status === ProfileStatus.APPROVED ||
      profile.status === ProfileStatus.PENDING_REVIEW
    ) {
      return this.myProfile(userId);
    }

    await this.prisma.profile.update({
      where: { userId },
      data: {
        status: ProfileStatus.PENDING_REVIEW,
        rejectedAt: null,
        rejectionReason: null,
      },
    });

    return this.myProfile(userId);
  }

  /**
   * Applies a partial update.
   *
   * `data` is assembled from the keys the caller sent, so an absent key is never
   * written as `null`. That is the whole point of the endpoint: without it a
   * partial save would erase everything the user did not resend.
   */
  async update(userId: string, input: UpdateProfileInput): Promise<MyProfile> {
    const current = await this.requireProfile(userId);
    await this.assertEditable(userId);

    const resolved = await this.resolveMasterLists(input);
    const data: Record<string, unknown> = {};

    const set = <K extends string>(column: K, value: unknown): void => {
      if (value !== undefined) data[column] = value;
    };

    set('firstName', input.first_name);
    set('lastName', input.last_name);
    if (input.gender !== undefined) data['gender'] = input.gender as Gender;
    if (input.date_of_birth !== undefined) {
      data['dateOfBirth'] = new Date(`${input.date_of_birth}T00:00:00.000Z`);
    }
    set('timeOfBirth', input.time_of_birth);
    set('placeOfBirth', input.place_of_birth);
    set('heightCm', input.height_cm);
    if (input.marital_status !== undefined) {
      data['maritalStatus'] = input.marital_status as MaritalStatus | null;
    }

    set('religion', input.religion);
    // `community_id` and `sub_caste` are two views of one choice: the profile
    // picker stores both, biodata import sends the id, and the admin can send
    // the label. Writing either one derives the other, so a save can never
    // leave them disagreeing. A save that changes only the religion re-checks
    // the stored community the same way: kept when it fits the new religion,
    // cleared when it does not.
    if (input.community_id !== undefined || input.sub_caste !== undefined) {
      const community = await this.communityFields(input, resolved, current);
      data['communityId'] = community.communityId;
      data['subCaste'] = community.subCaste;
    } else if (input.religion !== undefined) {
      const community = await this.communityFields({ religion: input.religion }, resolved, current);
      data['communityId'] = community.communityId;
      data['subCaste'] = community.subCaste;
    }
    set('motherTongue', input.mother_tongue);
    set('swagotra', input.swagotra);
    set('maternalGothra', input.maternal_gothra);
    set('rashi', input.rashi);
    set('nakshatra', input.nakshatra);
    set('gan', input.gan);
    set('manglikStatus', input.manglik_status);

    set('educationId', resolved.educationId);
    set('professionId', resolved.professionId);
    set('company', input.company);
    set('annualIncome', input.annual_income);
    set('workLocation', input.work_location);

    set('fathersOccupation', input.fathers_occupation);
    set('mothersOccupation', input.mothers_occupation);
    set('siblings', input.siblings);
    set('familyLocation', input.family_location);
    set('familyDescription', input.family_description);

    set('foodPreference', input.food_preference);
    set('smoking', input.smoking);
    set('drinking', input.drinking);
    set('aboutMe', input.about_me);

    set('weightKg', input.weight_kg);
    set('physicalStatus', input.physical_status);
    // An empty array is a real instruction ("I cleared this list"), so these are
    // written whenever the key is present, unlike the scalars where `null` is
    // the explicit clear.
    set('languagesKnown', input.languages_known);
    set('hobbies', input.hobbies);
    set('favouriteMusic', input.favourite_music);
    set('sports', input.sports);
    set('favouriteFood', input.favourite_food);
    set('employedIn', input.employed_in);
    set('familyValue', input.family_value);
    set('familyType', input.family_type);
    set('familyStatus', input.family_status);
    set('nativePlace', input.native_place);
    set('brothersCount', input.brothers_count);
    set('brothersMarriedCount', input.brothers_married_count);
    set('sistersCount', input.sisters_count);
    set('sistersMarriedCount', input.sisters_married_count);

    set('country', input.country);
    set('state', input.state);
    set('district', input.district);
    set('city', input.city);

    // Resolving a master-list id to null clears the column, but a client that
    // sent no such key must leave it alone. `set` above distinguishes the two
    // because resolution returns undefined for an absent key.
    if (Object.keys(data).length === 0) {
      // The schema rejects an empty patch, so reaching this means the payload
      // held only master-list keys that resolved to nothing — a client bug worth
      // surfacing rather than a silent no-op.
      throw new BadRequestException('Nothing to update');
    }

    // Editing a profile that is already under review or approved invalidates the
    // review, so it goes back to DRAFT. A moderator who approved a profile has
    // not approved a later edit, and section 26 makes approval about the profile
    // as it stands.
    //
    // A suspension is not a review, though, and an edit must not lift it. Doing
    // so would leave a suspended member one save away from DRAFT — where submit
    // accepts them again — which is a suspension that a form field can undo.
    if (current.status !== ProfileStatus.SUSPENDED) {
      data['status'] = ProfileStatus.DRAFT;
      data['rejectedAt'] = null;
      data['rejectionReason'] = null;
    }

    await this.prisma.profile.update({ where: { userId }, data });

    return this.myProfile(userId);
  }

  /** The caller's own profile, with their photos. */
  async myProfile(userId: string): Promise<MyProfile> {
    const row = await this.load(userId);
    return this.toContract(row, await this.ownPhotos(row.id));
  }

  /**
   * Reports what section 8 still needs.
   *
   * Computed here rather than in the app because the definition of "complete"
   * is a product decision that will be revisited; the client asked for a
   * checklist. Deriving it in two places is how an app ends up inviting a user
   * to fill a field that is already stored.
   */
  async completeness(userId: string): Promise<ProfileCompleteness> {
    const row = await this.requireProfile(userId);
    const missing: string[] = [];

    // Only the columns the product cannot function without. Deliberately not
    // `about_me` or family fields: the client has not said those are mandatory,
    // and marking a profile incomplete for a missing bio would block discovery
    // for a user the business considers ready.
    if (!row.firstName) missing.push('first_name');
    if (!row.gender) missing.push('gender');
    if (!row.dateOfBirth) missing.push('date_of_birth');

    return { is_complete: missing.length === 0, missing_fields: missing };
  }

  /** Pauses or resumes the caller's own visibility (section 12). */
  async setVisibility(userId: string, visibility: ProfileVisibility): Promise<MyProfile> {
    await this.requireProfile(userId);
    await this.assertEditable(userId);
    await this.prisma.profile.update({ where: { userId }, data: { visibility } });
    return this.myProfile(userId);
  }

  /**
   * The caller's curated interests plus the catalogue (AI recommendations,
   * client answer 1).
   *
   * The catalogue is returned alongside the selection so the picker needs one
   * request and cannot render a choice the server would reject.
   */
  async interests(userId: string): Promise<ProfileInterests> {
    const profile = await this.requireProfile(userId);

    const [available, selected] = await Promise.all([
      this.prisma.interest.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        select: { key: true, label: true, sortOrder: true },
      }),
      this.prisma.profileInterest.findMany({
        where: { profileId: profile.id },
        select: { interestKey: true },
      }),
    ]);

    return {
      selected: selected.map((r) => r.interestKey),
      available: available.map((i) => ({ key: i.key, label: i.label, sort_order: i.sortOrder })),
    };
  }

  /**
   * Replaces the caller's interest selection.
   *
   * Whole-set replacement, like the net-worth visibility lists: the picker
   * submits the complete selection, and an empty array is a deliberate "none"
   * that a delta could not express. Membership is validated against the active
   * catalogue here because the contract cannot enumerate keys without turning
   * every new interest into a client release.
   */
  async setInterests(userId: string, input: UpdateInterestsInput): Promise<ProfileInterests> {
    const profile = await this.requireProfile(userId);
    await this.assertEditable(userId);

    const keys = [...new Set(input.interests)];
    await this.assertInterestsExist(keys);

    await this.prisma.$transaction(async (tx) => {
      await tx.profileInterest.deleteMany({ where: { profileId: profile.id } });
      if (keys.length > 0) {
        await tx.profileInterest.createMany({
          data: keys.map((interestKey) => ({ profileId: profile.id, interestKey })),
        });
      }
    });

    return this.interests(userId);
  }

  /**
   * Rejects a key that is not an active interest.
   *
   * Same role as `VisibilityPreferenceService.assertBandsExist`: the contract
   * checks shape, the database checks membership, and without this an unknown
   * key would surface as a raw foreign-key violation rather than a 400 naming
   * the field.
   */
  private async assertInterestsExist(keys: string[]): Promise<void> {
    if (keys.length === 0) return;

    const found = await this.prisma.interest.findMany({
      where: { key: { in: keys }, isActive: true },
      select: { key: true },
    });
    const missing = keys.filter((k) => !found.some((f) => f.key === k));

    if (missing.length > 0) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: [
          { field: 'interests', messages: [`unknown or inactive interest: ${missing.join(', ')}`] },
        ],
      });
    }
  }

  /**
   * Whether the user's status permits editing.
   *
   * Kept separate from `requireProfile` because a suspended user should still be
   * able to *read* their profile, and a read endpoint that shares this check
   * would hide data the user is entitled to see.
   */
  private async assertEditable(userId: string): Promise<void> {
    const user = await this.userStatus(userId);
    const status = user.deletedAt ? 'DELETED' : user.status;
    if (status === 'DELETED' || status === 'SUSPENDED') {
      throw new ConflictException(`Account is ${status.toLowerCase()}; profile cannot be edited`);
    }
  }

  /**
   * Derives the matching `community_id` and `sub_caste` pair from a save.
   *
   * `community_id` wins as the structured source: its resolved label replaces
   * whatever `sub_caste` text the caller sent, and an explicit null clears both.
   * When only `sub_caste` arrives, a matching active COMMUNITY value supplies
   * the id so partner-preference matching by `sub_caste` and display by
   * community cannot drift apart. An unmatched label keeps the text but clears
   * the id, because no picker row can represent it.
   */
  private async communityFields(
    input: {
      religion?: string | null;
      sub_caste?: string | null;
      community_id?: string | null;
    },
    resolved: { communityId?: string; communityValue?: string },
    current: {
      religion: string | null;
      communityId?: string | null;
      subCaste?: string | null;
    } | null,
  ): Promise<{ communityId: string | null; subCaste: string | null }> {
    if (input.community_id !== undefined) {
      if (input.community_id === null) return { communityId: null, subCaste: null };
      return {
        communityId: resolved.communityId ?? null,
        subCaste: resolved.communityValue ?? null,
      };
    }
    if (input.sub_caste !== undefined) {
      const label = (input.sub_caste ?? '').trim();
      if (label === '') return { communityId: null, subCaste: null };
      const religion =
        input.religion !== undefined ? (input.religion ?? '') : (current?.religion ?? '');
      const match = await this.masterData.findCommunityValue(label, religion);
      return match
        ? { communityId: match.id, subCaste: match.value }
        : { communityId: null, subCaste: label };
    }
    // Only the religion arrived: keep the stored community when it still fits
    // the new religion, and clear both when it does not, so the id and the
    // label cannot stay paired with the wrong faith.
    if (input.religion !== undefined) {
      const fit = await this.masterData.resolveCommunityForReligion(
        { id: current?.communityId ?? null, label: current?.subCaste ?? null },
        input.religion,
      );
      return fit
        ? { communityId: fit.id, subCaste: fit.value }
        : { communityId: null, subCaste: null };
    }
    return { communityId: null, subCaste: null };
  }

  private async resolveMasterLists(input: {
    education_id?: string | null;
    profession_id?: string | null;
    community_id?: string | null;
  }): Promise<{
    educationId?: string;
    educationValue?: string;
    professionId?: string;
    professionValue?: string;
    communityId?: string;
    communityValue?: string;
  }> {
    try {
      return await this.masterData.resolveForProfile(input);
    } catch (error) {
      if (error instanceof BadMasterListValueError) {
        throw new BadRequestException({
          message: 'Validation failed',
          errors: [{ field: error.field, messages: ['unknown or inactive value'] }],
        });
      }
      throw error;
    }
  }

  private async requireProfile(userId: string) {
    const row = await this.prisma.profile.findUnique({ where: { userId } });
    if (!row) {
      throw new NotFoundException('Profile not found');
    }
    return row;
  }

  /** The caller's user status, for callers that need the raw record. */
  private async userStatus(userId: string): Promise<{ status: string; deletedAt: Date | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, deletedAt: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  /**
   * The caller's photos, newest order by sort.
   *
   * Public because the photo endpoints need it too: after a delete or a
   * "set primary" the app is handed the same list the profile view renders, so
   * one projection serves both and the two cannot disagree.
   */
  async ownPhotos(profileId: string): Promise<MyProfile['photos']> {
    const photos = await this.prisma.profilePhoto.findMany({
      where: { profileId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        objectKey: true,
        mimeType: true,
        byteSize: true,
        widthPx: true,
        heightPx: true,
        photoType: true,
        isPrimary: true,
        sortOrder: true,
        status: true,
        rejectionReason: true,
        createdAt: true,
      },
    });

    return Promise.all(
      photos.map(async (photo) => ({
        photo_id: photo.id,
        object_key: photo.objectKey,
        mime_type: photo.mimeType,
        byte_size: photo.byteSize,
        width_px: photo.widthPx,
        height_px: photo.heightPx,
        photo_type: photo.photoType,
        is_primary: photo.isPrimary,
        sort_order: photo.sortOrder,
        status: photo.status,
        rejection_reason: photo.rejectionReason,
        // Minted per request. A signed URL embedded in the payload would be
        // cached by the app and outlive its own expiry.
        preview_url: await this.storage.presignDownload(photo.objectKey).catch(() => null),
        created_at: photo.createdAt.toISOString(),
      })),
    );
  }

  private async load(userId: string) {
    const row = await this.prisma.profile.findUnique({
      where: { userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        gender: true,
        dateOfBirth: true,
        timeOfBirth: true,
        placeOfBirth: true,
        heightCm: true,
        maritalStatus: true,
        religion: true,
        subCaste: true,
        communityValue: { select: { value: true } },
        motherTongue: true,
        swagotra: true,
        maternalGothra: true,
        rashi: true,
        nakshatra: true,
        gan: true,
        manglikStatus: true,
        educationValue: { select: { value: true } },
        professionValue: { select: { value: true } },
        company: true,
        annualIncome: true,
        workLocation: true,
        fathersOccupation: true,
        mothersOccupation: true,
        siblings: true,
        familyLocation: true,
        familyDescription: true,
        foodPreference: true,
        smoking: true,
        drinking: true,
        aboutMe: true,
        weightKg: true,
        physicalStatus: true,
        languagesKnown: true,
        hobbies: true,
        favouriteMusic: true,
        sports: true,
        favouriteFood: true,
        employedIn: true,
        familyValue: true,
        familyType: true,
        familyStatus: true,
        nativePlace: true,
        brothersCount: true,
        brothersMarriedCount: true,
        sistersCount: true,
        sistersMarriedCount: true,
        country: true,
        state: true,
        district: true,
        city: true,
        status: true,
        rejectionReason: true,
        visibility: true,
        user: { select: { networthCategory: true } },
      },
    });

    if (!row) {
      throw new NotFoundException('Profile not found');
    }
    return row;
  }

  private toContract(
    row: Awaited<ReturnType<ProfileService['load']>>,
    photos: MyProfile['photos'],
  ): MyProfile {
    return {
      profile_id: row.id,
      networth_category: row.user.networthCategory,
      first_name: row.firstName,
      last_name: row.lastName,
      gender: row.gender,
      // Rendered as the calendar date, not a shifted local date.
      date_of_birth: row.dateOfBirth.toISOString().slice(0, 10),
      time_of_birth: row.timeOfBirth,
      place_of_birth: row.placeOfBirth,
      height_cm: row.heightCm,
      marital_status: row.maritalStatus,
      religion: row.religion,
      sub_caste: row.subCaste,
      community: row.communityValue?.value ?? null,
      mother_tongue: row.motherTongue,
      swagotra: row.swagotra,
      maternal_gothra: row.maternalGothra,
      rashi: row.rashi,
      nakshatra: row.nakshatra,
      gan: row.gan,
      manglik_status: row.manglikStatus,
      education: row.educationValue?.value ?? null,
      profession: row.professionValue?.value ?? null,
      company: row.company,
      annual_income: row.annualIncome,
      work_location: row.workLocation,
      fathers_occupation: row.fathersOccupation,
      mothers_occupation: row.mothersOccupation,
      siblings: row.siblings,
      family_location: row.familyLocation,
      family_description: row.familyDescription,
      food_preference: row.foodPreference,
      smoking: row.smoking,
      drinking: row.drinking,
      about_me: row.aboutMe,
      weight_kg: row.weightKg,
      physical_status: row.physicalStatus as MyProfile['physical_status'],
      languages_known: row.languagesKnown ?? [],
      hobbies: row.hobbies ?? [],
      favourite_music: row.favouriteMusic ?? [],
      sports: row.sports ?? [],
      favourite_food: row.favouriteFood ?? [],
      employed_in: row.employedIn,
      family_value: row.familyValue as MyProfile['family_value'],
      family_type: row.familyType as MyProfile['family_type'],
      family_status: row.familyStatus as MyProfile['family_status'],
      native_place: row.nativePlace,
      brothers_count: row.brothersCount,
      brothers_married_count: row.brothersMarriedCount,
      sisters_count: row.sistersCount,
      sisters_married_count: row.sistersMarriedCount,
      country: row.country,
      state: row.state,
      district: row.district,
      city: row.city,
      status: row.status,
      rejection_reason: row.rejectionReason,
      visibility: row.visibility,
      photos,
    };
  }
}
