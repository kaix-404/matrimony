import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import type { MyProfile, NetWorthCategoryOption, ProfileCompleteness } from '@matrimony/shared';
import { PrimaryButton } from '../components/PrimaryButton';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { Screen } from '../components/Screen';
import { apiClient } from '../lib/api-client';
import { ApiError } from '../lib/api-errors';
import { shareProfile } from '../lib/share-profile';
import { useAuth } from '../lib/auth-context';
import { useRequireAuth } from '../lib/use-require-auth';
import { colors, radii, spacing, typography } from '../theme/tokens';

const FIELD_LABELS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  gender: 'Gender',
  date_of_birth: 'Date of birth',
  religion: 'Religion',
  mother_tongue: 'Mother tongue',
  education: 'Education',
  profession: 'Profession',
  city: 'City',
};

function label(field: string): string {
  return FIELD_LABELS[field] ?? field.replace(/_/g, ' ');
}

/**
 * The member's own profile.
 *
 * `GET /profile` returns `404` until onboarding has run, which is a normal
 * state rather than an error — the screen offers the missing step instead of a
 * retry. Refetched on focus so a value saved on another screen is reflected
 * without a manual pull.
 */
export default function ProfileScreen() {
  const { ready } = useRequireAuth();
  const { token, user, signOut } = useAuth();

  const [profile, setProfile] = useState<MyProfile | null>(null);
  const [completeness, setCompleteness] = useState<ProfileCompleteness | null>(null);
  const [bandLabel, setBandLabel] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notCreated, setNotCreated] = useState(false);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const [own, category] = await Promise.all([
        apiClient.getMyProfile(token),
        apiClient.getNetWorthCategories().catch((): NetWorthCategoryOption[] => []),
      ]);
      const done = await apiClient.getProfileCompleteness(token);
      setProfile(own);
      setCompleteness(done);
      setBandLabel(
        category.find((option) => option.key === own.networth_category)?.label ??
          own.networth_category,
      );
      setNotCreated(false);
    } catch (e) {
      // The status, not the wording: the API's 404 body reads "Profile not
      // found", which used to be shown as an error because this branch was
      // matching a message prefix the client no longer produces.
      if (e instanceof ApiError && e.status === 404) {
        setProfile(null);
        setCompleteness(null);
        setNotCreated(true);
        setError(null);
      } else {
        setError(e instanceof Error ? e.message : 'Could not load your profile.');
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      if (ready) void load();
    }, [ready, load]),
  );

  const setVisible = useCallback(
    async (next: boolean) => {
      if (!token || profile === null) return;
      setSavingVisibility(true);
      setError(null);
      try {
        setProfile(await apiClient.setProfileVisibility(next ? 'ACTIVE' : 'PAUSED', token));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not change visibility.');
      } finally {
        setSavingVisibility(false);
      }
    },
    [token, profile],
  );

  /**
   * Sends the profile for review (section 26).
   *
   * Everything the member writes stays private until a moderator approves it, and
   * an edit sends an approved profile back to draft, so this is the button that
   * puts them back in front of anyone at all.
   */
  const submitForReview = useCallback(async () => {
    if (!token) return;
    setSubmitting(true);
    setError(null);
    try {
      setProfile(await apiClient.submitProfileForReview(token));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not submit your profile.');
    } finally {
      setSubmitting(false);
    }
  }, [token]);

  useEffect(() => {
    if (!ready) setLoading(false);
  }, [ready]);

  if (!ready || loading) {
    return (
      <Screen title="Profile" bottomNav>
        <View style={styles.state}>
          <ActivityIndicator color={colors.primary} />
        </View>
      </Screen>
    );
  }

  if (notCreated) {
    return (
      <Screen title="Profile" subtitle="A few details are still missing." bottomNav>
        <View style={styles.card}>
          <Ionicons name="person-add-outline" size={28} color={colors.primary} />
          <Text style={styles.cardTitle}>Finish setting up your profile</Text>
          <Text style={styles.cardBody}>
            Add your name, gender and date of birth to be discoverable.
          </Text>
        </View>
        <PrimaryButton label="Add my details" onPress={() => router.push('/onboarding')} />
        <PrimaryButton
          variant="outline"
          label="Sign out"
          onPress={() => {
            void signOut().then(() => router.replace('/'));
          }}
        />
      </Screen>
    );
  }

  // District, city and state read as one place; the district is the useful
  // detail locally, so it leads.
  const location = [profile?.district, profile?.city, profile?.state]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(', ');

  return (
    <Screen title="Profile" subtitle={user?.mobile ? `+91 ${user.mobile}` : undefined} bottomNav>
      <View style={styles.card}>
        <Text style={styles.name}>
          {[profile?.first_name, profile?.last_name].filter(Boolean).join(' ')}
        </Text>
        {bandLabel ? <Text style={styles.band}>{bandLabel}</Text> : null}
        {location !== '' ? <Text style={styles.meta}>{location}</Text> : null}
        <View style={styles.metaRow}>
          <Ionicons
            name={profile?.visibility === 'ACTIVE' ? 'eye-outline' : 'eye-off-outline'}
            size={16}
            color={colors.textMuted}
          />
          <Text style={styles.meta}>
            {profile?.visibility === 'ACTIVE'
              ? 'Visible to your selected bands'
              : profile?.visibility}
          </Text>
        </View>
        <View style={styles.toggleRow}>
          <View style={styles.toggleText}>
            <Text style={styles.toggleTitle}>Visible in discovery</Text>
            <Text style={styles.meta}>Pause your profile without deleting it.</Text>
          </View>
          <ToggleSwitch
            value={profile?.visibility === 'ACTIVE'}
            onValueChange={(next) => void setVisible(next)}
            disabled={savingVisibility || profile === null}
            trackColor={{ false: colors.hairline, true: colors.primary }}
            thumbColor={colors.white}
          />
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Review</Text>
        {profile?.status === 'APPROVED' ? (
          <View style={styles.doneRow}>
            <Ionicons name="checkmark-circle" size={18} color={colors.primary} />
            <Text style={styles.meta}>Approved — members can find you.</Text>
          </View>
        ) : null}
        {profile?.status === 'PENDING_REVIEW' ? (
          <View style={styles.doneRow}>
            <Ionicons name="time-outline" size={18} color={colors.textMuted} />
            <Text style={styles.meta}>Waiting for review. You are hidden until then.</Text>
          </View>
        ) : null}
        {profile?.status === 'REJECTED' ? (
          <>
            <Text style={styles.meta}>
              Our team needs a change before your profile can go live.
            </Text>
            {profile.rejection_reason ? (
              <Text style={styles.reason}>{profile.rejection_reason}</Text>
            ) : null}
          </>
        ) : null}
        {profile?.status === 'DRAFT' ? (
          <Text style={styles.meta}>
            Nobody can see your profile yet. Submit it and our team will review it.
          </Text>
        ) : null}
        {profile?.status === 'SUSPENDED' ? (
          <Text style={styles.meta}>
            This profile is suspended. Contact support if you think that is a mistake.
          </Text>
        ) : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Profile checklist</Text>
        {completeness?.is_complete ? (
          <View style={styles.doneRow}>
            <Ionicons name="checkmark-circle" size={18} color={colors.primary} />
            <Text style={styles.meta}>Everything required is in place.</Text>
          </View>
        ) : (
          (completeness?.missing_fields ?? []).map((field) => (
            <View key={field} style={styles.missingRow}>
              <Ionicons name="ellipse-outline" size={16} color={colors.textMuted} />
              <Text style={styles.meta}>{label(field)}</Text>
            </View>
          ))
        )}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {profile !== null && (profile.status === 'DRAFT' || profile.status === 'REJECTED') ? (
        <PrimaryButton
          label={submitting ? 'Submitting…' : 'Submit for review'}
          disabled={submitting}
          onPress={() => void submitForReview()}
        />
      ) : null}

      <PrimaryButton label="Edit profile" onPress={() => router.push('/profile-edit')} />
      {/*
        Next to the profile rather than in Settings: preferences decide who
        appears in the feed, which is the same thing editing your profile is
        about, and they were two taps deep in a menu nobody opens.
      */}
      <PrimaryButton
        variant="outline"
        label="Partner preferences"
        onPress={() => router.push('/partner-preferences')}
      />
      {/*
        Sharing your own profile opens the same member route the feed uses, and
        the recipient sees the locked preview until they unlock — which is what
        section 13 asks for, and it means sharing never reveals more than the
        feed already does.
      */}
      {profile !== null ? (
        <PrimaryButton
          variant="outline"
          label="Share my profile"
          onPress={() =>
            void shareProfile({
              profileId: profile.profile_id,
              name: profile.first_name,
              own: true,
            })
          }
        />
      ) : null}
      <PrimaryButton
        variant="outline"
        label="Manage photos"
        onPress={() => router.push('/photos')}
      />
      <PrimaryButton
        variant="outline"
        label="Settings & privacy"
        onPress={() => router.push('/settings')}
      />
      <PrimaryButton
        variant="outline"
        label="Sign out"
        onPress={() => {
          void signOut().then(() => router.replace('/'));
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  state: {
    paddingVertical: spacing.xxl,
    alignItems: 'center',
  },
  card: {
    padding: spacing.lg,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    gap: spacing.sm,
  },
  cardTitle: {
    color: colors.textPrimary,
    ...typography.title,
  },
  cardBody: {
    color: colors.textMuted,
    ...typography.caption,
  },
  name: {
    color: colors.textPrimary,
    ...typography.h2,
  },
  band: {
    color: colors.primaryDeep,
    ...typography.body,
    fontWeight: '600',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingTop: spacing.xs,
  },
  toggleText: {
    flex: 1,
    gap: spacing.xs,
  },
  toggleTitle: {
    color: colors.textPrimary,
    ...typography.body,
    fontWeight: '600',
  },
  doneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  missingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  sectionTitle: {
    color: colors.textPrimary,
    ...typography.title,
    marginBottom: spacing.xs,
  },
  meta: {
    color: colors.textMuted,
    ...typography.caption,
  },
  reason: {
    color: colors.textPrimary,
    ...typography.body,
  },
  error: {
    color: colors.primary,
    ...typography.caption,
  },
});
