const pageDefinitions = {
  '/sign-in': {
    title: 'Sign in to OICUNT',
    form: '<label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button><div id="links"></div>',
  },
  '/consent': {
    title: 'Continue to BILLY',
    form: '<p>Allow BILLY to sign you in with your OICUNT account?</p><button name="accept" value="yes">Continue</button><button name="accept" value="no">Cancel</button>',
  },
  '/email-help': {
    title: 'Account email',
    form: '<label>Email<input name="email" type="email" autocomplete="email" required></label><button name="action" value="verify">Send verification email</button><button name="action" value="reset">Send password reset email</button>',
  },
  '/reset-password': {
    title: 'Reset your password',
    form: '<label>New password<input name="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label><button>Reset password</button>',
  },
  '/auth-error': {
    title: 'Sign-in could not continue',
    form: '<p>Return to BILLY and start sign-in again.</p>',
  },
} as const;

export function accountsPage(path: string, emailEnabled: boolean): string | undefined {
  if (!Object.hasOwn(pageDefinitions, path)) return;
  if (!emailEnabled && (path === '/email-help' || path === '/reset-password')) return;
  const { title, form } = pageDefinitions[path as keyof typeof pageDefinitions];
  const links = emailEnabled ? '<a href="/email-help">Verify email or reset password</a>' : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><link rel="stylesheet" href="/accounts.css"><script src="/accounts.js" defer></script>
<main><p class="brand">OICUNT Accounts</p><h1>${title}</h1>
<form method="post">${form.replace('<div id="links"></div>', links)}</form>
<p id="result" role="status" aria-live="polite"></p></main></html>`;
}

export const accountsStyle = `
:root{color-scheme:light dark;font:1rem system-ui,sans-serif}
body{margin:0;padding:2rem;background:Canvas;color:CanvasText}
main{width:min(100%,34rem);margin:10vh auto}
h1{font-size:clamp(1.85rem,5vw,2.75rem);line-height:1.15}
.brand{font-weight:700}
form,label{display:grid;gap:.75rem}
input,button{font:inherit;padding:.7rem;border:1px solid currentColor;border-radius:.35rem}
a{color:LinkText}
:focus-visible{outline:3px solid Highlight;outline-offset:4px}
`;

// The provider owns authorization, redirects and signed query validation. This
// script only forwards the provider's signed continuation with the submitted form.
export const accountsScript = `
const form = document.querySelector('form');
const result = document.querySelector('#result');
const path = location.pathname;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = Object.fromEntries(new FormData(form));
  const params = new URLSearchParams(location.search);
  let endpoint;
  switch (path) {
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
      if (event.submitter?.value === 'reset') input.redirectTo = location.origin + '/reset-password';
      else input.callbackURL = location.origin + '/sign-in';
      break;
    case '/reset-password':
      endpoint = '/reset-password';
      input.token = params.get('token');
      break;
    default:
      return;
  }
  try {
    const response = await fetch('/api/auth' + endpoint, {
      method: 'POST', redirect: 'error',
      headers: {'Content-Type':'application/json', 'Accept':'application/json'},
      body: JSON.stringify(input),
    });
    const data = await response.json();
    if (path === '/email-help') {
      result.textContent = 'If the account is eligible, you will receive an email.';
      return;
    }
    if (!response.ok) throw new Error('Request failed');
    if (typeof data.url === 'string' && data.redirect) {
      const target = new URL(data.url, location.origin);
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) throw new Error('Invalid return');
      location.assign(target.href);
    } else {
      form.reset();
      result.textContent = path === '/reset-password' ? 'Password reset. Return to BILLY to sign in.' : 'Signed in. Return to BILLY to continue.';
    }
  } catch {
    result.textContent = path === '/email-help' ? 'If the account is eligible, you will receive an email.' : 'Could not complete the request. Check your details or start again from BILLY.';
  }
});
`;
