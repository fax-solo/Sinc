import { useEffect, useState, type ReactNode } from 'react';
import { Share, View } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { PrimaryButton } from '../components/Buttons';
import { Field } from '../components/Fields';
import { ConfirmDialog, toast } from '../components/Overlays';
import { Notice, PillButton } from '../components/Rows';
import { SettingsGroup, SettingsPage, SettingsRow } from '../components/Settings';
import { colors, spacing } from '../theme';
import {
  MAX_USERNAME_LENGTH,
  normalizeUsername,
  useProfileStore,
} from '../../features/profile/profileStore';
import {
  changePassword,
  confirmEmailCode,
  deleteAccount,
  emailAvailable,
  lastAccountName,
  refreshAccount,
  renewRecoveryCode,
  sendEmailCode,
  signOut,
  signOutOthers,
} from '../../services/online/account';
import { passwordProblem, useAccountForm, useTask } from '../../features/account/useAccountForm';
import { MIN_PASSWORD_LENGTH } from '../../services/online/accountKey';
import { useAccountStore } from '../../services/online/accountStore';
import { syncNow } from '../../services/online/accountSync';
import type { RootStackParamList } from '../../app/navigation/types';

const plain = {
  autoCapitalize: 'none',
  autoCorrect: false,
} as const;

export function AccountScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const username = useAccountStore((state) => state.username);
  const email = useAccountStore((state) => state.email);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  /** An address typed while signing up, waiting for its code. */
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [mail, setMail] = useState(false);

  useEffect(() => {
    void emailAvailable().then(setMail);
    void refreshAccount();
  }, []);

  return (
    <SettingsPage
      title="Account"
      subtitle={username ? `Signed in as @${username}` : 'Your music, on every phone you use'}
      onBack={() => navigation.goBack()}
    >
      {recoveryCode ? (
        <RecoveryCode code={recoveryCode} mail={mail} onDone={() => setRecoveryCode(null)} />
      ) : username ? (
        <SignedIn
          mail={mail}
          // It may have been confirmed on another phone meanwhile.
          pendingEmail={pendingEmail === email ? null : pendingEmail}
          onPendingEmail={setPendingEmail}
          onRecoveryCode={setRecoveryCode}
        />
      ) : (
        <SignedOut mail={mail} onRecoveryCode={setRecoveryCode} onPendingEmail={setPendingEmail} />
      )}
    </SettingsPage>
  );
}

function Form({ error, children }: { error: string | null; children: ReactNode }) {
  return (
    <View style={{ gap: spacing.lg }}>
      {children}
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.error }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function RecoveryCode({ code, mail, onDone }: { code: string; mail: boolean; onDone: () => void }) {
  return (
    <SettingsGroup title="Keep this recovery code" plain>
      <View style={{ gap: spacing.lg }}>
        <Text style={{ color: colors.textSecondary, lineHeight: 22 }}>
          {mail
            ? 'It lets you set a new password if you forget yours, even without an email. It is shown only now.'
            : 'It is the only way back in if you forget your password. It is shown only now.'}
        </Text>
        <View
          style={{
            padding: spacing.lg,
            borderRadius: 22,
            backgroundColor: colors.accentSoft,
            alignItems: 'center',
          }}
        >
          <Text
            selectable
            accessibilityLabel={`Recovery code ${code.split('').join(' ')}`}
            style={{ fontSize: 18, lineHeight: 26, fontWeight: '900', textAlign: 'center' }}
          >
            {code}
          </Text>
        </View>
        <PrimaryButton
          label="Save it somewhere"
          icon="share-outline"
          variant="secondary"
          onPress={() => {
            void Share.share({ message: `Sinc recovery code: ${code}` }).catch(() => undefined);
          }}
        />
        <PrimaryButton label="I have saved it" onPress={onDone} />
      </View>
    </SettingsGroup>
  );
}

function SignedOut({
  mail,
  onRecoveryCode,
  onPendingEmail,
}: {
  mail: boolean;
  onRecoveryCode: (code: string | null) => void;
  onPendingEmail: (email: string) => void;
}) {
  const notice = useAccountStore((state) => state.notice);
  const lastName = lastAccountName();
  const profileName = useProfileStore((state) => state.username);
  const [mixOpen, setMixOpen] = useState(false);
  const form = useAccountForm({
    initialMode: lastName ? 'signIn' : 'create',
    initialName: lastName ?? profileName,
    mail,
    onSignedIn: (mode, code) => {
      onRecoveryCode(code);
      if (mode !== 'create') {
        toast(mode === 'signIn' ? 'Signed in' : 'New password saved', 'success');
      }
    },
    onEmailSent: onPendingEmail,
    onEmailFailed: (message) => toast(message, 'error'),
  });
  const { mode, show, viaEmail, askForCode } = form;

  const next = () => {
    if (!form.validate()) return;
    const other =
      !askForCode &&
      lastName &&
      lastName.toLowerCase() !== normalizeUsername(form.username).toLowerCase();
    if (other) setMixOpen(true);
    else void form.submit();
  };

  return (
    <>
      {notice ? (
        <View style={{ marginBottom: spacing.lg }}>
          <Notice icon="alert-circle">{notice}</Notice>
        </View>
      ) : null}
      <SettingsGroup
        plain
        note={
          mode === 'forgot'
            ? undefined
            : 'Playlists, likes, follows, your profile and settings are saved to your account. What is on this phone is added to it. Downloads and listening history stay here.'
        }
      >
        <View style={{ flexDirection: 'row', gap: spacing.xs, marginBottom: spacing.lg }}>
          <PillButton
            label="Create account"
            active={mode === 'create'}
            onPress={() => show('create')}
          />
          <PillButton label="Sign in" active={mode === 'signIn'} onPress={() => show('signIn')} />
        </View>
        <Form error={form.error}>
          {mode === 'forgot' ? (
            <Text style={{ color: colors.textSecondary, lineHeight: 22 }}>
              {viaEmail
                ? 'If your account has a confirmed email, a code will be sent to it.'
                : 'Use the recovery code you got when you created your account.'}
            </Text>
          ) : null}
          <Field
            label="Username"
            accessibilityLabel="Username"
            value={form.username}
            onChangeText={form.setUsername}
            maxLength={MAX_USERNAME_LENGTH + 1}
            placeholder="your_name"
            autoComplete="username"
            {...plain}
          />
          {mode === 'forgot' && !askForCode ? (
            <Field
              label={viaEmail ? 'Code from the email' : 'Recovery code'}
              accessibilityLabel="Code"
              value={form.code}
              onChangeText={form.setCode}
              placeholder={viaEmail ? '123456' : 'ABCDE-FGHJK-MNPQR-STUVW'}
              keyboardType={viaEmail ? 'number-pad' : 'default'}
              autoCapitalize={viaEmail ? 'none' : 'characters'}
              autoCorrect={false}
            />
          ) : null}
          {askForCode ? null : (
            <Field
              label={mode === 'forgot' ? 'New password' : 'Password'}
              accessibilityLabel="Password"
              value={form.password}
              onChangeText={form.setPassword}
              hint={mode === 'signIn' ? undefined : `At least ${MIN_PASSWORD_LENGTH} characters.`}
              secureTextEntry
              autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
              {...plain}
            />
          )}
          {mode === 'create' && mail ? (
            <Field
              label="Email (optional)"
              accessibilityLabel="Email, optional"
              value={form.email}
              onChangeText={form.setEmail}
              hint="Only used to send you a code if you forget your password."
              placeholder="you@example.com"
              keyboardType="email-address"
              autoComplete="email"
              {...plain}
            />
          ) : null}
          <PrimaryButton label={form.actionLabel} loading={form.busy} onPress={next} />
          {mode === 'signIn' ? (
            <PrimaryButton
              label="Forgot password?"
              variant="ghost"
              onPress={() => show('forgot')}
            />
          ) : null}
          {mode === 'forgot' && mail ? (
            <PrimaryButton
              label={viaEmail ? 'Use my recovery code' : 'Send me an email'}
              variant="ghost"
              onPress={form.switchResetWay}
            />
          ) : null}
        </Form>
      </SettingsGroup>
      <ConfirmDialog
        visible={mixOpen}
        title="Use a different account?"
        message={`This phone has the music of @${lastName}. Its playlists and likes will be added to @${normalizeUsername(form.username)} too.`}
        confirmLabel="Continue"
        onCancel={() => setMixOpen(false)}
        onConfirm={() => {
          setMixOpen(false);
          void form.submit();
        }}
      />
    </>
  );
}

function savedText(syncing: boolean, at: number | null): string {
  if (syncing) return 'Saving…';
  if (!at) return 'Not saved yet';
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return 'Saved just now';
  if (minutes < 60) return `Saved ${minutes} min ago`;
  return `Saved ${new Date(at).toLocaleString()}`;
}

type Panel = 'email' | 'password' | 'recovery' | 'delete';

function SignedIn({
  mail,
  pendingEmail,
  onPendingEmail,
  onRecoveryCode,
}: {
  mail: boolean;
  pendingEmail: string | null;
  onPendingEmail: (email: string | null) => void;
  onRecoveryCode: (code: string) => void;
}) {
  const { email, syncing, lastSyncAt, notice } = useAccountStore();
  const [chosen, setPanel] = useState<Panel | null>(null);
  const panel = chosen ?? (pendingEmail ? 'email' : null);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const { busy, error, setError, run } = useTask();

  const open = (target: Panel | null) => {
    setPanel(target);
    setError(null);
    setPassword('');
    setNext('');
    setAddress('');
    setCode('');
  };
  const toggle = (target: Panel) => open(panel === target ? null : target);

  const passwordField = (
    <Field
      label="Current password"
      accessibilityLabel="Current password"
      value={password}
      onChangeText={setPassword}
      secureTextEntry
      autoComplete="current-password"
      {...plain}
    />
  );

  return (
    <>
      <SettingsGroup title="Saved online">
        <SettingsRow
          icon="cloud-done-outline"
          title="Save now"
          detail={notice ?? savedText(syncing, lastSyncAt)}
          disabled={syncing}
          onPress={() => void syncNow()}
        />
      </SettingsGroup>

      <SettingsGroup title="Signing in" order={1}>
        {mail || email ? (
          <SettingsRow
            icon="mail-outline"
            title="Email"
            detail={email ?? 'Add one to reset a forgotten password'}
            onPress={() => toggle('email')}
          />
        ) : null}
        <SettingsRow
          icon="key-outline"
          title="Change password"
          onPress={() => toggle('password')}
        />
        <SettingsRow
          icon="help-buoy-outline"
          title="New recovery code"
          detail="If you lost the one you had"
          onPress={() => toggle('recovery')}
        />
      </SettingsGroup>

      {panel === 'email' ? (
        <SettingsGroup title={pendingEmail ? 'Confirm your email' : 'Your email'} plain>
          <Form error={error}>
            {pendingEmail ? (
              <>
                <Text style={{ color: colors.textSecondary, lineHeight: 22 }}>
                  {`Type the code sent to ${pendingEmail}. Check your spam folder too.`}
                </Text>
                <Field
                  label="Code"
                  accessibilityLabel="Code"
                  value={code}
                  onChangeText={setCode}
                  placeholder="123456"
                  keyboardType="number-pad"
                />
                <PrimaryButton
                  label="Confirm"
                  loading={busy}
                  onPress={() =>
                    void run(async () => {
                      await confirmEmailCode(code);
                      onPendingEmail(null);
                      open(null);
                      toast('Email confirmed', 'success');
                    })
                  }
                />
                <PrimaryButton
                  label="Use another address"
                  variant="ghost"
                  onPress={() => {
                    onPendingEmail(null);
                    setError(null);
                  }}
                />
              </>
            ) : (
              <>
                <Field
                  label={email ? 'New email' : 'Email'}
                  accessibilityLabel="Email"
                  value={address}
                  onChangeText={setAddress}
                  placeholder="you@example.com"
                  keyboardType="email-address"
                  autoComplete="email"
                  {...plain}
                />
                {email ? passwordField : null}
                <PrimaryButton
                  label="Send code"
                  loading={busy}
                  onPress={() =>
                    void run(async () => {
                      await sendEmailCode(address, password);
                      onPendingEmail(address.trim());
                    })
                  }
                />
              </>
            )}
          </Form>
        </SettingsGroup>
      ) : null}

      {panel === 'password' ? (
        <SettingsGroup title="Change password" plain note="Other phones have to sign in again.">
          <Form error={error}>
            {passwordField}
            <Field
              label="New password"
              accessibilityLabel="New password"
              value={next}
              onChangeText={setNext}
              hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
              secureTextEntry
              autoComplete="new-password"
              {...plain}
            />
            <PrimaryButton
              label="Save new password"
              loading={busy}
              onPress={() => {
                const problem = passwordProblem(next);
                if (problem) {
                  setError(problem);
                  return;
                }
                void run(async () => {
                  await changePassword(password, next);
                  open(null);
                  toast('New password saved', 'success');
                });
              }}
            />
          </Form>
        </SettingsGroup>
      ) : null}

      {panel === 'recovery' ? (
        <SettingsGroup title="New recovery code" plain note="The old code stops working.">
          <Form error={error}>
            {passwordField}
            <PrimaryButton
              label="Get a new code"
              loading={busy}
              onPress={() =>
                void run(async () => onRecoveryCode(await renewRecoveryCode(password)))
              }
            />
          </Form>
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        order={2}
        note="Signing out or deleting the account keeps the music on this phone."
      >
        <SettingsRow
          icon="log-out-outline"
          title="Sign out"
          disabled={busy}
          onPress={() => setSignOutOpen(true)}
        />
        <SettingsRow
          icon="phone-portrait-outline"
          title="Sign out other phones"
          detail="If you lost or sold one"
          disabled={busy}
          onPress={() => setOthersOpen(true)}
        />
        <SettingsRow
          icon="trash-outline"
          title="Delete account"
          tone="danger"
          onPress={() => toggle('delete')}
        />
      </SettingsGroup>

      {panel === 'delete' ? (
        <SettingsGroup title="Delete account" plain>
          <Form error={error}>
            {passwordField}
            <PrimaryButton
              label="Delete account"
              variant="danger"
              loading={busy}
              onPress={() => (password ? setDeleteOpen(true) : setError('Type your password.'))}
            />
          </Form>
        </SettingsGroup>
      ) : null}

      <ConfirmDialog
        visible={signOutOpen}
        title="Sign out?"
        message="Your playlists and likes stay on this phone and in your account."
        confirmLabel="Sign out"
        onCancel={() => setSignOutOpen(false)}
        onConfirm={() => {
          setSignOutOpen(false);
          void run(signOut);
        }}
      />
      <ConfirmDialog
        visible={othersOpen}
        title="Sign out other phones?"
        message="Every other phone has to sign in again. This one stays signed in."
        confirmLabel="Sign them out"
        onCancel={() => setOthersOpen(false)}
        onConfirm={() => {
          setOthersOpen(false);
          void signOutOthers().then(
            () => toast('Other phones are signed out', 'success'),
            (error: Error) => toast(error.message, 'error')
          );
        }}
      />
      <ConfirmDialog
        visible={deleteOpen}
        title="Delete your account?"
        message="Everything it saved and the playlists it shared are removed from Sinc for good. The music on this phone stays."
        confirmLabel="Delete"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => {
          setDeleteOpen(false);
          void run(() => deleteAccount(password));
        }}
      />
    </>
  );
}
