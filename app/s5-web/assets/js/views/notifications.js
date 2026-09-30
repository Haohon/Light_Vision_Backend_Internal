/*export function viewNotifications() {
  return `
  <section class="card" style="padding:12px">
    <h2 style="margin:6px 0 12px">Notifications</h2>
    <p>Rules → Channels → Inbox. Configure routing, dedup, quiet hours.</p>
    <button class="btn" id="openModalBtn">Create Rule</button>
    <button class="btn" onclick="document.getElementById('openNotify').click()">Open Inbox</button>
  </section>

  <!-- Modal -->
  <div class="modal" id="ruleModal">
    <div class="modal-content">
      <h3>Create New Rule</h3>
      <form id="ruleForm">
        <label for="ruleName">Rule Name:</label>
        <input type="text" id="ruleName" name="ruleName" required>

        <label for="ruleType">Rule Type:</label>
        <select id="ruleType" name="ruleType" required>
          <option value="">Select Type</option>
          <option value="alert">Alert</option>
          <option value="notification">Notification</option>
        </select>

        <label for="priority">Priority:</label>
        <select id="priority" name="priority" required>
          <option value="">Select Priority</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>

        <label for="description">Description:</label>
        <textarea id="description" name="description" rows="3"></textarea>

        <div class="actions">
          <button type="button" id="closeModalBtn">Cancel</button>
          <button type="submit">Save Rule</button>
        </div>
      </form>

      <h3>Saved Rules</h3>
      <ul id="ruleList"></ul>
    </div>
  </div>
  `;
}

viewNotifications.afterRender = function () {
  const modal = document.getElementById('ruleModal');
  const openBtn = document.getElementById('openModalBtn');
  const closeBtn = document.getElementById('closeModalBtn');
  const form = document.getElementById('ruleForm');
  const ruleList = document.getElementById('ruleList');

  const rules = JSON.parse(localStorage.getItem('rules') || '[]');
  rules.forEach(r => appendRule(r));

  openBtn.addEventListener('click', () => {
    modal.classList.add('show');
  });

  closeBtn.addEventListener('click', () => {
    modal.classList.remove('show');
    form.reset();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();

    const newRule = {
      name: document.getElementById('ruleName').value,
      type: document.getElementById('ruleType').value,
      priority: document.getElementById('priority').value,
      description: document.getElementById('description').value,
    };

    rules.push(newRule);
    localStorage.setItem('rules', JSON.stringify(rules));

    appendRule(newRule);

    form.reset();
    modal.classList.remove('show');
  });

  function appendRule(rule) {
    const li = document.createElement('li');
    li.textContent = `${rule.name} [${rule.type} - ${rule.priority}] : ${rule.description}`;
    ruleList.appendChild(li);
  }
};

*/

export function viewNotifications() {
  return `
<div id="notifications-root">
  <div class="notifications-header">
    <h1>Notifications Center</h1>
    <p>Configure rules, channels, and routing preferences</p>
  </div>

  <div class="notifications-grid">
    <div class="card">
      <div class="card-header">
        <div class="card-icon">🔔</div>
        <h2>Notification Management</h2>
      </div>
      <p class="card-description">
        Create custom notification rules to route alerts to the right channels. 
        Configure deduplication, priority levels, and quiet hours for optimal workflow management.
      </p>
      <div class="button-group">
        <button class="btn btn-primary" id="openModalBtn">
          <span>➕</span> Create Rule
        </button>
        <button class="btn btn-secondary" onclick="document.getElementById('openNotify').click()">
          <span>📬</span> Open Inbox
        </button>
      </div>
    </div>
  </div>

  <!-- Modal -->
  <div class="modal" id="ruleModal">
    <div class="modal-content">
      <h3>
        <span style="font-size: 1.5rem;">📝</span>
        Create New Rule
      </h3>
      <form id="ruleForm">
        <div class="form-group">
          <label for="ruleName">Rule Name</label>
          <input type="text" id="ruleName" name="ruleName" placeholder="e.g., Critical System Alerts" required>
        </div>

        <div class="form-group">
          <label for="ruleType">Rule Type</label>
          <select id="ruleType" name="ruleType" required>
            <option value="">Select Type</option>
            <option value="alert">🚨 Alert</option>
            <option value="notification">📢 Notification</option>
          </select>
        </div>

        <div class="form-group">
          <label for="priority">Priority Level</label>
          <select id="priority" name="priority" required>
            <option value="">Select Priority</option>
            <option value="low">🟢 Low</option>
            <option value="medium">🟡 Medium</option>
            <option value="high">🔴 High</option>
          </select>
        </div>

        <div class="form-group">
          <label for="description">Description</label>
          <textarea id="description" name="description" rows="3" placeholder="Describe when this rule should trigger..."></textarea>
        </div>

        <div class="actions">
          <button type="button" id="closeModalBtn">Cancel</button>
          <button type="submit">Save Rule</button>
        </div>
      </form>

      <h3>
        <span style="font-size: 1.5rem;">📋</span>
        Saved Rules
      </h3>
      <ul id="ruleList"></ul>
    </div>
  </div>
</div>
  `;
}

viewNotifications.afterRender = function () {
  const modal = document.getElementById('ruleModal');
  const openBtn = document.getElementById('openModalBtn');
  const closeBtn = document.getElementById('closeModalBtn');
  const form = document.getElementById('ruleForm');
  const ruleList = document.getElementById('ruleList');

  const rules = JSON.parse(localStorage.getItem('rules') || '[]');
  rules.forEach(r => appendRule(r));

  openBtn.addEventListener('click', () => {
    modal.classList.add('show');
  });

  closeBtn.addEventListener('click', () => {
    modal.classList.remove('show');
    form.reset();
  });

  // Close modal when clicking outside
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('show');
      form.reset();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();

    const newRule = {
      id: Date.now(),
      name: document.getElementById('ruleName').value,
      type: document.getElementById('ruleType').value,
      priority: document.getElementById('priority').value,
      description: document.getElementById('description').value,
      createdAt: new Date().toLocaleDateString()
    };

    rules.push(newRule);
    localStorage.setItem('rules', JSON.stringify(rules));

    appendRule(newRule);

    form.reset();
    modal.classList.remove('show');
  });

  function appendRule(rule) {
    const li = document.createElement('li');
    
    const typeClass = rule.type === 'alert' ? 'badge-alert' : 'badge-notification';
    const priorityClass = `badge-${rule.priority}`;
    
    li.innerHTML = `
      <strong>${rule.name}</strong>
      <span class="rule-badge ${typeClass}">${rule.type}</span>
      <span class="rule-badge ${priorityClass}">${rule.priority}</span>
      <br>
      <span style="color: #64748b; font-size: 0.8rem;">${rule.description || 'No description provided'}</span>
    `;
    
    ruleList.appendChild(li);
  }
};