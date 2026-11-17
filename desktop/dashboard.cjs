async function signInDashboard(session, dashboardUrl, { email, password }) {
  const origin = new URL(dashboardUrl).origin;
  const signal = AbortSignal.timeout(15000);
  async function request(path, options) {
    const response = await session.fetch(origin + path, {
      ...options, credentials: 'include', redirect: 'error', cache: 'no-store', signal
    });
    if (!response.ok) throw new Error('Dashboard authentication request failed.');
    return response.json();
  }

  const { csrfToken } = await request('/api/auth/csrf');
  if (typeof csrfToken !== 'string' || !csrfToken) throw new Error('Dashboard sign-in token is missing.');
  const { url } = await request('/api/auth/callback/credentials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Auth-Return-Redirect': '1' },
    body: new URLSearchParams({ email, password, csrfToken, callbackUrl: dashboardUrl })
  });
  if (url !== dashboardUrl) throw new Error('The dashboard rejected sign-in.');

  const webSession = await request('/api/auth/session');
  if (typeof webSession?.user?.email !== 'string' || webSession.user.email.toLowerCase() !== email.trim().toLowerCase()) {
    throw new Error('The dashboard session could not be verified.');
  }
}

function clearDashboardCookies(session, dashboardUrl) {
  return session.clearStorageData({ origin: new URL(dashboardUrl).origin, storages: ['cookies'] });
}

module.exports = { signInDashboard, clearDashboardCookies };
