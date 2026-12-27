import { useState } from 'react';
import {
  createAccount,
  recoverWithCode,
  resetWithEmailCode,
  sendEmailCode,
  sendResetCode,
  signIn,
} from '../../services/online/account';
import { MIN_PASSWORD_LENGTH } from '../../services/online/accountKey';
import { validateUsername } from '../profile/profileStore';

export type AccountMode = 'create' | 'signIn' | 'forgot';

export function passwordProblem(password: string): string | null {
  return password.length < MIN_PASSWORD_LENGTH
    ? `Use at least ${MIN_PASSWORD_LENGTH} characters for the password.`
    : null;
}

/** Runs one request at a time and keeps what went wrong. */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** Signing up, signing in and getting back in, for any screen that draws the fields. */
export function useAccountForm({
  initialMode,
  initialName,
  mail,
  onSignedIn,
  onEmailSent,
  onEmailFailed,
}: {
  initialMode: AccountMode;
  initialName: string;
  /** Whether the server can send email at all. */
  mail: boolean;
  /** `recoveryCode` is set when there is a new one, which has to be shown. */
  onSignedIn: (mode: AccountMode, recoveryCode: string | null) => void;
  onEmailSent: (address: string) => void;
  onEmailFailed: (message: string) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [username, setUsername] = useState(initialName);
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [byEmail, setByEmail] = useState(true);
  const [codeSent, setCodeSent] = useState(false);
  const { busy, error, setError, run } = useTask();
  const viaEmail = mail && byEmail;
  /** The first half of a reset by email: only the username is needed. */
  const askForCode = mode === 'forgot' && viaEmail && !codeSent;

  const show = (next: AccountMode) => {
    setMode(next);
    setError(null);
    setPassword('');
    setCode('');
    setCodeSent(false);
  };

  const validate = (): boolean => {
    let problem = validateUsername(username);
    if (!problem && !askForCode) {
      if (mode === 'forgot' && !code.trim()) problem = 'Type the code.';
      else if (mode === 'signIn') problem = password ? null : 'Type your password.';
      else problem = passwordProblem(password);
    }
    setError(problem);
    return problem === null;
  };

  const submit = () =>
    run(async () => {
      if (askForCode) {
        await sendResetCode(username);
        setCodeSent(true);
      } else if (mode === 'signIn') {
        await signIn(username, password);
        onSignedIn(mode, null);
      } else if (mode === 'create') {
        onSignedIn(mode, await createAccount(username, password));
        const address = email.trim();
        if (!address) return;
        // The account exists either way; an email can also be added later.
        await sendEmailCode(address).then(
          () => onEmailSent(address),
          (problem: unknown) =>
            onEmailFailed(
              problem instanceof Error ? problem.message : 'The email could not be sent.'
            )
        );
      } else if (viaEmail) {
        await resetWithEmailCode(username, code, password);
        onSignedIn(mode, null);
      } else {
        onSignedIn(mode, await recoverWithCode(username, code, password));
      }
    });

  const actionLabel = askForCode
    ? 'Send code'
    : { create: 'Create account', signIn: 'Sign in', forgot: 'Save new password' }[mode];

  return {
    mode,
    show,
    username,
    setUsername,
    password,
    setPassword,
    email,
    setEmail,
    code,
    setCode,
    viaEmail,
    switchResetWay: () => {
      show('forgot');
      setByEmail(!byEmail);
    },
    askForCode,
    actionLabel,
    busy,
    error,
    clearError: () => setError(null),
    validate,
    submit,
  };
}
