

// File: s5-web/assets/js/pages/group-lantern.js

// export function initGroupTarget({ apiBase, showToast }) {
//   const groupInput = document.getElementById("group_target_value");
//   const groupBtn   = document.getElementById("groupTargetBtn");
//   const sidebar    = document.getElementById("groupEuiSidebar");
//   const euiListEl  = document.getElementById("groupEuiList");
//   const closeBtn   = document.getElementById("closeGroupSidebar");
//   const container  = document.querySelector(".timeprofile-container");

//   const cmdTypeEl = document.getElementById("cmd_target_type");
//   const cmdValEl  = document.getElementById("cmd_target_value");

//   if (!groupInput || !groupBtn || !sidebar || !euiListEl || !container) {
//     console.warn("[groupTarget] Missing required DOM elements");
//     // ✅ Return a safe API so caller won't crash
//     return {
//       showGroupSidebar: async () => {},
//       closeSidebar: () => {},
//       setGroupTarget: () => {},
//     };
//   }

//   function setGroupTarget(groupIdRaw) {
//     const groupId = String(groupIdRaw || "").trim().toUpperCase();
//     if (cmdTypeEl) cmdTypeEl.value = groupId ? "group_id" : "";
//     if (cmdValEl)  cmdValEl.value  = groupId || "";
//     return groupId;
//   }

//   async function fetchLanterns(groupId) {
//     if (!groupId) return [];
//     try {
//       const res = await fetch(
//         `${apiBase}/api/time_profile/group/${encodeURIComponent(groupId)}/eui64s`,
//         { cache: "no-store" }
//       );

//       if (!res.ok) {
//         showToast(`Failed to fetch lanterns for group ${groupId}`, true);
//         return [];
//       }

//       const data = await res.json();
//       return Array.isArray(data) ? data : [];
//     } catch (e) {
//       console.error("[groupTarget] fetchLanterns error:", e);
//       showToast("Error fetching lanterns.", true);
//       return [];
//     }
//   }

//   async function showGroupSidebar(groupIdRaw) {
//     const groupId = setGroupTarget(groupIdRaw); // ✅ also sets cmd_target_*
//     const lanterns = await fetchLanterns(groupId);

//     euiListEl.innerHTML = "";

//     if (!lanterns.length) {
//       euiListEl.innerHTML = "<p>No lanterns found for this group.</p>";
//       sidebar.classList.add("show");
//       container.classList.add("sidebar-open");
//       return;
//     }

//     const table = document.createElement("table");
//     table.classList.add("sidebar-table");

//     table.innerHTML = `
//       <thead>
//         <tr>
//           <th>Lantern ID</th>
//           <th>EUI64</th>
//           <th>OTBR ID</th>
//         </tr>
//       </thead>
//     `;

//     const tbody = document.createElement("tbody");
//     lanterns.forEach((lantern) => {
//       const tr = document.createElement("tr");
//       tr.innerHTML = `
//         <td>${lantern.lantern_id || "-"}</td>
//         <td>${lantern.eui64?.toUpperCase() || "-"}</td>
//         <td>${lantern.otbr_id || "-"}</td>
//       `;
//       tbody.appendChild(tr);
//     });

//     table.appendChild(tbody);
//     euiListEl.appendChild(table);

//     sidebar.classList.add("show");
//     container.classList.add("sidebar-open");
//   }

//   function closeSidebar() {
//     sidebar.classList.remove("show");
//     container.classList.remove("sidebar-open");
//   }

//   // ✅ ONLY ONE place binds the group button (avoid double-binding)
//   groupBtn.addEventListener("click", async () => {
//     const groupId = groupInput.value.trim();
//     if (!groupId) {
//       showToast("Please enter a Group ID.", true);
//       return;
//     }
//     await showGroupSidebar(groupId);
//   });

//   closeBtn?.addEventListener("click", closeSidebar);

//   // ✅ Return API so time_profile.js can call it if needed
//   return { showGroupSidebar, closeSidebar, setGroupTarget };
// }


// File: s5-web/assets/js/pages/group-lantern.js

// export function initGroupTarget({ apiBase, showToast }) {
//   const groupInput = document.getElementById('group_target_value');
//   const groupBtn   = document.getElementById('groupTargetBtn');
//   const sidebar    = document.getElementById('groupEuiSidebar');
//   const euiListEl  = document.getElementById('groupEuiList');
//   const closeBtn   = document.getElementById('closeGroupSidebar');
//   const container  = document.querySelector('.timeprofile-container');

//   if (!groupInput || !groupBtn || !sidebar || !euiListEl || !container) {
//     console.warn('[groupTarget] Missing required DOM elements');
//     return;
//   }

//   // ======================
//   // Fetch lanterns by group
//   // ======================
//   async function fetchLanterns(groupId) {
//     if (!groupId) return [];

//     try {
//       const res = await fetch(
//         `${apiBase}/api/time_profile/group/${encodeURIComponent(groupId)}/eui64s`,
//         { cache: 'no-store' }
//       );

//       if (!res.ok) {
//         showToast(`Failed to fetch lanterns for group ${groupId}`, true);
//         return [];
//       }

//       const data = await res.json();
//       return Array.isArray(data) ? data : [];
//     } catch (e) {
//       console.error('[groupTarget] fetchLanterns error:', e);
//       showToast('Error fetching lanterns.', true);
//       return [];
//     }
//   }

//   // ======================
//   // Render sidebar table
//   // ======================
//   async function showGroupSidebar(groupId) {
//     const lanterns = await fetchLanterns(groupId);
//     euiListEl.innerHTML = '';

//     if (!lanterns.length) {
//       euiListEl.innerHTML = '<p>No lanterns found for this group.</p>';
//       return;
//     }

//     const table = document.createElement('table');
//     table.classList.add('sidebar-table');

//     table.innerHTML = `
//       <thead>
//         <tr>
//           <th>Lantern ID</th>
//           <th>EUI64</th>
//           <th>OTBR ID</th>
//         </tr>
//       </thead>
//     `;

//     const tbody = document.createElement('tbody');

//     lanterns.forEach(lantern => {
//       const tr = document.createElement('tr');
//       tr.innerHTML = `
//         <td>${lantern.lantern_id || '-'}</td>
//         <td>${lantern.eui64?.toUpperCase() || '-'}</td>
//         <td>${lantern.otbr_id || '-'}</td>
//       `;
//       tbody.appendChild(tr);
//     });

//     table.appendChild(tbody);
//     euiListEl.appendChild(table);

//     // Show sidebar
//     sidebar.classList.add('show');
//     container.classList.add('sidebar-open');
//   }

//   // ======================
//   // Open sidebar
//   // ======================
//   groupBtn.addEventListener('click', async () => {
//     const groupId = groupInput.value.trim();
//     if (!groupId) {
//       showToast('Please enter a Group ID.', true);
//       return;
//     }

//     await showGroupSidebar(groupId);
//   });

//   // ======================
//   // Close sidebar (✕ button)
//   // ======================
//   closeBtn?.addEventListener('click', () => {
//     sidebar.classList.remove('show');
//     container.classList.remove('sidebar-open');
//   });
// }

  /*
  async function showGroupSidebar(groupId) {
    const lanterns = await fetchLanterns(groupId);

    // Clear previous content
    euiListEl.innerHTML = '';

    if (lanterns.length === 0) {
      euiListEl.innerHTML = '<p>No lanterns found for this group.</p>';
    } else {
      // Create table
      const table = document.createElement('table');
      table.classList.add('sidebar-table');

      // Table header
      const thead = document.createElement('thead');
      thead.innerHTML = `
        <tr>
          <th>Lantern ID</th>
          <th>EUI64</th>
          <th>OTBR ID</th>
        </tr>
      `;
      table.appendChild(thead);

      // Table body
      const tbody = document.createElement('tbody');
      lanterns.forEach(lantern => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${lantern.lantern_id || '-'}</td>
          <td>${lantern.eui64.toUpperCase()}</td>
          <td>${lantern.otbr_id || '-'}</td>
        `;
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);

      euiListEl.appendChild(table);
    }

    // Show sidebar
    sidebar.style.display = 'block';
  }

  groupBtn.addEventListener('click', async () => {
    const groupId = groupInput.value.trim();
    if (!groupId) {
      showToast('Please enter a Group ID.', true);
      return;
    }
    await showGroupSidebar(groupId);
  });
}
*/

// File: s5-web/assets/js/views/group-lantern.js

export function initGroupTarget({ apiBase, showToast }) {
  const groupInput = document.getElementById("group_target_value");
  const groupBtn   = document.getElementById("groupTargetBtn");
  const sidebar    = document.getElementById("groupEuiSidebar");
  const euiListEl  = document.getElementById("groupEuiList");
  const closeBtn   = document.getElementById("closeGroupSidebar");
  const container  = document.querySelector(".timeprofile-container");

  const cmdTypeEl = document.getElementById("cmd_target_type");
  const cmdValEl  = document.getElementById("cmd_target_value");

  if (!groupInput || !groupBtn || !sidebar || !euiListEl || !container) {
    console.warn("[groupTarget] Missing required DOM elements");
    // ✅ Return a safe API so caller won't crash
    return {
      showGroupSidebar: async () => {},
      closeSidebar: () => {},
      setGroupTarget: () => {},
    };
  }

  function setGroupTarget(groupIdRaw) {
    const groupId = String(groupIdRaw || "").trim().toUpperCase();
    if (cmdTypeEl) cmdTypeEl.value = groupId ? "group_id" : "";
    if (cmdValEl)  cmdValEl.value  = groupId || "";
    return groupId;
  }

  async function fetchLanterns(groupId) {
    if (!groupId) return [];
    try {
      const res = await fetch(
        `${apiBase}/api/time_profile/group/${encodeURIComponent(groupId)}/eui64s`,
        { cache: "no-store" }
      );

      if (!res.ok) {
        showToast(`Failed to fetch lanterns for group ${groupId}`, true);
        return [];
      }

      const data = await res.json();
      return Array.isArray(data) ? data : [];
    } catch (e) {
      console.error("[groupTarget] fetchLanterns error:", e);
      showToast("Error fetching lanterns.", true);
      return [];
    }
  }

  async function showGroupSidebar(groupIdRaw) {
    const groupId = setGroupTarget(groupIdRaw); // ✅ also sets cmd_target_*
    const lanterns = await fetchLanterns(groupId);

    euiListEl.innerHTML = "";

    if (!lanterns.length) {
      euiListEl.innerHTML = "<p>No lanterns found for this group.</p>";
      sidebar.classList.add("show");
      container.classList.add("sidebar-open");
      return;
    }

    const table = document.createElement("table");
    table.classList.add("sidebar-table");

    table.innerHTML = `
      <thead>
        <tr>
          <th>Lantern ID</th>
          <th>EUI64</th>
          <th>OTBR ID</th>
        </tr>
      </thead>
    `;

    const tbody = document.createElement("tbody");
    lanterns.forEach((lantern) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${lantern.lantern_id || "-"}</td>
        <td>${lantern.eui64?.toUpperCase() || "-"}</td>
        <td>${lantern.otbr_id || "-"}</td>
      `;
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    euiListEl.appendChild(table);

    sidebar.classList.add("show");
    container.classList.add("sidebar-open");
  }

  function closeSidebar() {
    sidebar.classList.remove("show");
    container.classList.remove("sidebar-open");
  }

  // ✅ ONLY ONE place binds the group button (avoid double-binding)
  groupBtn.onclick = async () => {
    const raw = groupInput.value.trim();
    if (!raw) {
      showToast("Please enter a Group ID.", true);
      return;
    }

    const normalized = raw.toUpperCase();
    await showGroupSidebar(normalized);

    window.dispatchEvent(
      new CustomEvent("tp:group-selected", { detail: { groupId: normalized } })
    );
  };

  return {
    showGroupSidebar,
    closeSidebar,
    setGroupTarget,
  };
}
