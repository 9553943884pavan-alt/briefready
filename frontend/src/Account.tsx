import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { FirebaseError } from 'firebase/app';
import {
  browserPopupRedirectResolver, createUserWithEmailAndPassword, deleteUser, EmailAuthProvider, GoogleAuthProvider,
  reauthenticateWithCredential, reauthenticateWithPopup, reload, sendEmailVerification,
  sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, validatePassword,
} from 'firebase/auth';
import type { Auth, PasswordValidationStatus, User } from 'firebase/auth';
import './account.css';

type Page = 'login' | 'signup' | 'recover' | 'verify' | 'account';
type Action = 'email' | 'google' | 'check' | 'send' | 'delete';
type Delivery = { uid: string; sent: boolean };
type AccountProps = {
  auth: Auth;
  user: User | null;
  page: Page;
  googleEnabled: boolean;
  onDemo?: () => void;
  onDeleteData: (user: User) => Promise<void>;
  onExit: () => void;
};

const resetNotice = 'If an account matches that email, you’ll receive a password reset link.';
// Public demo labels only. Never pass these to a Firebase operation.
const demoEmail = 'judge@briefready.example';
const demoPassword = 'TryBriefReady';

function continueAt(page: 'login' | 'verify') {
  // Other hosts use Firebase's hosted completion page without a redirect.
  return location.origin === 'https://briefready-39ui.onrender.com'
    ? { url: location.origin + '/#/' + page } : undefined;
}

function errorMessage(error: unknown, fallback: string) {
  const code = error instanceof FirebaseError ? error.code : '';
  if (code === 'auth/network-request-failed') return 'Check your connection and try again.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a while and try again.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'The Google sign-in window closed. You can try again.';
  }
  if (code === 'auth/popup-blocked') return 'Allow pop-ups for BriefReady and try again.';
  if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
    return 'Choose a longer password or add a mix of letters, numbers and symbols.';
  }
  return fallback;
}

function passwordRequirements(status: PasswordValidationStatus) {
  const { minPasswordLength, maxPasswordLength } = status.passwordPolicy.customStrengthOptions;
  const requirements = [
    status.meetsMinPasswordLength === false && `at least ${minPasswordLength} characters`,
    status.meetsMaxPasswordLength === false && `at most ${maxPasswordLength} characters`,
    status.containsLowercaseLetter === false && 'a lowercase letter',
    status.containsUppercaseLetter === false && 'an uppercase letter',
    status.containsNumericCharacter === false && 'a number',
    status.containsNonAlphanumericCharacter === false && 'a symbol',
  ].filter((value): value is string => typeof value === 'string');
  return `Use ${new Intl.ListFormat('en').format(requirements)}.`;
}

function PasswordField({ isNew = false }: { isNew?: boolean }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="account-field">
      <label htmlFor="account-password">Password</label>
      <div className="account-password">
        <input id="account-password" name="password" type={visible ? 'text' : 'password'}
          autoComplete={isNew ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false}
          required minLength={isNew ? 12 : undefined} aria-describedby={isNew ? 'account-password-hint' : undefined} />
        <button type="button" aria-label={visible ? 'Hide password' : 'Show password'}
          aria-controls="account-password" onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
      </div>
      {isNew && <p id="account-password-hint">Use at least 12 characters.</p>}
    </div>
  );
}

export function Account(props: AccountProps) {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const session = props.page === 'account' || props.page === 'verify' ? props.user?.uid : '';
  return <AccountScreen key={`${props.page}/${session ?? ''}`} {...props} delivery={delivery} setDelivery={setDelivery} />;
}

function AccountScreen({ auth, user, page, googleEnabled, onDemo, onDeleteData, onExit, delivery, setDelivery }:
AccountProps & { delivery: Delivery | null; setDelivery: (delivery: Delivery) => void }) {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(page === 'verify' && delivery && delivery.uid === user?.uid
    ? delivery.sent ? 'Verification link sent. Check your inbox and spam folder.' : 'We couldn’t send the first link. You can request a new one below.'
    : '');
  const [deleting, setDeleting] = useState(false);
  const [verified, setVerified] = useState(user?.emailVerified ?? false);
  const heading = useRef<HTMLHeadingElement>(null);
  const deleteHeading = useRef<HTMLHeadingElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const current = useRef(false);

  useEffect(() => {
    current.current = true;
    heading.current?.focus();
    return () => { current.current = false; };
  }, []);

  useEffect(() => { if (deleting) deleteHeading.current?.focus(); }, [deleting]);

  async function run(action: Action, fallback: string, task: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    setNotice('');
    try {
      await task();
    } catch (failure) {
      setError(errorMessage(failure, fallback));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  function finishSignIn(signedIn: User) {
    if (!current.current || auth.currentUser?.uid !== signedIn.uid) return;
    if (signedIn.emailVerified) onExit();
    else window.location.hash = '/verify';
  }

  async function sendReset(email: string) {
    try {
      await sendPasswordResetEmail(auth, email, continueAt('login'));
    } catch (failure) {
      // Match the same public response even when a project still returns account lookup errors.
      if (!(failure instanceof FirebaseError) || !['auth/user-not-found', 'auth/user-disabled'].includes(failure.code)) throw failure;
    }
    setNotice(resetNotice);
  }

  function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get('email')).trim();
    if (email.toLowerCase() === demoEmail) {
      if (page !== 'login' || !onDemo) setError('Use the demo option on the login page when signed out.');
      else if (fields.get('password') !== demoPassword) setError('Check the demo password or choose Log in as demo.');
      else onDemo();
      return;
    }
    if (page === 'recover') {
      void run('email', 'We couldn’t request a reset link. Try again.', () => sendReset(email));
      return;
    }
    const password = String(fields.get('password'));
    if (page === 'signup') {
      if (fields.get('confirm') !== password) {
        setError('The passwords do not match. Check both fields.');
        return;
      }
      void run('email', 'We couldn’t create an account with those details. Try again, log in, or reset your password.', async () => {
        // shortcut: the Auth emulator has no password policy endpoint, use production to check project policies.
        if (!auth.emulatorConfig) {
          const status = await validatePassword(auth, password);
          if (!status.isValid) {
            setError(passwordRequirements(status));
            return;
          }
        }
        const result = await createUserWithEmailAndPassword(auth, email, password);
        form.reset();
        try {
          await sendEmailVerification(result.user, continueAt('verify'));
          setDelivery({ uid: result.user.uid, sent: true });
        } catch {
          setDelivery({ uid: result.user.uid, sent: false });
        }
        finishSignIn(result.user);
      });
      return;
    }
    void run('email', 'We couldn’t log you in. Check your email and password or reset your password.', async () => {
      const result = await signInWithEmailAndPassword(auth, email, password);
      form.reset();
      finishSignIn(result.user);
    });
  }

  function googleSignIn() {
    void run('google', 'We couldn’t log you in with Google. Try again or use email and password.', async () => {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      finishSignIn(result.user);
    });
  }

  function checkVerification() {
    if (!user) return;
    void run('check', 'We couldn’t check verification. Try again.', async () => {
      await reload(user);
      if (!user.emailVerified) {
        setNotice('Your email is still unverified. Finish verification on the page linked in your email, then check again.');
        return;
      }
      await user.getIdToken(true);
      setVerified(true);
    });
  }

  function resendVerification() {
    if (!user) return;
    void run('send', 'We couldn’t send a verification link. Try again.', async () => {
      await sendEmailVerification(user, continueAt('verify'));
      setNotice('Verification link sent. Check your inbox and spam folder.');
    });
  }

  const passwordAccount = user?.providerData.some(({ providerId }) => providerId === 'password') && Boolean(user.email);
  const googleAccount = googleEnabled && user?.providerData.some(({ providerId }) => providerId === 'google.com');

  function removeAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user?.emailVerified || (!passwordAccount && !googleAccount)) return;
    const form = event.currentTarget;
    const route = window.location.hash;
    const password = String(new FormData(form).get('password') ?? '');
    void run('delete', 'We couldn’t confirm your identity. Check your credentials and try again.', async () => {
      if (passwordAccount && user.email) {
        try {
          await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
        } finally {
          form.reset();
        }
      } else {
        await reauthenticateWithPopup(user, new GoogleAuthProvider(), browserPopupRedirectResolver);
      }
      if (auth.currentUser?.uid !== user.uid) return;
      try {
        await onDeleteData(user);
      } catch {
        setError('We couldn’t confirm removal of all saved briefs. Some briefs may already be gone. Your account is still active. Try again to finish.');
        return;
      }
      if (auth.currentUser?.uid !== user.uid) return;
      try {
        await deleteUser(user);
      } catch {
        setError('Your saved briefs were removed. We couldn’t confirm account deletion. Try again to remove your account.');
        return;
      }
      if (window.location.hash === route) onExit();
    });
  }

  const title = page === 'login' ? 'Welcome back'
    : page === 'signup' ? 'Create your account'
      : page === 'recover' ? 'Reset your password'
        : page === 'verify' ? (verified ? 'Email verified' : 'Verify your email') : 'Your account';
  const signedOut = !user && (page === 'verify' || page === 'account');
  const authForm = page === 'login' || page === 'signup' || page === 'recover';
  const subtitle = page === 'login' ? 'Log in to open and save your private briefs.'
    : page === 'signup' ? 'Save briefs privately and pick up where you left off.'
      : page === 'recover' ? 'Enter your email to request a password reset link.'
        : signedOut ? 'Log in to continue.'
          : page === 'verify' ? (verified ? 'You can now save and open your private briefs.' : 'Verify your address before saving private briefs.') : null;

  return (
    <main className="account-page" aria-labelledby="account-title">
      <div className="account-intro">
        <h1 ref={heading} id="account-title" tabIndex={-1}>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <section className="panel account-panel" aria-label={title}>
        {authForm && <>
          {page === 'login' && onDemo && <div className="demo-login">
            <div className="panel-heading">
              <h2>Demo account</h2>
              <button type="button" className="button secondary small" disabled={busy !== null} onClick={onDemo}>Log in as demo</button>
            </div>
            <dl>
              <dt>Email</dt><dd>{demoEmail}</dd>
              <dt>Password</dt><dd>{demoPassword}</dd>
            </dl>
            <p>Try live analysis and PDF export. Demo saves clear on refresh or exit.</p>
          </div>}
          {page !== 'recover' && googleEnabled && <>
            <button type="button" className="button secondary account-wide" disabled={busy !== null} onClick={googleSignIn}>
              {busy === 'google' ? 'Connecting…' : 'Continue with Google'}
            </button>
            <div className="account-divider">or use email</div>
          </>}
          <form onSubmit={submitEmail} aria-busy={busy === 'email'}>
            <fieldset disabled={busy !== null} className="account-fields">
              <div className="account-field">
                <label htmlFor="account-email">Email address</label>
                <input id="account-email" name="email" type="email" autoComplete={page === 'recover' ? 'email' : 'username'}
                  autoCapitalize="none" spellCheck={false} placeholder="you@example.com" required />
              </div>
              {page !== 'recover' && <PasswordField isNew={page === 'signup'} />}
              {page === 'signup' && <div className="account-field">
                <label htmlFor="confirm-password">Confirm password</label>
                <input id="confirm-password" type="password" name="confirm" autoComplete="new-password" required />
              </div>}
              {page === 'login' && <a className="account-forgot" href="#/recover">Forgot password?</a>}
              <button className="button primary account-wide" type="submit">
                {busy === 'email' ? 'Please wait…' : page === 'login' ? 'Log in' : page === 'signup' ? 'Create account' : 'Send reset link'}
              </button>
            </fieldset>
          </form>
        </>}
        {signedOut && <a className="button primary account-wide" href="#/login">Log in</a>}
        {page === 'verify' && user && (verified ? (
          <a className="button primary account-wide" href="#/briefs">Open My Briefs</a>
        ) : (
          <div className="account-fields">
            <p>Open the link sent to <strong className="account-address">{user.email}</strong>. Select <strong>Complete verification</strong> if prompted, then return here and check verification.</p>
            <button className="button primary" type="button" disabled={busy !== null} onClick={checkVerification}>
              {busy === 'check' ? 'Checking…' : 'Check verification'}
            </button>
            <button className="button secondary" type="button" disabled={busy !== null} onClick={resendVerification}>
              {busy === 'send' ? 'Sending…' : 'Send verification link'}
            </button>
          </div>
        ))}
        {page === 'account' && user && <>
          <dl className="account-details">
            <div><dt>Email address</dt><dd className="account-address">{user.email ?? 'Unavailable'}</dd></div>
            <div><dt>Verification</dt><dd>{user.emailVerified ? 'Verified' : <a href="#/verify">Verify email</a>}</dd></div>
          </dl>
          {passwordAccount && <button className="button secondary account-wide" type="button" disabled={busy !== null}
            onClick={() => void run('send', 'We couldn’t request a reset link. Try again.', () => sendReset(user.email ?? ''))}>
            {busy === 'send' ? 'Sending…' : 'Send password reset link'}
          </button>}
          <section className="account-danger" aria-labelledby="account-delete-title">
            <h2 ref={deleteHeading} id="account-delete-title" tabIndex={-1}>Delete account</h2>
            {!user.emailVerified ? <p>Verify your email before deleting your account so BriefReady can remove any saved briefs.</p>
              : !(passwordAccount || googleAccount) ? <p>Account deletion requires a supported sign-in method to confirm your identity.</p>
                : <>
                  <p>This permanently removes your saved briefs and account. Once deletion begins, saving is locked. A deletion flag stays under the old user ID to block late writes.</p>
                  {deleting ? <form onSubmit={removeAccount} aria-busy={busy === 'delete'}>
                    <fieldset className="account-fields" disabled={busy !== null}>
                      {passwordAccount && <>
                        <input type="email" name="email" autoComplete="username" value={user.email ?? ''} readOnly hidden />
                        <PasswordField />
                      </>}
                      <div className="button-row">
                        <button className="button account-destructive" type="submit">
                          {busy === 'delete' ? 'Deleting…' : passwordAccount ? 'Delete my account' : 'Confirm with Google and delete'}
                        </button>
                        <button className="button secondary" type="button" onClick={() => {
                          setDeleting(false);
                          requestAnimationFrame(() => deleteTrigger.current?.focus());
                        }}>Cancel</button>
                      </div>
                    </fieldset>
                  </form> : <button ref={deleteTrigger} className="button account-destructive" type="button" disabled={busy !== null}
                    onClick={() => setDeleting(true)}>Delete account</button>}
                </>}
          </section>
        </>}
        <div role="alert" className={error ? 'notice error' : undefined}>{error}</div>
        <div role="status" className={notice ? 'notice account-notice' : undefined}>{notice}</div>
        {authForm && <p className="account-switch">
          {page === 'login' ? <>New to BriefReady? <a href="#/signup">Sign up</a></>
            : page === 'signup' ? <>Already have an account? <a href="#/login">Log in</a></>
              : <a href="#/login">Back to log in</a>}
        </p>}
      </section>
      <button type="button" className="text-button account-exit" onClick={onExit}>
        <span aria-hidden="true">←</span> {user ? 'Back to workspace' : 'Continue as guest'}
      </button>
    </main>
  );
}
