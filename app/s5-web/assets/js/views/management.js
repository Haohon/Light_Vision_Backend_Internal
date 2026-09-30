

import { navigate } from '../router.js';

export function viewManagement() {
  return `
<section class="management-dashboard">
  <div class="management-header">
    <div>
      <span class="management-eyebrow">Operations</span>
      <h1>Device Management</h1>
    </div>
  </div>

  <div class="dashboard">
    
    <!-- Devices -->
    <div class="card management-panel">
      <div class="panel-heading">
        <div>
          <h3><i data-lucide="microchip"></i> Devices (FTD)</h3>
        </div>
      </div>
      <div class="panel-metric">
        <strong><i data-lucide="cpu"></i></strong>
        <span>FTD Devices</span>
      </div>

      <div class="card-grid">
        <button class="card-action card-action--primary" id="btnRegisterFtd" type="button"><i data-lucide="plus"></i> Register</button>
        <button class="card-action" id="btnCommFtd" type="button"><i data-lucide="network"></i> Commission</button>
        <button class="card-action" id="btnCommissionHistory" type="button"><i data-lucide="history"></i> History</button>
        <button class="card-action" id="btnRegisterLantern" type="button"><i data-lucide="badge-plus"></i> Lantern</button>
      </div>
    </div>

    <!-- Groups Section -->
    <div class="card management-panel">
      <div class="panel-heading">
        <div>
          <h3><i data-lucide="layers"></i> Groups</h3>
        </div>
      </div>
      <div class="panel-metric">
        <strong><i data-lucide="layers"></i></strong>
        <span>Groups</span>
      </div>

      <div class="card-grid">
        <button class="card-action card-action--primary" id="btnCreateEditGroup" type="button"><i data-lucide="badge-plus"></i> Create / Edit</button>
        <button class="card-action" id="btnAssignFTDs" type="button"><i data-lucide="link"></i> Assign FTDs</button>
        <button class="card-action" id="btnScheduleCmd" type="button"><i data-lucide="calendar-clock"></i> Schedule</button>
      </div>
    </div>

    <!-- OTBR -->
    <div class="card management-panel">
      <div class="panel-heading">
        <div>
          <h3><i data-lucide="router"></i> OTBR</h3>
        </div>
      </div>
      <div class="panel-metric">
        <strong><i data-lucide="router"></i></strong>
        <span>OTBR</span>
      </div>

      <div class="card-grid">
        <button class="card-action card-action--primary" id="btn-register-otbr" type="button"><i data-lucide="plus"></i> Register</button>
        <button class="card-action" id="btn-ota-update" type="button"><i data-lucide="cloud-upload"></i> OTA Update</button>
        <button class="card-action" id="btn-edit" type="button"><i data-lucide="file-pen-line"></i> Edit Dataset</button>
        <button class="card-action" id="btn-restart" type="button"><i data-lucide="refresh-cw"></i> Restart</button>
      </div>
    </div>

    <!-- Control -->
    <div class="card management-panel control-panel">
      <div class="panel-heading">
        <div>
          <h3><i data-lucide="sliders-horizontal"></i> Control</h3>
        </div>
      </div>
      <div class="panel-metric">
        <strong><i data-lucide="zap"></i></strong>
        <span>Control</span>
      </div>
      <div class="card-grid card-grid--single">
        <button class="card-action card-action--primary" id="btn-full-control-panel" type="button"><i data-lucide="cog"></i> Full Control</button>
      </div>
    </div>

    <!-- Time Profiles -->
    <div class="card management-panel full-width">
      <div class="panel-heading">
        <div>
          <h3><i data-lucide="clock"></i> Time Profiles</h3>
        </div>
      </div>
      <div class="panel-metric">
        <strong><i data-lucide="clock"></i></strong>
        <span>Profiles</span>
      </div>

      <div class="card-grid card-grid--wide">
        <button class="card-action card-action--primary" id="btn-profile-editor" type="button"><i data-lucide="user-pen"></i> Profile Editor</button>
        <button class="card-action" type="button"><i data-lucide="tag"></i> Assign to Node / Group</button>
        <button class="card-action" type="button"><i data-lucide="send"></i> Distribute / Schedule</button>
      </div>
    </div>

  </div>

  <!-- Group Modal -->
  <div id="groupModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="groupModalTitle">
    <div class="modal-content">
      <button id="closeGroupModal" class="close-btn" type="button" aria-label="Close group form">
        <i data-lucide="x"></i>
      </button>
      <h3 id="groupModalTitle">Create / Edit Group</h3>
      <form id="groupForm">
        <div>
          <label for="groupName">Group Name</label>
          <input type="text" id="groupName" placeholder="Enter group name" required />
        </div>
        <div>
          <label>Select Devices</label>
          <div id="groupNodeSelector"></div>
        </div>
        <button type="submit">Save Group</button>
      </form>
    </div>
  </div>

</section>
  `;
}


// afterRender logic
viewManagement.afterRender = function () {
  const groups = {};
  
  // Navigate buttons
  document.getElementById('btnRegisterFtd')?.addEventListener('click', () => navigate('#/register-ftd'));
  document.getElementById('btnCommFtd')?.addEventListener('click', () => navigate('#/commission-ftd'));
  document.getElementById('btn-full-control-panel')?.addEventListener('click', (e) => { e.preventDefault(); navigate('#/lamp-control'); });
  document.getElementById('btn-profile-editor')?.addEventListener('click', (e) => { e.preventDefault(); navigate('#/time-profile'); });
  document.getElementById('btn-register-otbr')?.addEventListener('click', () => navigate('#/register-otbr'));
  document.getElementById('btn-ota-update')?.addEventListener('click', () => navigate('#/ota-update'));
  document.getElementById('btnCommissionHistory')?.addEventListener('click', () => navigate('#/commission-history'));
  document.getElementById('btnRegisterLantern')?.addEventListener('click', () => navigate('#/register-lantern'));

  document.getElementById('btnCreateEditGroup').addEventListener('click', () => {
    //window.location.href = "#/group-management"; // or whatever your hash route is
    window.location.href = "#/create-group";
  });
  
  // Groups Modal logic
  const modal = document.getElementById('groupModal');
  //const openBtn = document.getElementById('btnCreateEditGroup');
  const closeBtn = document.getElementById('closeGroupModal');
  const form = document.getElementById('groupForm');
  const groupsTbody = document.getElementById('groupsTableBody');

  //openBtn?.addEventListener('click', () => { populateNodeSelector(); modal.classList.add('show'); });
  closeBtn?.addEventListener('click', () => { modal.classList.remove('show'); form.reset(); });

  // Close modal when clicking outside
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('show');
      form.reset();
    }
  });

  function populateNodeSelector() {
    const container = document.getElementById('groupNodeSelector');
    container.innerHTML = '';
    container.innerHTML = '<div class="empty-selector">No devices loaded on this page.</div>';
  }

  // Group Form submit
  form?.addEventListener('submit', e => {
    e.preventDefault();
    const name = document.getElementById('groupName').value.trim();
    const selectedNodes = Array.from(document.querySelectorAll('#groupNodeSelector input[type="checkbox"]:checked')).map(cb => cb.value);
    if (!name) { alert('Group name is required'); return; }

    groups[name] = { devices: selectedNodes, scheduledCommands: groups[name]?.scheduledCommands || [] };
    renderGroupsTable();
    modal.classList.remove('show');
    form.reset();
  });

  function renderGroupsTable() {
    if (!groupsTbody) return;
    groupsTbody.innerHTML = '';
    Object.entries(groups).forEach(([name, data]) => {
      const row = groupsTbody.insertRow();
      row.insertCell(0).textContent = name;
      row.insertCell(1).textContent = data.devices.length ? data.devices.join(', ') : '-';

      // Display scheduled commands
      const cmdCell = row.insertCell(2);
      if (data.scheduledCommands && data.scheduledCommands.length) {
        cmdCell.innerHTML = data.scheduledCommands
          .map(c => `${c.action} @ ${new Date(c.time).toLocaleString()}`)
          .join('<br>');
      } else {
        cmdCell.textContent = '-';
      }

      // Click to edit group
      row.addEventListener('click', () => {
        document.getElementById('groupName').value = name;
        populateNodeSelector();
        data.devices.forEach(id => {
          const cb = document.getElementById(`node_${id}`);
          if (cb) cb.checked = true;
        });
        modal.classList.add('show');
      });
    });
  }

  renderGroupsTable();

  // Other buttons
  document.getElementById('btnAssignFTDs')?.addEventListener('click', () => alert('Assign FTDs functionality to be implemented'));
  document.getElementById('btnBulkMove')?.addEventListener('click', () => alert('Bulk Move Group functionality to be implemented'));
  document.getElementById('btn-restart')?.addEventListener('click', () => alert('Restart Service functionality to be implemented'));
  document.getElementById('btn-edit')?.addEventListener('click', () => alert('Edit Dataset functionality to be implemented'));


  // -------------------- Schedule Command Modal --------------------
  document.getElementById('scheduleModal')?.remove();
  const scheduleModalHTML = `
    <div id="scheduleModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="scheduleModalTitle">
      <div class="modal-content">
        <button id="closeScheduleModal" class="close-btn" type="button" aria-label="Close schedule form">
          <i data-lucide="x"></i>
        </button>
        <h3 id="scheduleModalTitle">Schedule Command</h3>
        <form id="scheduleForm">
          <div>
            <label for="scheduleGroup">Select Group</label>
            <select id="scheduleGroup" required></select>
          </div>
          <div>
            <label for="scheduleTime">Activation Time</label>
            <input type="datetime-local" id="scheduleTime" required />
          </div>
          <button type="submit">Schedule</button>
        </form>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', scheduleModalHTML);

  const scheduleModal = document.getElementById('scheduleModal');
  const openScheduleBtn = document.getElementById('btnScheduleCmd');
  const closeScheduleBtn = document.getElementById('closeScheduleModal');
  const scheduleForm = document.getElementById('scheduleForm');
  const scheduleGroupSelect = document.getElementById('scheduleGroup');
  const scheduleTimeInput = document.getElementById('scheduleTime');

  openScheduleBtn?.addEventListener('click', () => {
    const groupNames = Object.keys(groups);
    if (!groupNames.length) return alert('No groups available');

    scheduleGroupSelect.innerHTML = '';
    groupNames.forEach(name => {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      scheduleGroupSelect.appendChild(option);
    });

    scheduleTimeInput.value = '';
    scheduleModal.classList.add('show');
  });

  closeScheduleBtn?.addEventListener('click', () => {
    scheduleModal.classList.remove('show');
  });

  scheduleForm?.addEventListener('submit', e => {
    e.preventDefault();
    const groupName = scheduleGroupSelect.value;
    const scheduleTime = scheduleTimeInput.value;
    if (!groupName || !scheduleTime) return alert('Group and time are required');

    groups[groupName].scheduledCommands = groups[groupName].scheduledCommands || [];
    groups[groupName].scheduledCommands.push({ time: scheduleTime, action: 'activate' });

    renderGroupsTable();
    scheduleModal.classList.remove('show');
  });

  // Close modal when clicking outside content
  scheduleModal.addEventListener('click', (e) => {
    if (e.target === scheduleModal) {
      scheduleModal.classList.remove('show');
    }
  });

  if (window.lucide) {
    lucide.createIcons({
      width: 20,
      height: 20
    });
  }
};
