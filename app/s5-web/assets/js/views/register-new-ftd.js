// file: s5-web/assets/js/views/registernew-ftd.js

export function viewRegisterNewFTD() {
    return `
    <style>
    .ftd-container{max-width:1200px;width:100%;background:#f9f9f9;padding:20px;border-radius:12px;box-shadow:0 4px 10px rgba(0,0,0,0.1);margin:20px auto;font-family:Arial, sans-serif}
    h2,h3{text-align:center;margin-bottom:20px}
    form{display:flex;flex-direction:column;gap:12px}
    label{font-weight:bold}
    input,select{padding:6px;border-radius:6px;border:1px solid #ccc;width:100%;box-sizing:border-box}
    .form-row{display:flex;gap:10px}
    .form-row div{flex:1}
    button{padding:8px;border-radius:6px;border:none;cursor:pointer;font-size:14px;color:#fff;background:#265d73;flex:1}
    #status{margin-top:6px;min-height:18px;color:green}
    #mqtt-status{margin-top:6px;font-weight:bold}
    table{width:100%;border-collapse:collapse;margin-top:12px;text-align:center}
    th,td{padding:8px;border:1px solid #ddd;font-size:14px}
    thead{background:#e0e0e0}
    #ftdFilter{width:100%;padding:6px;margin-bottom:10px;font-size:14px;border-radius:6px;border:1px solid #ccc;box-sizing:border-box}
    #pagination button{margin:0 2px;padding:4px 8px;border-radius:6px;border:none;cursor:pointer}
    #pagination button:disabled{background:#ccc;cursor:default}
    @media(max-width:600px){.form-row{flex-direction:column} table th,table td{font-size:12px;padding:6px} button{width:100%}}
  </style>

  <div class="ftd-container">
    <h2>Register FTD Device</h2>

    <label for="otbrid">Target OTBR:</label>
    <select id="otbrid" name="otbrid" required></select>

    <form id="ftdForm">
      <label for="eui64">EUI-64:</label>
      <input type="text" id="eui64" name="eui64" required placeholder="e.g., 5ccf7fa123456789" />

      <div class="form-row">
        <div>
          <label for="nodeid">Node ID:</label>
          <input type="text" id="nodeid" name="nodeid" required placeholder="e.g., FAFF" />
        </div>
        <div>
          <label for="groupid">Group ID:</label>
          <input type="text" id="groupid" name="groupid" required placeholder="e.g., A5" />
        </div>
      </div>

      <div class="form-row">
        <div>
          <label for="lat">Latitude:</label>
          <input type="number" step="0.000001" id="lat" name="lat" placeholder="e.g., 3.123456" />
        </div>
        <div>
          <label for="lon">Longitude:</label>
          <input type="number" step="0.000001" id="lon" name="lon" placeholder="e.g., 101.654321" />
        </div>
      </div>

      <button type="submit">Register</button>
    </form>

    <!-- Confirmation Modal -->
    <div id="confirmModal" class="modal" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.4); justify-content:center; align-items:center; z-index:1000;">
      <div class="modal-content" style="background:white; padding:20px; border-radius:8px; max-width:400px; width:90%;">
        <h3 id="confirmText">Confirm action</h3>
        <label for="confirmPassword">Enter Password:</label>
        <input type="password" id="confirmPassword" style="width:100%; padding:6px; margin:8px 0; border-radius:4px; border:1px solid #ccc;" />
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:12px;">
          <button id="confirmYes" style="background:#2196f3; color:white;">Yes</button>
          <button id="confirmCancel" style="background:#ccc;">Cancel</button>
        </div>
      </div>
    </div>


    <div id="status"></div>
    <div id="mqtt-status">Waiting for FTD response...</div>

    <hr>

    <h3>Registered FTD List</h3>
    <input type="text" id="ftdFilter" placeholder="Filter by OTBR / Group / Node / Status" />

    <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>EUI64</th>
            <th>Node ID</th>
            <th>Group ID</th>
            <th>OTBR ID</th>
            <th>Status</th>
            <th>Lat</th>
            <th>Lon</th>
            <th>Registered Time</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="ftdTableBody"></tbody>
      </table>
    </div>

    <div id="pagination"></div>
  </div>
  `;
}