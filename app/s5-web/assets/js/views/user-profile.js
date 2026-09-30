// s5-web/assets/js/views/userProfile.js
// ================== View User Profile ==================
export function viewUserProfile() {
  return `
  <div class="profile-container">
    <h2>User Profile</h2>

    <form id="profile-form">
      <label>Full Name:</label>
      <input type="text" id="fullName" name="fullName" required />

      <label>Email:</label>
      <input type="email" id="email" name="email" required />

      <label>Password: <small>(leave blank to keep current)</small></label>
      <input type="password" id="password" name="password" placeholder="Enter new password" />

      <div class="form-row">
        <button type="submit" id="edit-btn">Save Changes</button>
        <button type="button" id="delete-btn">Delete Account</button>
      </div>

      <div id="user-msg"></div>
    </form>
  </div>
  `;
}

// ================== Script Logic ==================
import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

viewUserProfile.afterRender = async function() {
  console.log("[AfterRender] Initializing User Profile...");

  const form = document.getElementById('profile-form');
  const msgEl = document.getElementById('user-msg');
  const editBtn = document.getElementById('edit-btn');
  const deleteBtn = document.getElementById('delete-btn');

  // ===== Modal Elements =====
  const modal = document.createElement('div');
  modal.id = 'confirmModal';
  modal.style.cssText = `
    display:none; position:fixed; top:0; left:0; width:100%; height:100%;
    background:rgba(0,0,0,0.4); justify-content:center; align-items:center; z-index:1000;
  `;
  modal.innerHTML = `
    <div style="background:white; padding:20px; border-radius:8px; max-width:400px; width:90%;">
      <h3 id="confirmText">Confirm action</h3>
      <label for="confirmPassword">Enter Password to Confirm:</label>
      <input type="password" id="confirmPassword" style="width:100%; padding:6px; margin:8px 0; border-radius:4px; border:1px solid #ccc;" />
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:12px;">
        <button id="confirmYes" style="background:#2196f3; color:white;">Yes</button>
        <button id="confirmCancel" style="background:#ccc;">Cancel</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const modalText = modal.querySelector('#confirmText');
  const modalPassword = modal.querySelector('#confirmPassword');
  const modalConfirm = modal.querySelector('#confirmYes');
  const modalCancel = modal.querySelector('#confirmCancel');
  let modalCallback = null;

  function showModal(message, callback) {
    modalText.textContent = message;
    modalPassword.value = '';
    modal.style.display = 'flex';
    modalCallback = callback;
  }

  modalConfirm.onclick = () => {
    const pwd = modalPassword.value.trim();
    if (!pwd) return alert("Password is required!");
    modal.style.display = 'none';
    if (modalCallback) modalCallback(pwd);
  };

  modalCancel.onclick = () => {
    modal.style.display = 'none';
    modalCallback = null;
  };

  // ===== Load User Profile =====
  let currentUser = null;
  try {
    const res = await fetch(`${API_BASE}/api/users/me`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    currentUser = await res.json();

    document.getElementById('fullName').value = currentUser.fullName || '';
    document.getElementById('email').value = currentUser.email || '';

    // Only show delete button if user is super user
    if (currentUser.role === 'admin') deleteBtn.style.display = 'inline-block';
  } catch (err) {
    console.error(err);
    msgEl.textContent = "Failed to load profile";
    msgEl.style.color = 'red';
  }

  // ===== Edit Profile =====
  form.addEventListener('submit', e => {
    e.preventDefault();
    const payload = {
      fullName: document.getElementById('fullName').value.trim(),
      email: document.getElementById('email').value.trim(),
      password: document.getElementById('password').value || null
    };

    showModal("Save changes to your profile?", async (password) => {
      try {
        const res = await fetch(`${API_BASE}/api/users/me`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, currentPassword: password })
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);

        msgEl.textContent = result.message || "Profile updated";
        msgEl.style.color = "green";
        setTimeout(() => msgEl.textContent = "", 4000);
        document.getElementById('password').value = "";
      } catch (err) {
        console.error(err);
        msgEl.textContent = "Failed: " + err.message;
        msgEl.style.color = "red";
      }
    });
  });

  // ===== Delete Account (only super user) =====
  deleteBtn.addEventListener('click', () => {
    showModal("Delete this account?", async (password) => {
      try {
        const res = await fetch(`${API_BASE}/api/users/me`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword: password })
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);

        alert(result.message || "Account deleted successfully");
        // Optionally log out or redirect after deletion
        window.location.href = '/login';
      } catch (err) {
        console.error(err);
        alert("Failed: " + err.message);
      }
    });
  });
};
