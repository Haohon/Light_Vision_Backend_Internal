// file: s5-web/assets/js/router.js
import { viewDashboard } from './views/dashboard.js';
import { viewManagement } from './views/management.js';
import { viewAnalytics } from './views/analytics.js';
import { viewNotifications } from './views/notifications-workspace.js';
import { viewMaintenance } from './views/maintenance.js';
import { viewInventory } from './views/inventory.js';
import { viewNetwork } from './views/network.js';
import { viewLanternOverview } from './views/lantern-overview.js';
import { viewRegisterOtbr } from './views/register-otbr.js';
import { viewRegisterFtd } from './views/register-ftd.js';
import { viewLampControl } from './views/lamp-control.js';
import { viewTimeProfile } from './views/time-profile-v2.js';
import { viewCommission } from './views/commission.js';
import { viewLogout } from './views/logout.js';
import { viewSettings } from './views/setting.js';
import { viewUserProfile } from './views/user-profile.js';
import { commissionHistory } from './views/commission-history.js'; 
//import { viewGroupManagement } from './views/group-management.js';
import { viewRegisterLantern } from './views/register-lantern.js';
import { viewCreateGroup } from './views/create-group.js';
import { viewOtaUpdate } from './views/ota-update.js';

const routes = {
  '#/dashboard': viewDashboard,
  '#/management': viewManagement,
  '#/analytics': viewAnalytics,
  '#/notifications': viewNotifications,
  '#/maintenance': viewMaintenance,
  '#/inventory': viewInventory,
  '#/network': viewNetwork,
  '#/lantern-overview': viewLanternOverview,
  '#/register-otbr': viewRegisterOtbr,
  '#/register-ftd': viewRegisterFtd,
  '#/lamp-control': viewLampControl,
  '#/time-profile': viewTimeProfile,
  '#/commission-ftd': viewCommission,
  '#/logout': viewLogout,
  '#/setting': viewSettings,
  '#/userProfile': viewUserProfile,
  '#/commission-history': commissionHistory,
  //'#/group-management': viewGroupManagement,
  '#/create-group': viewCreateGroup,
  '#/register-lantern': viewRegisterLantern,
  '#/ota-update': viewOtaUpdate
};

function setActiveTab(hash) {
  const tabs = document.querySelectorAll('.navcard');
  tabs.forEach(t => t.classList.remove('active'));

  const map = {
    '#/dashboard': 'DASHBOARD',
    '#/management': 'MANAGEMENT',
    '#/analytics': 'ANALYTICS',
    '#/notifications': 'NOTIFICATION',
    '#/maintenance': 'MAINTENANCE',
    '#/inventory': 'INVENTORY',
    '#/network': 'NETWORK',
    '#/lantern-overview': 'LANTERN LIGHT',
    '#/register-otbr': 'REGISTER OTBR',
    '#/register-ftd': 'REGISTER FTD',
    '#/lamp-control': 'LAMP CONTROL',
    '#/time-profile': 'TIME PROFILE',
    '#/commission-ftd': 'COMMISSION FTD',
    '#/ota-update': 'OTA UPDATE',
    //'#/group-management': 'GROUP MANAGEMENT',
    '#/create-group': 'CREATE GROUP',
    '#/logout': 'LOGOUT',
  };

  const label = map[hash] || 'DASHBOARD';
  [...tabs].find(t => t.textContent.trim() === label)?.classList.add('active');
}

export function navigate(hash) {
  window.location.hash = hash;
}

function runRouteCleanup(name) {
  const cleanup = window[name];
  window[name] = null;
  if (typeof cleanup !== 'function') return;

  try {
    cleanup();
  } catch (err) {
    console.warn(`[router] ${name} failed:`, err);
  }
}

export function initRouter() {
  const render = () => {
    let hash = window.location.hash;
    let routeHash = hash.split('?')[0].replace(/\/$/, '');

    // ✅ Redirect to dashboard if no hash or invalid hash
    if (!routeHash || !routes[routeHash]) {
      hash = '#/dashboard';
      routeHash = hash;
      window.location.hash = hash;
    }

    const View = routes[routeHash];
    runRouteCleanup('__S5_DASHBOARD_CLEANUP__');
    runRouteCleanup('__S5_NETWORK_WORKSPACE_CLEANUP__');
    runRouteCleanup('__S5_LANTERN_OVERVIEW_CLEANUP__');
    document.getElementById('app-main').innerHTML = View(); // render HTML

    if (typeof View.afterRender === 'function') {
      View.afterRender();
    }

    setActiveTab(routeHash);
  };

  window.addEventListener('hashchange', render);
  render(); // run once on load
}
