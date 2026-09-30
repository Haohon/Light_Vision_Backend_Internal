// logout.js

export function viewLogout() {
  return `
  <main class="card logout-section" role="main" aria-labelledby="title">
    <div class="brand">
      <div class="logo" aria-hidden="true">IT</div>
      <div>
        <div class="muted-small">Secure sign-out</div>
      </div>
    </div>

    <h1 id="title">You've been signed out</h1>
    <p class="lead">
      For your security we've cleared local session data. If this was a mistake you can sign in again.
    </p>

    <div class="goodbye-wrapper">
      <div class="spinner" aria-hidden="true"></div>
      <div>
        <div style="font-weight:600">Goodbye 👋</div>
        <div class="muted-small">
          We'll redirect you to the login page in <span id="seconds">5</span> seconds.
        </div>
      </div>
    </div>

    <div class="actions" role="group" aria-label="post-logout actions">
      <button class="primary" id="logoutNow">Logout now</button>
      <button class="ghost" id="loginNow">Go to login</button>
    </div>

    <div class="countdown" id="message">Clearing session data…</div>

    <div class="footer">
      <div class="muted-small">Signed out on <span id="signedTime"></span></div>
      <div class="muted-small">
        If you did not sign out, <span class="danger">change your password</span>.
      </div>
    </div>
  </main>
  `;
}

// ---------------- After Render Logic ----------------
viewLogout.afterRender = function() {
  const logoutBtn = document.getElementById('logoutNow');
  const loginBtn = document.getElementById('loginNow');
  const messageEl = document.getElementById('message');
  const secondsEl = document.getElementById('seconds');
  const signedTimeEl = document.getElementById('signedTime');

  signedTimeEl.textContent = new Date().toLocaleString();

  // ---------------- Helpers ----------------
  function clearAllCookies() {
    document.cookie.split(";").forEach(c => {
      const name = c.split("=")[0].trim();
      document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
      document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;domain=' + location.hostname;
    });
  }

  function clearClientSession() {
    try {
      sessionStorage.clear();
      localStorage.removeItem('authToken');
      localStorage.removeItem('user');
    } catch {}
    clearAllCookies();
  }

  async function notifyServerLogout() {
    try { 
      await fetch('/api/logout', { method: 'POST', credentials: 'include' }); 
    } catch {}
  }

  function redirectToLogin() {
    window.location.replace(new URLSearchParams(window.location.search).get('next') || '/login.html');
  }

  async function fullLogoutFlow() {
    messageEl.textContent = 'Clearing local data and notifying server...';
    clearClientSession();
    await notifyServerLogout();
    messageEl.textContent = 'Redirecting…';
    setTimeout(redirectToLogin, 500);
  }

  // ---------------- Wire buttons ----------------
  logoutBtn.addEventListener('click', fullLogoutFlow);
  loginBtn.addEventListener('click', redirectToLogin);
  logoutBtn.addEventListener('keyup', e => { 
    if(e.key==='Enter'||e.key===' ') fullLogoutFlow(); 
  });

  // ---------------- Countdown ----------------
  let t = 5;
  const interval = setInterval(() => {
    t -= 1;
    secondsEl.textContent = t;
    if (t <= 0) { 
      clearInterval(interval); 
      fullLogoutFlow(); 
    }
  }, 1000);

  // Clear session immediately
  clearClientSession();
};
