const pageDefinitions = {
  '/verify-email': {
    title: 'Verify your email',
    form: '<p>Open the verification link in your inbox, then sign in.</p><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required><button class="secondary" type="submit">Resend verification email</button><a data-account-link href="/sign-in">Sign in</a>',
  },
  '/sign-up': {
    title: 'Create your OICUNT account',
    form: '<label for="name">Full name</label><input id="name" name="name" autocomplete="name" maxlength="120" required><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required><label for="passwordConfirmation">Confirm password</label><input id="passwordConfirmation" name="passwordConfirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required><p class="hint">Use 8–128 characters. Verify your email before signing in.</p><button class="primary" type="submit">Create account</button><a data-account-link href="/sign-in">Already have an account? Sign in</a>',
  },
  '/sign-in': {
    title: 'Sign in to OICUNT',
    form: '<label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="username" required><label for="password">Password</label><div class="password-field"><input id="password" name="password" type="password" autocomplete="current-password" required><button type="button" class="visibility" aria-controls="password" aria-label="Show password" aria-pressed="false">Show</button></div><button class="primary" type="submit">Sign in</button><div id="links"></div>',
  },
  '/consent': {
    title: 'Continue with OICUNT',
    form: '<p>Continue to the application that requested sign-in only if you started this request.</p><button class="primary" name="accept" value="yes">Continue</button><button class="secondary" name="accept" value="no">Cancel</button>',
  },
  '/email-help': {
    title: 'Account email',
    form: '<label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required><button class="primary" name="action" value="verify">Send verification email</button><button class="secondary" name="action" value="reset">Reset password</button>',
  },
  '/reset-password': {
    title: 'Reset your password',
    form: '<label for="newPassword">New password</label><div class="password-field"><input id="newPassword" name="newPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128" required><button type="button" class="visibility" aria-controls="newPassword" aria-label="Show password" aria-pressed="false">Show</button></div><p class="hint">Use 8–128 characters.</p><button class="primary">Reset password</button>',
  },
  '/auth-error': {
    title: 'Sign-in could not continue',
    form: '<p>This request is invalid or has expired. Return to your application and start sign-in again.</p>',
  },
  '/signed-out': {
    title: 'Signed out',
    form: '<p>Your OICUNT account session has ended. Return to your application to sign in again.</p>',
  },
} as const;

export function accountsPage(
  path: string,
  emailEnabled: boolean,
  registration = false,
): string | undefined {
  if (!Object.hasOwn(pageDefinitions, path)) return;
  if (path === '/sign-up' && !registration) return;
  if (
    !emailEnabled &&
    (path === '/email-help' || path === '/reset-password' || path === '/verify-email')
  )
    return;
  const { title, form } = pageDefinitions[path as keyof typeof pageDefinitions];
  const links = emailEnabled
    ? '<a data-account-link href="/email-help">Verify email or reset password</a>' +
      (registration ? '<p><a data-account-link href="/sign-up">Create an account</a></p>' : '')
    : '<p class="hint">Need account help? Contact the team that invited you.</p>';
  const content =
    path === '/auth-error' || path === '/signed-out'
      ? form
      : `<form method="post">${form.replace('<div id="links"></div>', links)}</form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title} · OICUNT Accounts</title><link rel="stylesheet" href="/accounts.css"><script src="/accounts.js" defer></script></head><body>
<main><header class="brand"><span class="mark" aria-hidden="true">OI</span> OICUNT <span class="muted">Accounts</span><select id="appearance" aria-label="Appearance"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></header><section><h1>${title}</h1>${content}<p id="result" class="result" role="status" aria-live="polite" aria-atomic="true"></p></section><footer>One account across OICUNT applications</footer></main></body></html>`;
}

export const accountsStyle = `
:root{color-scheme:light;--paper:#fafaf9;--ink:#171719;--muted:#62646a;--line:#d4d5d7;--field:#fff;--action:#171719;--action-ink:#fff;--focus:#355ca8;font:1rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--paper:#141416;--ink:#f4f4f2;--muted:#b3b5ba;--line:#55565c;--field:#202124;--action:#f4f4f2;--action-ink:#171719;--focus:#9cbcff}}:root[data-theme=dark]{color-scheme:dark;--paper:#141416;--ink:#f4f4f2;--muted:#b3b5ba;--line:#55565c;--field:#202124;--action:#f4f4f2;--action-ink:#171719;--focus:#9cbcff}
.brand select{margin-left:auto;max-width:5.5rem;background:var(--field);color:var(--ink);border:1px solid var(--line);border-radius:.4rem;padding:.3rem;font:inherit;font-weight:400}@media(max-width:390px){.brand{flex-wrap:wrap}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}main{width:min(30rem,calc(100% - 2rem));min-height:100svh;margin:auto;display:flex;flex-direction:column}.brand{display:flex;align-items:center;gap:.5rem;padding-top:clamp(2rem,7vh,5rem);font-size:.85rem;font-weight:700;letter-spacing:.02em}.mark{display:grid;place-items:center;width:2rem;height:2rem;margin-right:.2rem;border-radius:.45rem;background:var(--ink);color:var(--paper);font-size:.7rem}.muted,.hint,footer{color:var(--muted)}section{padding:clamp(3rem,9vh,6rem) 0}h1{font-size:clamp(1.85rem,6vw,2.4rem);line-height:1.15;letter-spacing:-.035em;margin:0 0 1.5rem}form{display:grid;gap:.7rem}label{font-size:.9rem;font-weight:600}input,button{font:inherit;min-height:2.9rem;border-radius:.5rem}input{width:100%;padding:.65rem .8rem;background:var(--field);color:var(--ink);border:1px solid var(--line)}input[aria-invalid=true]{border-color:#b64242}.password-field{position:relative}.password-field input{padding-right:5rem}.visibility{position:absolute;right:.3rem;top:.3rem;min-height:2.3rem;padding:0 .6rem;background:none;color:var(--ink);border:0;font-size:.85rem;cursor:pointer}button{padding:.65rem 1rem;font-weight:600;cursor:pointer}.primary{margin-top:.7rem;background:var(--action);color:var(--action-ink);border:1px solid var(--action)}.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}button:disabled{opacity:.65;cursor:wait}a{color:var(--ink);text-underline-offset:.2em}#links{margin-top:1rem;font-size:.9rem}.hint{font-size:.85rem}.result{min-height:1.5rem;margin:1.2rem 0;font-size:.9rem}.result[data-error=true]{color:#a43535}footer{margin-top:auto;border-top:1px solid var(--line);padding:1.5rem 0;font-size:.8rem}:focus-visible{outline:3px solid var(--focus);outline-offset:3px}@media(max-width:390px){section{padding-top:3rem}}@media(prefers-reduced-motion:no-preference){button{transition:opacity .15s ease}}
`;

// The provider owns authorization, redirects and signed query validation. This
// script only forwards the provider's signed continuation with the submitted form.
export const accountsScript = `
const form = document.querySelector('form');
const result = document.querySelector('#result');
const path = location.pathname;
const params = new URLSearchParams(location.search);
document.querySelectorAll('[data-account-link]').forEach(link => { link.search = params.toString(); });
const continuation = location.origin + '/sign-in' + (params.has('sig') ? '?' + params.toString() : '');
const appearance = document.querySelector('#appearance');
try { const saved = localStorage.getItem('oicunt-appearance'); if (saved === 'light' || saved === 'dark') { appearance.value = saved; document.documentElement.dataset.theme = saved; } } catch {}
appearance.addEventListener('change', () => { const value = appearance.value; if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value; else delete document.documentElement.dataset.theme; try { if (value === 'system') localStorage.removeItem('oicunt-appearance'); else localStorage.setItem('oicunt-appearance', value); } catch {} });
const report = (message, error = false) => { result.textContent = message; result.dataset.error = String(error); };
document.querySelectorAll('.visibility').forEach((button) => button.addEventListener('click', () => {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  const visible = input.type === 'password';
  input.type = visible ? 'text' : 'password';
  button.textContent = visible ? 'Hide' : 'Show';
  button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  button.setAttribute('aria-pressed', String(visible));
}));
if (path === '/sign-in' && params.has('error')) report('This sign-in request is invalid or has expired. Start again from your application.', true);
if (path === '/verify-email') { try { if (sessionStorage.getItem('oicunt-email-failed') === '1') { sessionStorage.removeItem('oicunt-email-failed'); report('We could not send your verification email. Enter your address below to try again.', true); } } catch {} }
if (params.has('sig') && Number(params.get('exp')) * 1000 < Date.now()) report('Your account email link can still verify your email, but this application request has expired. Return to BILLY and log in again.', true);
if (path === '/reset-password' && !params.get('token')) { form.hidden = true; report('This reset link is invalid or has expired. Request a new email.', true); }
if (form) {
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) { report('Check your entries and try again.', true); return; }
  const input = Object.fromEntries(new FormData(form));
  if (path === '/sign-up' && input.password !== input.passwordConfirmation) { report('Passwords do not match.', true); return; }
  let endpoint;
  switch (path) {
    case '/sign-up':
      endpoint = '/sign-up/email';
      input.callbackURL = continuation;
      break;
    case '/verify-email':
      endpoint = '/send-verification-email';
      input.callbackURL = continuation;
      break;
    case '/sign-in':
      endpoint = '/sign-in/email';
      if (params.has('sig')) input.oauth_query = params.toString();
      break;
    case '/consent':
      endpoint = '/oauth2/consent';
      input.accept = event.submitter?.value === 'yes';
      input.oauth_query = params.toString();
      break;
    case '/email-help':
      endpoint = event.submitter?.value === 'reset' ? '/request-password-reset' : '/send-verification-email';
      if (event.submitter?.value === 'reset') input.redirectTo = location.origin + '/reset-password' + (params.has('sig') ? '?' + params.toString() : '');
      else input.callbackURL = continuation;
      break;
    case '/reset-password':
      endpoint = '/reset-password';
      input.token = params.get('token');
      break;
    default:
      return;
  }
  const submitter = event.submitter;
  if (submitter) submitter.disabled = true;
  form.setAttribute('aria-busy', 'true');
  report('Working…');
  try {
    const response = await fetch('/api/auth' + endpoint, {
      method: 'POST', redirect: 'error',
      headers: {'Content-Type':'application/json', 'Accept':'application/json'},
      body: JSON.stringify(input),
    });
    let data = await response.json();
    if (response.status === 429) { report('Too many requests. Please wait before trying again.', true); return; }
    if (path === '/sign-up' && response.status >= 500) { try { sessionStorage.setItem('oicunt-email-failed', '1'); } catch {} location.assign('/verify-email' + location.search); return; }
    if (response.ok && (path === '/email-help' || path === '/verify-email')) {
      report('If the account is eligible, you will receive an email.');
      return;
    }
    if (!response.ok) {
      const messages = { INVALID_EMAIL: 'Enter a valid email address.', PASSWORD_TOO_SHORT: 'Use at least 8 characters.', PASSWORD_TOO_LONG: 'Use no more than 128 characters.', EMAIL_NOT_VERIFIED: 'Verify your email before signing in. Use the account email link below to request another email.', INVALID_EMAIL_OR_PASSWORD: 'Email or password is incorrect.' };
      report(messages[data.code] || 'Could not complete the request. Check your details and try again.', true); return;
    }
    if (path === '/sign-up') { location.assign('/verify-email' + location.search); return; }
    if (path === '/sign-in' && params.get('prompt')?.split(' ').includes('create') && params.has('sig')) {
      const resumed = await fetch('/api/auth/oauth2/continue', {
        method: 'POST', redirect: 'error', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ created: true, oauth_query: params.toString() }),
      });
      if (!resumed.ok) throw new Error('Continuation expired');
      data = await resumed.json();
    }
    if (typeof data.url === 'string' && data.redirect) {
      const target = new URL(data.url, location.origin);
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) throw new Error('Invalid return');
      location.assign(target.href);
    } else {
      form.reset();
      report(path === '/reset-password' ? 'Password reset. Return to your application to sign in.' : 'Signed in. Return to your application to continue.');
    }
  } catch {
    report('Could not complete the request. Check your details or try again shortly.', true);
  } finally {
    if (submitter) submitter.disabled = false;
    form.removeAttribute('aria-busy');
  }
});
}
`;
