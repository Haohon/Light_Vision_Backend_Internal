export function lanternOverviewTemplate() {
  return `
    <div class="lantern-overview-page">
      <section class="lo-shell" aria-label="Lantern light overview">
        <header class="lo-command-bar">
          <div class="lo-title-block">
            <span class="lo-eyebrow">Live Operations</span>
            <h1>Lantern Light</h1>
          </div>

          <div class="lo-status-strip" aria-label="Lantern overview status">
            <article>
              <i data-lucide="clock-3"></i>
              <span>Last Updated</span>
              <strong id="lo-last-updated">--</strong>
            </article>
            <article>
              <i data-lucide="moon"></i>
              <span>Operation</span>
              <strong id="lo-operation-window">--</strong>
            </article>
            <article>
              <i data-lucide="activity"></i>
              <span>Data Health</span>
              <strong id="lo-data-freshness" data-freshness="unknown">--</strong>
            </article>
            <article>
              <i data-lucide="triangle-alert"></i>
              <span>Alerts</span>
              <strong id="lo-active-alerts">0</strong>
            </article>
          </div>
        </header>

        <section class="lo-kpis" aria-label="Lantern overview KPIs">
          <article class="lo-kpi">
            <span><i data-lucide="lightbulb"></i></span>
            <div><small>Total Lanterns</small><strong data-lantern-overview-kpi="total">0</strong><em data-lantern-overview-kpi-note="total">--</em></div>
          </article>
          <article class="lo-kpi is-night-only">
            <span><i data-lucide="timer"></i></span>
            <div><small>Expected ON</small><strong data-lantern-overview-kpi="expected">0</strong><em data-lantern-overview-kpi-note="expected">--</em></div>
          </article>
          <article class="lo-kpi is-night-only">
            <span><i data-lucide="zap"></i></span>
            <div><small>Active</small><strong data-lantern-overview-kpi="active">0</strong><em data-lantern-overview-kpi-note="active">--</em></div>
          </article>
          <article class="lo-kpi is-night-only lo-kpi-danger">
            <span><i data-lucide="shield-alert"></i></span>
            <div><small>Blackout</small><strong data-lantern-overview-kpi="blackout">0</strong><em data-lantern-overview-kpi-note="blackout">--</em></div>
          </article>
          <article class="lo-kpi">
            <span><i data-lucide="radio"></i></span>
            <div><small>Node Data Gap</small><strong data-lantern-overview-kpi="offline">0</strong><em data-lantern-overview-kpi-note="offline">&gt;=1h heartbeat gap</em></div>
          </article>
          <article class="lo-kpi">
            <span><i data-lucide="gauge"></i></span>
            <div><small>Availability</small><strong data-lantern-overview-kpi="availability">0.0%</strong><em data-lantern-overview-kpi-note="availability">--</em></div>
          </article>
        </section>

        <main class="lo-main">
          <nav class="lo-parlimen-rail" aria-label="Parlimen list">
            <button type="button" class="lo-parlimen-action is-active" data-parlimen-filter="all" title="All Parlimen" aria-label="All Parlimen">
              <i data-lucide="layout-grid"></i>
              <span>ALL</span>
            </button>
            <div id="lo-parlimen-list" class="lo-parlimen-list"></div>
          </nav>

          <section class="lo-map-wrap" aria-label="Lantern light map">
            <div id="lantern-overview-map" class="lo-map"></div>

            <!-- div class="lo-map-chip">
              <i data-lucide="lightbulb"></i>
              <div>
                <strong>Lantern Light Coverage</strong>
                <small>Asset view normalized by Lantern ID</small>
              </div>
            </div-->

            <!--div class="lo-view-toolbar" aria-label="Map view modes">
              <button type="button" class="is-active" data-view-mode="all"><i data-lucide="layers"></i><span>All</span></button>
              <button type="button" data-view-mode="glow"><i data-lucide="sun-medium"></i><span>Glow</span></button>
              <button type="button" data-view-mode="zones"><i data-lucide="map"></i><span>Boundaries</span></button>
            </div -->

            <div class="lo-legend">
              <span><i class="on"></i>ON</span>
              <span><i class="dim"></i>DIM</span>
              <span><i class="off"></i>OFF</span>
              <span><i class="offline"></i>Node offline</span>
              <span><i class="blackout"></i>Blackout marker</span>
              <span><i class="power_loss"></i>Power loss</span>
              <span><i class="faulty"></i>Fault marker</span>
            </div>

            <aside id="lo-bottom-popup" class="lo-bottom-popup" aria-live="polite" aria-hidden="true"></aside>
          </section>

          <aside class="lo-info-panel" aria-label="Lantern operations info panel">
            <button type="button" class="lo-info-toggle" data-info-panel-toggle aria-label="Collapse info panel" title="Collapse info panel">
              <i data-lucide="panel-right-close"></i>
            </button>

            <div class="lo-info-content">
              <div class="lo-rail-head">
                <span>Light State</span>
                <strong id="lo-status-total">0 Lanterns</strong>
              </div>
              <div class="lo-state-grid" aria-label="Lantern status totals">
                <article class="lo-state-tile on"><span>ON</span><strong data-lantern-overview-state="on">0</strong></article>
                <article class="lo-state-tile off"><span>OFF</span><strong data-lantern-overview-state="off">0</strong></article>
                <article class="lo-state-tile dim"><span>DIM</span><strong data-lantern-overview-state="dim">0</strong></article>
                <article class="lo-state-tile faulty"><span>FAULT</span><strong data-lantern-overview-state="faulty">0</strong></article>
                <article class="lo-state-tile power_loss"><span>POWER LOSS</span><strong data-lantern-overview-state="power_loss">0</strong></article>
                <article class="lo-state-tile blackout"><span>BLACKOUT</span><strong data-lantern-overview-state="blackout">0</strong></article>
              </div>

              <!-- section class="lo-rail-card lo-priority-panel">
                <div class="lo-rail-head">
                  <span>Priority</span>
                  <strong id="lo-priority-severity">--</strong>
                </div>
                <div id="lo-priority-alert"></div>
              </section -->

              <section class="lo-rail-card">
                <div class="lo-rail-head">
                  <span>Affected Zone</span>
                  <strong><span id="lo-zone-count">0</span></strong>
                </div>
                <div id="lo-zone-list" class="lo-list lo-zone-list"></div>
              </section>

              <section class="lo-rail-card">
                <div class="lo-rail-head">
                  <span>Jalan List</span>
                  <strong><span id="lo-jalan-count">0</span></strong>
                </div>
                <div id="lo-jalan-list" class="lo-list lo-jalan-list"></div>
              </section>

              <section class="lo-rail-card lo-incident-panel">
              <div class="lo-rail-head">
                <span>Live Incidents</span>
                <strong><span id="lo-incident-count">0</span></strong>
              </div>
              <div id="lo-status" class="lo-status"></div>
              <div id="lo-incident-list" class="lo-list"></div>
              </section>

              <!-- section class="lo-rail-card lo-data-panel">
              <div class="lo-rail-head">
                <span>Data Pipeline</span>
              </div>
              <div id="lo-data-health" class="lo-data-health"></div>
              </section -->
            </div>
          </aside>
        </main>
      </section>
    </div>
  `;
}
