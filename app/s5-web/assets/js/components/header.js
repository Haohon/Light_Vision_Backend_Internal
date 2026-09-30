/*
// header.js
import { navigate } from '../router.js'; // ✅ use your router instead of direct hash

export function renderHeader() {
  return `
    <div class="header">
      <!-- Logo -->
      <div class="logo">
        <a href="#/dashboard">
          <img src="./assets/img/logoitmax.png" alt="Itmax Logo"
               onerror="this.replaceWith(Object.assign(document.createElement('div'),{
                 className:'logoFallback',
                 innerText:'ITMAX'
               }))">
        </a>
      </div>

      <!-- Navigation -->
      <div class="nav-links">
        <a href="#/dashboard"><i class="fas fa-home"></i> Dashboard</a>
        <a href="#/analytics"><i class="fas fa-chart-line"></i> Analytics</a>
        <a href="#/notifications" id="openNotify"><i class="fas fa-bell"></i> Notification</a>
        <a href="#/inventory"><i class="fas fa-cubes"></i> Inventory</a>
        <a href="#/maintenance"><i class="fas fa-tools"></i> Maintenance</a>

        <!-- Management dropdown -->
        <div class="nav-item dropdown-hover">
          <a href="#/management"><i class="fas fa-briefcase"></i> Management</a>
          <div class="dropdown-menu">
            <a href="#/management/devices" data-route>Devices</a>
            <a href="#/management/groups" data-route>Groups</a>
            <a href="#/management/otbr" data-route>OTBR</a>
            <a href="#/management/control" data-route>Control</a>
            <a href="#/management/time-profile" data-route>Time Profile</a>
          </div>
        </div>

        <a href="#/network"><i class="fas fa-network-wired"></i> Network</a>
      </div>

      <!-- Clock + user dropdown -->
      <div class="nav-right">
        <div class="timeCard" id="timeCard" aria-live="polite">Date / Time</div>

        <div id="calendarPopup" class="calendar-popup" style="display:none; position:absolute;">
          <input type="text" id="dateRange" placeholder="Select date range" />
        </div>

        <div class="dropdown">
          <div id="hamburger" class="dropbtn">☰</div>
          <div class="dropdown-content">
            <a href="#/userProfile"><i class="fas fa-id-card"></i> My Profile</a>
            <a href="#/setting"><i class="fas fa-cog"></i> Settings</a>
            <a href="#/logout" id="logoutLink"><i class="fas fa-sign-out-alt"></i> Logout</a>
          </div>
        </div>
      </div>
    </div>

    <!-- Dropdown hover CSS -->
    <style>
.header .nav-links .dropdown-hover {
  position: relative;
  display: inline-block;
}

.header .nav-links .dropdown-hover .dropdown-menu {
  display: none;
  position: absolute;
  top: 100%;
  left: 0;
  background: rgba(44, 62, 80, 0.95); /* semi-transparent dark 
  border-radius: 8px; /* rounded corners 
  padding: 6px 0; /* space around links 
  min-width: 180px;
  z-index: 1000;
  box-shadow: 0 8px 20px rgba(0,0,0,0.3); /* soft, deeper shadow 
  backdrop-filter: blur(4px); /* subtle blur behind dropdown 
}

.header .nav-links .dropdown-hover .dropdown-menu a {
  display: block;
  padding: 10px 16px;
  margin: 4px 8px; /* spacing for stacked “card” look 
  color: #ecf0f1;
  text-decoration: none;
  font-size: 14px;
  border-radius: 6px; /* small rounding on each item 
  transition: background 0.2s ease, transform 0.1s ease;
}

.header .nav-links .dropdown-hover .dropdown-menu a:hover {
  background: rgba(47, 128, 237, 0.2); /* subtle blue hover 
  transform: translateX(4px); /* slight slide effect 
}

.header .nav-links .dropdown-hover:hover .dropdown-menu {
  display: block;
}

    </style>
  `;
}


export function headerAfterRender() {
  // ----------------- Active link highlight -----------------
  const updateActiveLink = () => {
    const hash = window.location.hash || '#/dashboard';
    document.querySelectorAll('.header .nav-links a').forEach(link => {
      link.classList.toggle('active', link.getAttribute('href') === hash);
    });
  };

  updateActiveLink();
  window.addEventListener('hashchange', updateActiveLink);

  // ----------------- Calendar setup -----------------
  const timeCard = document.getElementById("timeCard");
  const popup = document.getElementById("calendarPopup");
  const dateInput = document.getElementById("dateRange");

  if (timeCard && popup && dateInput) {
    const fp = typeof window.flatpickr === "function" ? window.flatpickr(dateInput, {
      mode: "range",
      dateFormat: "Y-m-d",
      onClose: (selectedDates) => {
        if (selectedDates.length === 2) popup.style.display = "none";
      }
    }) : null;

    if (!fp) {
      dateInput.placeholder = "YYYY-MM-DD to YYYY-MM-DD";
      dateInput.setAttribute("aria-label", "Date range");
    }

    timeCard.addEventListener("click", () => {
      const rect = timeCard.getBoundingClientRect();
      popup.style.top = rect.bottom + window.scrollY + "px";
      popup.style.left = rect.left + window.scrollX + "px";
      popup.style.display = "block";
      if (fp?.open) {
        fp.open();
      } else {
        dateInput.focus();
        dateInput.select();
      }
    });

    document.addEventListener("click", (e) => {
      if (!popup.contains(e.target) && e.target !== timeCard) {
        popup.style.display = "none";
      }
    });
  }

  // ----------------- Logout link -----------------
  const logoutLink = document.getElementById('logoutLink');
  const dropdown = logoutLink?.closest('.dropdown-content');

  if (logoutLink) {
    logoutLink.addEventListener('click', (e) => {
      e.preventDefault();
      if (dropdown) dropdown.style.display = "none"; // close dropdown
      navigate('#/logout'); // ✅ use your SPA router
    });
  }
}

// Management dropdown SPA navigation
document.querySelectorAll('.dropdown-hover [data-route]').forEach(link => {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    const route = link.getAttribute('href');
    navigate(route);
  });
});
*/

// header.js
import { navigate } from '../router.js';

export function renderHeader() {
  return `
    <div class="header">
      <!-- Logo -->
      <div class="logo">
        <a href="#/dashboard">
          <img src="./assets/img/logoitmax.png" alt="Itmax Logo"
               onerror="this.replaceWith(Object.assign(document.createElement('div'),{
                 className:'logoFallback',
                 innerText:'ITMAX'
               }))">
        </a>
      </div>

      <!-- Navigation -->
      <nav class="nav-links">
        <a href="#/dashboard" class="nav-link">
          <i data-lucide="house"></i>
          <span>Dashboard</span>
        </a>
        <a href="#/analytics" class="nav-link">
          <i data-lucide="bar-chart-3"></i>
          <span>Analytics</span>
        </a>
        <a href="#/notifications" id="openNotify" class="nav-link">
          <i data-lucide="bell"></i>
          <span>Notifications</span>
          <span id="notificationBadge" class="notification-badge" hidden>0</span>
        </a>
        <a href="#/inventory" class="nav-link">
          <i data-lucide="boxes"></i>
          <span>Inventory</span>
        </a>
        <a href="#/maintenance" class="nav-link">
          <i data-lucide="wrench"></i>
          <span>Maintenance</span>
        </a>

        <!-- Management dropdown -->
        <div class="nav-item dropdown-hover">
          <a href="#/management" class="nav-link">
            <i data-lucide="briefcase"></i>
            <span>Management</span>
            <i data-lucide="chevron-down" class="dropdown-indicator"></i>
          </a>
          <div class="dropdown-menu">
            <a href="#/register-ftd" data-route class="dropdown-item">
              <i data-lucide="cpu"></i>
              <span>Devices</span>
            </a>
            <a href="#/create-group" data-route class="dropdown-item">
              <i data-lucide="layers"></i>
              <span>Groups</span>
            </a>
            <a href="#/register-otbr" data-route class="dropdown-item">
              <i data-lucide="router"></i>
              <span>OTBR</span>
            </a>
            <a href="#/lamp-control" data-route class="dropdown-item">
              <i data-lucide="sliders"></i>
              <span>Control</span>
            </a>
            <a href="#/time-profile" data-route class="dropdown-item">
              <i data-lucide="clock"></i>
              <span>Time Profile</span>
            </a>
            <a href="#/ota-update" data-route class="dropdown-item">
              <i data-lucide="cloud-upload"></i>
              <span>OTA Update</span>
            </a>
          </div>
        </div>

        <a href="#/network" class="nav-link">
          <i data-lucide="network"></i>
          <span>Network</span>
        </a>
        <a href="#/lantern-overview" class="nav-link">
          <i data-lucide="lightbulb"></i>
          <span>Lantern Light</span>
        </a>
      </nav>

      <!-- Clock + user dropdown -->
      <div class="nav-right">
        <!-- Modern Clock Card -->
        <div class="modern-time-card" id="timeCard" aria-live="polite">
          <div class="time-display">
            <div class="clock-icon-wrapper">
              <i data-lucide="clock"></i>            
            </div>
            <div class="time-info">
              <div class="current-time" id="currentTime">--:--:--</div>
              <div class="current-date" id="currentDate">--- --, ----</div>
            </div>
          </div>
        </div>

        <div id="calendarPopup" class="calendar-popup" style="display:none; position:absolute;">
          <input type="text" id="dateRange" placeholder="Select date range" />
        </div>

        <!-- User Profile Dropdown -->
        <div class="dropdown user-dropdown">
          <button id="userProfileBtn" class="user-profile-btn" aria-label="User menu">
            <i data-lucide="user"></i>
          </button>
          <div class="dropdown-content user-menu">
            <div class="user-menu-header">
              <i data-lucide="user"></i>              
              <span>Account</span>
            </div>
            <a href="#/userProfile" class="dropdown-item">
              <i data-lucide="user-pen"></i>
              <span>My Profile</span>
            </a>
            <a href="#/setting" class="dropdown-item">
              <i data-lucide="settings"></i>
              <span>Settings</span>
            </a>
            <div class="dropdown-divider"></div>
            <a href="#/logout" id="logoutLink" class="dropdown-item logout-item">
              <i data-lucide="log-out"></i>
              <span>Logout</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function headerAfterRender() {
  // ----------------- Active link highlight -----------------
  const updateActiveLink = () => {
    const hash = window.location.hash || '#/dashboard';
    document.querySelectorAll('.header .nav-links a').forEach(link => {
      link.classList.toggle('active', link.getAttribute('href') === hash);
    });
  };
  updateActiveLink();
  window.addEventListener('hashchange', updateActiveLink);

  // ----------------- Live Clock Update -----------------
  const updateClock = () => {
    const now = new Date();
    const timeElement = document.getElementById('currentTime');
    const dateElement = document.getElementById('currentDate');
    
    if (timeElement && dateElement) {
      const hours = String(now.getHours()).padStart(2, '0');
      const minutes = String(now.getMinutes()).padStart(2, '0');
      const seconds = String(now.getSeconds()).padStart(2, '0');
      timeElement.textContent = `${hours}:${minutes}:${seconds}`;
      
      const options = { month: 'short', day: 'numeric', year: 'numeric' };
      dateElement.textContent = now.toLocaleDateString('en-US', options);
    }
  };
  updateClock();
  const clockInterval = setInterval(updateClock, 1000);

  // ----------------- Calendar setup -----------------
  const timeCard = document.getElementById("timeCard");
  const popup = document.getElementById("calendarPopup");
  const dateInput = document.getElementById("dateRange");

  if (timeCard && popup && dateInput) {
    const fp = typeof window.flatpickr === "function" ? window.flatpickr(dateInput, {
      mode: "range",
      dateFormat: "Y-m-d",
      onClose: (selectedDates) => {
        if (selectedDates.length === 2) popup.style.display = "none";
      }
    }) : null;

    if (!fp) {
      dateInput.placeholder = "YYYY-MM-DD to YYYY-MM-DD";
      dateInput.setAttribute("aria-label", "Date range");
    }

    timeCard.addEventListener("click", () => {
      const rect = timeCard.getBoundingClientRect();
      popup.style.top = rect.bottom + window.scrollY + "px";
      popup.style.left = rect.left + window.scrollX + "px";
      popup.style.display = "block";
      if (fp?.open) {
        fp.open();
      } else {
        dateInput.focus();
        dateInput.select();
      }
    });

    document.addEventListener("click", (e) => {
      if (!popup.contains(e.target) && e.target !== timeCard) {
        popup.style.display = "none";
      }
    });
  }

  // ----------------- Logout link -----------------
  const logoutLink = document.getElementById('logoutLink');
  if (logoutLink) {
    logoutLink.addEventListener('click', (e) => {
      e.preventDefault();
      const dropdown = logoutLink.closest('.dropdown-content');
      if (dropdown) dropdown.style.display = "none";
      navigate('#/logout');
    });
  }

  // Management dropdown SPA navigation
  document.querySelectorAll('.dropdown-hover [data-route]').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const route = link.getAttribute('href');
      navigate(route);
    });
  });

  // ----------------- Lucide icons -----------------
  // ✅ Ensure all icons are rendered after DOM is ready
  if (window.lucide) lucide.createIcons();

  // Cleanup on unmount
  return () => clearInterval(clockInterval);
}
