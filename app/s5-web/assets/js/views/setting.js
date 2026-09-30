export function viewSettings() {
  return `
  <div style="display:flex; font-family: Arial, sans-serif; height:100%;">

    <!-- Settings Sidebar -->
    <nav id="settingsSidebar" style="
      width:220px;
      background-color:#f8f9fa;
      padding:20px 10px;
      display:flex;
      flex-direction:column;
      gap:10px;
      box-shadow:2px 0 5px rgba(0,0,0,0.1);
      position:fixed;
      height:100vh;
    ">
      <a href="#" data-section="account" class="settings-link" style="
        padding:12px 16px;
        border-radius:6px;
        text-decoration:none;
        color:#333;
        background:#fff;
        display:block;
        cursor:pointer;
        transition: all 0.2s;
      ">🔑 Account</a>

      <a href="#" data-section="notifications" class="settings-link" style="
        padding:12px 16px;
        border-radius:6px;
        text-decoration:none;
        color:#333;
        background:#fff;
        display:block;
        cursor:pointer;
        transition: all 0.2s;
      ">🔔 Notifications</a>

      <a href="#" data-section="security" class="settings-link" style="
        padding:12px 16px;
        border-radius:6px;
        text-decoration:none;
        color:#333;
        background:#fff;
        display:block;
        cursor:pointer;
        transition: all 0.2s;
      ">🛡️ Security</a>

      <a href="#" data-section="privacy" class="settings-link" style="
        padding:12px 16px;
        border-radius:6px;
        text-decoration:none;
        color:#333;
        background:#fff;
        display:block;
        cursor:pointer;
        transition: all 0.2s;
      ">🔒 Privacy</a>

      <a href="#" data-section="system" class="settings-link" style="
        padding:12px 16px;
        border-radius:6px;
        text-decoration:none;
        color:#333;
        background:#fff;
        display:block;
        cursor:pointer;
        transition: all 0.2s;
      ">⚙️ System</a>
    </nav>

    <!-- Main Settings Content -->
    <div id="settingsContent" style="margin-left:240px; padding:20px; flex:1;">
      <h2>Settings</h2>
      <p>Select a setting from the sidebar to get started.</p>
    </div>
  </div>

  <script>
    // Attach hover effect dynamically
    document.querySelectorAll("#settingsSidebar .settings-link").forEach(link => {
      link.addEventListener("mouseover", () => {
        if (!link.classList.contains("active")) {
          link.style.background = "#e2e6ea";
        }
      });
      link.addEventListener("mouseout", () => {
        if (!link.classList.contains("active")) {
          link.style.background = "#fff";
        }
      });

      // On click -> activate
      link.addEventListener("click", e => {
        e.preventDefault();
        document.querySelectorAll("#settingsSidebar .settings-link").forEach(l => {
          l.classList.remove("active");
          l.style.background = "#fff";
          l.style.color = "#333";
          l.style.fontWeight = "normal";
        });

        link.classList.add("active");
        link.style.background = "#007bff";
        link.style.color = "#fff";
        link.style.fontWeight = "bold";

        // update right content
        const section = link.getAttribute("data-section");
        const content = document.getElementById("settingsContent");
        content.innerHTML = "<h2>" + section.charAt(0).toUpperCase() + section.slice(1) + " Settings</h2><p>Content for " + section + " goes here.</p>";
      });
    });
  </script>
  `;
}
