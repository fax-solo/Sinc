import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Pressable, Share, View, type TextInput } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { toast } from '../../components/Overlays';
import { colors, radii, spacing } from '../../theme';
import {
  useAccountForm,
  useTask,
  type AccountMode,
} from '../../../features/account/useAccountForm';
import { MAX_USERNAME_LENGTH, useProfileStore } from '../../../features/profile/profileStore';
import {
  useOnboardingStore,
  type FinishOnboardingResult,
} from '../../../features/onboarding/onboardingStore';
import { confirmEmailCode, emailAvailable } from '../../../services/online/account';
import { MIN_PASSWORD_LENGTH } from '../../../services/online/accountKey';
import { useAccountStore } from '../../../services/online/accountStore';
import { syncNow } from '../../../services/online/accountSync';
import { useLibraryStore } from '../../../services/library/libraryStore';
import { RecordTouchArea, useRecordStage } from '../RecordContext';
import { StageField } from '../StageField';
import { StepScroll } from '../StepScroll';
import { BigButton, Footer, Rise, StepTitle } from '../parts';

const plain = { autoCapitalize: 'none', autoCorrect: false } as const;

/**
 * Signing up or in, before anything else is asked. A new account goes on to the
 * record; someone who comes back sees their music arrive and can start at once.
 */
export function AccountStep({
  initialMode,
  onNext,
  onFinish,
  onCelebrate,
}: {
  initialMode: AccountMode;
  onNext: () => void;
  onFinish: () => Promise<FinishOnboardingResult>;
  onCelebrate: () => void;
}) {
  const signedIn = useAccountStore((state) => state.username);
  const recoveryCode = useOnboardingStore((state) => state.recoveryCode);
  const setRecoveryCode = useOnboardingStore((state) => state.setRecoveryCode);
  const [isNew, setIsNew] = useState(false);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [mail, setMail] = useState(false);

  useEffect(() => {
    void emailAvailable().then(setMail);
  }, []);

  const form = useAccountForm({
    initialMode,
    initialName: useOnboardingStore.getState().record?.draft.username ?? '',
    mail,
    onSignedIn: (mode, code) => {
      const username = useAccountStore.getState().username ?? '';
      useOnboardingStore.getState().updateDraft({ username });
      setIsNew(mode === 'create');
      setRecoveryCode(code);
      onCelebrate();
    },
    onEmailSent: setPendingEmail,
    onEmailFailed: (message) => toast(message, 'error'),
  });

  if (recoveryCode) {
    return (
      <CodeView
        key="code"
        code={recoveryCode}
        // The email is still being sent; its own page comes next.
        busy={form.busy}
        onDone={() => {
          setRecoveryCode(null);
          // Nothing left to do here for a new account.
          if (isNew && !pendingEmail) onNext();
        }}
      />
    );
  }
  if (signedIn && pendingEmail) {
    return (
      <EmailView
        key="email"
        address={pendingEmail}
        onDone={() => {
          setPendingEmail(null);
          if (isNew) onNext();
        }}
      />
    );
  }
  if (signedIn) return <WelcomeBack key="back" onNext={onNext} onFinish={onFinish} />;
  return <AccountForm key="form" form={form} mail={mail} />;
}

/** Every view here leaves the same corner to the record. */
function StageView({
  title,
  body,
  children,
  footer,
}: {
  title: string;
  body: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  const { stage } = useRecordStage();
  const place = stage.places.account;
  return (
    <View style={{ flex: 1 }}>
      <StepScroll contentStyle={{ paddingHorizontal: spacing.lg }}>
        <RecordTouchArea
          centre={place}
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: place.diameter * 0.7,
            height: place.diameter * 0.86,
          }}
        />
        <View
          pointerEvents="none"
          style={{ minHeight: place.diameter * 0.86, paddingTop: 12, paddingBottom: spacing.md }}
        >
          <Rise>
            <StepTitle title={title} body={body} style={{ marginRight: place.diameter * 0.66 }} />
          </Rise>
        </View>
        {children}
      </StepScroll>
      <Footer>{footer}</Footer>
    </View>
  );
}

/** The record speeds up while something is on its way, and coasts afterwards. */
function useBusyRecord(busy: boolean) {
  const { turn, reduceMotion } = useRecordStage();
  useEffect(() => {
    if (!busy || reduceMotion) return;
    let stopped = false;
    turn.stopAnimation((value) => {
      if (stopped) return;
      Animated.timing(turn, {
        toValue: value + 360 * 60,
        duration: 60_000,
        easing: Easing.linear,
        useNativeDriver: true,
      }).start();
    });
    return () => {
      stopped = true;
      turn.stopAnimation();
      Animated.decay(turn, {
        velocity: 0.36,
        deceleration: 0.9975,
        useNativeDriver: true,
      }).start();
    };
  }, [busy, reduceMotion, turn]);
}

const TITLES: Record<AccountMode, string> = {
  create: 'Join\nSinc',
  signIn: 'Welcome\nback',
  forgot: 'New\npassword',
};

function AccountForm({ form, mail }: { form: ReturnType<typeof useAccountForm>; mail: boolean }) {
  const passwordRef = useRef<TextInput>(null);
  const notice = useAccountStore((state) => state.notice);
  useBusyRecord(form.busy);

  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    if (form.error) form.clearError();
  };
  const submit = () => {
    if (!form.busy && form.validate()) void form.submit();
  };
  const body = {
    create: 'Your playlists and likes, safe if you change phones.',
    signIn: 'Your music is waiting for you.',
    forgot: form.viaEmail
      ? form.askForCode
        ? 'We send a code to the email you confirmed.'
        : 'If that account has an email, the code is there now.'
      : 'Use the recovery code from when you signed up.',
  }[form.mode];

  return (
    <StageView
      title={TITLES[form.mode]}
      body={body}
      footer={
        <>
          <Problem message={form.error ?? notice} />
          <BigButton
            label={form.busy ? 'One moment…' : form.actionLabel}
            disabled={form.busy}
            onPress={submit}
          />
        </>
      }
    >
      <Rise delay={80} style={{ marginBottom: spacing.md }}>
        {form.mode === 'forgot' ? (
          <LinkButton
            icon="chevron-back"
            label="Back to sign in"
            onPress={() => form.show('signIn')}
          />
        ) : (
          <ModeSwitch mode={form.mode} onChange={form.show} />
        )}
      </Rise>
      <Rise delay={150}>
        <StageField
          label="Username"
          value={form.username}
          onChangeText={edit(form.setUsername)}
          prefix="@"
          placeholder="your_name"
          maxLength={MAX_USERNAME_LENGTH}
          autoComplete={form.mode === 'create' ? 'username-new' : 'username'}
          helper={form.mode === 'create' ? 'Letters, numbers and underscores.' : undefined}
          returnKeyType={form.askForCode ? 'done' : 'next'}
          onSubmitEditing={() => (form.askForCode ? submit() : passwordRef.current?.focus())}
          {...plain}
        />
        {form.mode === 'forgot' && !form.askForCode ? (
          <StageField
            label={form.viaEmail ? 'Code from the email' : 'Recovery code'}
            value={form.code}
            onChangeText={edit(form.setCode)}
            placeholder={form.viaEmail ? '123456' : 'ABCDE-FGHJK-…'}
            keyboardType={form.viaEmail ? 'number-pad' : 'default'}
            autoCapitalize={form.viaEmail ? 'none' : 'characters'}
            autoCorrect={false}
          />
        ) : null}
        {form.askForCode ? null : (
          <StageField
            key={form.mode}
            inputRef={passwordRef}
            label={form.mode === 'forgot' ? 'New password' : 'Password'}
            value={form.password}
            onChangeText={edit(form.setPassword)}
            helper={form.mode === 'signIn' ? undefined : passwordHelper(form.password)}
            secureTextEntry
            autoComplete={form.mode === 'signIn' ? 'current-password' : 'new-password'}
            returnKeyType="done"
            onSubmitEditing={submit}
            {...plain}
          />
        )}
        {form.mode === 'create' && mail ? (
          <StageField
            label="Email (optional)"
            value={form.email}
            onChangeText={edit(form.setEmail)}
            placeholder="you@example.com"
            helper="Only for a new password if you forget yours."
            keyboardType="email-address"
            autoComplete="email"
            returnKeyType="done"
            onSubmitEditing={submit}
            {...plain}
          />
        ) : null}
        {form.mode === 'signIn' ? (
          <LinkButton label="Forgot password?" onPress={() => form.show('forgot')} />
        ) : null}
        {form.mode === 'forgot' && mail ? (
          <LinkButton
            label={form.viaEmail ? 'Use my recovery code' : 'Send me an email instead'}
            onPress={form.switchResetWay}
          />
        ) : null}
        {form.mode === 'create' ? (
          <Text variant="small" style={{ marginLeft: 4, lineHeight: 18 }}>
            Your playlists, likes, follows, profile and settings are saved online. Downloads and
            listening history stay on this phone.
          </Text>
        ) : null}
      </Rise>
    </StageView>
  );
}

function passwordHelper(password: string): string {
  const missing = MIN_PASSWORD_LENGTH - password.length;
  if (missing <= 0) return 'Looks good.';
  if (!password) return `At least ${MIN_PASSWORD_LENGTH} characters.`;
  return `${missing} more character${missing === 1 ? '' : 's'}.`;
}

/** Sign up or sign in, with a thumb that slides between the two. */
function ModeSwitch({
  mode,
  onChange,
}: {
  mode: AccountMode;
  onChange: (mode: AccountMode) => void;
}) {
  const { reduceMotion } = useRecordStage();
  const [width, setWidth] = useState(0);
  const [slide] = useState(() => new Animated.Value(mode === 'signIn' ? 1 : 0));

  useEffect(() => {
    const toValue = mode === 'signIn' ? 1 : 0;
    if (reduceMotion) slide.setValue(toValue);
    else {
      Animated.spring(slide, {
        toValue,
        friction: 9,
        tension: 80,
        useNativeDriver: true,
      }).start();
    }
  }, [mode, reduceMotion, slide]);

  const half = Math.max(0, (width - 8) / 2);
  return (
    <View
      accessibilityRole="tablist"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={{
        height: 52,
        padding: 4,
        flexDirection: 'row',
        borderRadius: radii.full,
        backgroundColor: 'rgba(255,255,255,0.08)',
      }}
    >
      <Animated.View
        style={{
          position: 'absolute',
          left: 4,
          top: 4,
          bottom: 4,
          width: half,
          borderRadius: radii.full,
          backgroundColor: colors.text,
          transform: [
            { translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [0, half] }) },
          ],
        }}
      />
      {(['create', 'signIn'] as const).map((item) => {
        const selected = mode === item;
        return (
          <Pressable
            key={item}
            onPress={() => {
              if (!selected) onChange(item);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text
              style={{
                fontSize: 15,
                fontWeight: '800',
                color: selected ? colors.background : colors.textSecondary,
              }}
            >
              {item === 'create' ? 'Sign up' : 'Sign in'}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function LinkButton({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon?: 'chevron-back' | 'share-outline';
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        minHeight: 44,
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 4,
        opacity: pressed ? 0.55 : 1,
      })}
    >
      {icon ? <Ionicons name={icon} size={18} color={colors.accentBright} /> : null}
      <Text style={{ color: colors.accentBright, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

function Problem({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        padding: spacing.sm,
        borderRadius: radii.md,
        backgroundColor: 'rgba(255, 91, 101, 0.14)',
      }}
    >
      <Ionicons name="alert-circle-outline" size={18} color={colors.error} />
      <Text variant="small" style={{ flex: 1, color: colors.error }}>
        {message}
      </Text>
    </View>
  );
}

/** The recovery code as a concert ticket: something people know to keep. */
function CodeView({ code, busy, onDone }: { code: string; busy: boolean; onDone: () => void }) {
  const username = useAccountStore((state) => state.username);
  const lines = [code.slice(0, 11), code.slice(12)];
  return (
    <StageView
      title={'Keep\nthis safe'}
      body="Your way back in if you forget your password. It is shown only once."
      footer={<BigButton label="I saved it" icon="checkmark" disabled={busy} onPress={onDone} />}
    >
      <Rise delay={120}>
        <View style={{ borderRadius: 26, backgroundColor: colors.accent, overflow: 'hidden' }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              padding: spacing.lg,
              paddingBottom: spacing.md,
            }}
          >
            <Text style={{ fontWeight: '900', color: colors.onAccent }}>Sinc</Text>
            <Text numberOfLines={1} style={{ fontWeight: '700', color: colors.onAccent }}>
              @{username}
            </Text>
          </View>
          <View style={{ height: 24, justifyContent: 'center' }}>
            <View
              style={{
                marginHorizontal: 22,
                borderTopWidth: 2,
                borderStyle: 'dashed',
                borderColor: 'rgba(0,0,0,0.35)',
              }}
            />
            {(['left', 'right'] as const).map((side) => (
              <View
                key={side}
                style={{
                  position: 'absolute',
                  [side]: -12,
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: colors.background,
                }}
              />
            ))}
          </View>
          <View style={{ padding: spacing.lg, paddingTop: spacing.md, gap: 2 }}>
            <Text variant="small" style={{ color: colors.onAccent, fontWeight: '700' }}>
              Recovery code
            </Text>
            <Text
              selectable
              accessibilityLabel={`Recovery code ${code.split('').join(' ')}`}
              style={{
                fontSize: 29,
                lineHeight: 38,
                fontWeight: '900',
                letterSpacing: 1,
                color: colors.onAccent,
              }}
            >
              {lines.join('\n')}
            </Text>
          </View>
        </View>
      </Rise>
      <Rise delay={220} style={{ marginTop: spacing.sm }}>
        <LinkButton
          icon="share-outline"
          label="Send it to yourself or your notes"
          onPress={() => {
            void Share.share({ message: `Sinc recovery code for @${username}: ${code}` }).catch(
              () => undefined
            );
          }}
        />
      </Rise>
    </StageView>
  );
}

function EmailView({ address, onDone }: { address: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const { busy, error, setError, run } = useTask();
  useBusyRecord(busy);
  const confirm = () => {
    if (!code.trim()) {
      setError('Type the code.');
      return;
    }
    void run(async () => {
      await confirmEmailCode(code);
      toast('Email confirmed', 'success');
      onDone();
    });
  };
  return (
    <StageView
      title={'Check\nyour email'}
      body="Type the code to confirm it."
      footer={
        <>
          <Problem message={error} />
          <BigButton
            label={busy ? 'One moment…' : 'Confirm'}
            icon="checkmark"
            disabled={busy}
            onPress={confirm}
          />
        </>
      }
    >
      <Rise delay={120}>
        <StageField
          label="Code"
          value={code}
          onChangeText={(value) => {
            setCode(value);
            if (error) setError(null);
          }}
          placeholder="123456"
          helper={`Sent to ${address}. Look in spam too.`}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          maxLength={8}
          returnKeyType="done"
          onSubmitEditing={confirm}
        />
        <LinkButton label="Do this later" onPress={onDone} />
      </Rise>
    </StageView>
  );
}

const firstName = (name: string) => name.trim().split(/\s+/)[0].slice(0, 16);

/** The face and name of the account go into the draft, or finishing would clear them. */
function takeProfile(): void {
  const { username, displayName, avatarId, customAvatarUri } = useProfileStore.getState();
  useOnboardingStore.getState().updateDraft({ username, displayName, avatarId, customAvatarUri });
}

function WelcomeBack({
  onNext,
  onFinish,
}: {
  onNext: () => void;
  onFinish: () => Promise<FinishOnboardingResult>;
}) {
  const [arriving, setArriving] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const { busy, error, run } = useTask();
  const username = useAccountStore((state) => state.username);
  const notice = useAccountStore((state) => state.notice);
  const displayName = useProfileStore((state) => state.displayName);
  const playlists = useLibraryStore((state) => state.playlists.length);
  const likes = useLibraryStore((state) => state.favoriteTracks.length);
  const follows = useLibraryStore(
    (state) => state.followedArtists.length + state.followedAlbums.length
  );
  useBusyRecord(arriving);

  useEffect(() => {
    let active = true;
    // The label of the record becomes their face as soon as it arrives.
    const stop = useProfileStore.subscribe(takeProfile);
    takeProfile();
    void syncNow().finally(() => {
      if (active) setArriving(false);
    });
    return () => {
      active = false;
      stop();
    };
  }, []);

  const hasMusic = playlists + likes + follows > 0;
  const start = () => {
    setLeaving(true);
    void run(async () => {
      takeProfile();
      const result = await onFinish();
      if (result.ok) return;
      setLeaving(false);
      throw new Error(result.error ?? 'Could not finish. Please try again.');
    });
  };

  return (
    <StageView
      title={`Hi,\n${firstName(displayName) || username || 'you'}`}
      body={
        arriving
          ? 'Bringing your music to this phone.'
          : hasMusic
            ? 'Everything is back where it was.'
            : 'You are signed in.'
      }
      footer={
        <>
          <Problem message={error ?? (arriving ? null : notice)} />
          {hasMusic || arriving ? (
            <BigButton
              label="Start listening"
              icon="play"
              disabled={busy || leaving}
              onPress={start}
            />
          ) : (
            <BigButton label="Make my record" onPress={onNext} />
          )}
        </>
      }
    >
      <Rise delay={120} style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Count icon="albums" value={playlists} label={playlists === 1 ? 'playlist' : 'playlists'} />
        <Count icon="heart" value={likes} label={likes === 1 ? 'like' : 'likes'} />
        <Count icon="person" value={follows} label="following" />
      </Rise>
      <Rise delay={220} style={{ marginTop: spacing.md }}>
        {arriving ? (
          <Text variant="small" style={{ marginLeft: 4, lineHeight: 18 }}>
            You can start now. The rest keeps arriving.
          </Text>
        ) : hasMusic ? (
          <LinkButton label="Pick my sounds and artists again" onPress={onNext} />
        ) : null}
      </Rise>
    </StageView>
  );
}

function Count({
  icon,
  value,
  label,
}: {
  icon: 'albums' | 'heart' | 'person';
  value: number;
  label: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={`${value} ${label}`}
      style={{
        flex: 1,
        padding: spacing.md,
        borderRadius: 22,
        backgroundColor: 'rgba(255,255,255,0.08)',
        gap: 2,
      }}
    >
      <Ionicons name={icon} size={20} color={colors.accentBright} />
      <Text style={{ marginTop: 8, fontSize: 27, lineHeight: 33, fontWeight: '900' }}>{value}</Text>
      <Text variant="small" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}
