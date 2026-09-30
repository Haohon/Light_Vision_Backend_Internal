import { renderHeader, headerAfterRender } from './components/header.js';
import { renderFooter } from './components/footer.js';
import { initDrawerBindings, renderDrawer } from './components/drawer.js';
import { initRouter } from './router.js';
import { getMapboxAccessToken } from './config.js';

if (!window.mapboxgl) {
  throw new Error('Mapbox GL failed to load');
}
window.mapboxgl.accessToken = getMapboxAccessToken();

function applyDynamicHeights(){
  const header = document.querySelector('header');
  const footer = document.querySelector('footer');
  const root = document.documentElement;
  root.style.setProperty('--header-h', (header?.offsetHeight || 64) + 'px');
  root.style.setProperty('--footer-h', (footer?.offsetHeight || 28) + 'px');
}

function boot(){
  
  // Mount static chrome
  document.getElementById('app-header').innerHTML = renderHeader();
  document.getElementById('app-footer').innerHTML = renderFooter();
  document.getElementById('app-drawer').innerHTML = renderDrawer();

    // ✅ Init header events AFTER header is mounted
  headerAfterRender();
  initDrawerBindings();

  // Resize vars
  applyDynamicHeights();
  window.addEventListener('resize', applyDynamicHeights);

  // Init router (defaults to #/dashboard)
  initRouter();
}
boot();
