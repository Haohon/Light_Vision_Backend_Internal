// findme-mapbox.js
document.addEventListener('DOMContentLoaded', () => {
  const socket = io();

  //mapboxgl.accessToken = 'YOUR_MAPBOX_ACCESS_TOKEN'; // <-- replace with token

  const map = new mapboxgl.Map({
    container: 'map', // id of your map div
    style: 'mapbox://styles/mapbox/light-v11',
    center: [101.67, 3.07], // lon, lat (Mapbox uses [lng, lat] order!)
    zoom: 15
  });

  const markers = {};
  const streetViewOpened = {};

  socket.on('findme', (data) => {
    console.log('[Socket] findme received:', data);

    const rawId = data.node_id || 'UNKNOWN';
    const nodeId = rawId.startsWith('0x') ? rawId.slice(2) : rawId;
    const lat = parseFloat(data.lat);
    const lon = parseFloat(data.lon);
    const fallback = data._fallback || false;

    if (isNaN(lat) || isNaN(lon) || lat === 0 || lon === 0) {
      console.warn(`[FindMe] Invalid lat/lon for ${nodeId}:`, lat, lon);
      return;
    }

    const position = [lon, lat]; // Mapbox requires [lng, lat]
    const labelHtml = `<strong>${nodeId}</strong>${fallback ? ' (Fallback)' : ''}`;

    // Create marker if not exists
    if (!markers[nodeId]) {
      markers[nodeId] = new mapboxgl.Marker({
        color: fallback ? 'blue' : 'red' // fallback = blue, normal = red
      })
        .setLngLat(position)
        .setPopup(new mapboxgl.Popup().setHTML(labelHtml))
        .addTo(map)
        .togglePopup();
    } else {
      markers[nodeId].setLngLat(position);
      markers[nodeId].getPopup().setHTML(labelHtml);
    }

    // Pan to new position
    map.flyTo({ center: position, essential: true });

    // Open Google Street View once per node
    if (!streetViewOpened[nodeId]) {
      const streetViewURL = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;
      console.log(`[StreetView] Opening for ${nodeId}: ${streetViewURL}`);
      const opened = window.open(streetViewURL, '_blank');
      if (!opened) {
        console.warn('[StreetView] Popup blocked — allow popups for this site.');
      }
      streetViewOpened[nodeId] = true;
    }
  });
});
