# Technical Workflows

**Status:** describes the code as it is at handover.

Identifiers and payloads here are placeholders. For exact routes, topics and event names, see [Interfaces](interfaces.md). Commissioning, OTA rollout and manual lamp control no longer have HTTP routes; see [Removed features](interfaces.md#removed-features).

## Live readings from the ingestion Kafka

This is the main path for live readings. Gateways publish to the ingestion stack's MQTT broker; its normalizer writes canonical heartbeats to Kafka; the API reads them.

```mermaid
sequenceDiagram
    participant GW as Gateway
    participant ING as Ingestion stack (MQTT, normalizer)
    participant K as Ingestion Kafka
    participant API as canonicalHeartbeatConsumer
    participant ENG as Rule engine
    participant DB as PostgreSQL
    participant UI as Socket.IO clients

    GW->>ING: heartbeat
    ING->>K: s5.telemetry.heartbeat.v1
    K->>API: message (keyed by node)
    API->>API: normalize, rebuild device timestamp
    alt node-ftd / node-zigbee
        API->>ENG: classify reading
        ENG->>DB: observation, rule state, events, lantern state, alerts
        ENG-->>UI: streetlight:classification-update (only on change)
        API->>DB: power loss and blackout grouping
        opt node has a devices row
            API->>DB: heartbeats + latest_heartbeats
            API-->>UI: heartbeat
        end
        API-->>UI: lantern:kafka-heartbeat
    else node-otbr
        API->>DB: otbrs row (dataset.last_self_heartbeat)
        API-->>UI: otbr_self_heartbeat_update
    end
```

Details, including the time-zone handling and node adoption, are in [CANONICAL_HEARTBEAT_FLOW.md](../s5-api/CANONICAL_HEARTBEAT_FLOW.md).

## FTD heartbeat over MQTT

```mermaid
sequenceDiagram
    participant OTBR as Parent gateway
    participant MQTT as MQTT broker
    participant API as mqttHandler
    participant DB as PostgreSQL
    participant ENG as Rule engine
    participant UI as Socket.IO clients

    OTBR->>MQTT: mainserver/node_ftd/<otbr>/snode/heartbeat/<eui64>
    MQTT->>API: message
    API->>API: parse payload, normalize EUI-64
    API->>DB: find Device and check its otbr_id matches the topic
    alt known and bound to this gateway
        API->>ENG: classify reading
        API->>DB: power loss, heartbeat history, latest_heartbeats
        API-->>UI: heartbeat, snode_heartbeat_update
    else unknown, unbound or bound elsewhere
        API-->>UI: unknown_snode_heartbeat
    end
```

The Node-OTBR self heartbeat uses `mainserver/node_otbr/<otbr>/heartbeat/<eui64>`, updates the `otbrs` row and emits `otbr_self_heartbeat_update`. Tilt alarms follow the same binding check and create, update or resolve a `device_alerts` row.

A Node-OTBR may send `mainserver/node_otbr/<otbr>/ftd_join_request`. The server checks the FTD, generates or reuses a PSKd, records the decision and publishes `otbr/<otbr>/ftd_join_response`.

## Scheduled heartbeat polling

```mermaid
sequenceDiagram
    participant Cron as node-cron (lead copy only)
    participant DB as PostgreSQL
    participant API as MQTT publisher
    participant OTBR as Each gateway
    participant FTD as Its FTDs

    Cron->>DB: list gateways every 15 minutes
    loop each gateway
        API->>OTBR: otbr/<id>/poll_heartbeat
    end
    Cron->>Cron: wait 500 ms
    loop each gateway
        API->>OTBR: otbr/<id>/poll_ftd_all
        OTBR->>FTD: poll each FTD
    end
```

Disabled when `DEV_DISABLE_SCHEDULE_JOBS=true`.

## Time-profile delivery and activation

```mermaid
sequenceDiagram
    participant UI as Client
    participant API as /api/time_profile
    participant DB as PostgreSQL
    participant Cron as Scheduler
    participant MQTT as MQTT broker
    participant OTBR as Target gateway

    UI->>API: create a job or send now
    API->>DB: resolve lantern/group/device targets
    API->>DB: store job and per-target attempts
    alt send now
        API->>MQTT: set_time_profile or set_active_profile
    else scheduled
        Cron->>DB: due jobs at second 0 (profiles) or 10 (activation)
        Cron->>MQTT: publish each due attempt
    end
    MQTT->>OTBR: profile payload
    API->>DB: update attempt and job state
```

`time_profile_jobs` and `active_profile_jobs` are the source of truth. `schedules` and `active_profile_schedules` are older rows the scheduler still processes. Sending timetables to FTDs needs `FTD_TIME_PROFILE_PUSH_ENABLED=true`.

## Classification, alerts and tickets

```mermaid
sequenceDiagram
    participant SRC as Kafka / MQTT / SELMOS / simulator
    participant ENG as Rule engine
    participant ST as Rule and lantern state
    participant AL as device_alerts
    participant TK as Ticket sync (every 2 min)
    participant UI as Clients

    SRC->>ENG: normalized reading
    ENG->>ST: update lifecycle (raise on 1 reading, clear on 1)
    opt classification changed
        ENG->>AL: create, update or resolve alert
        ENG-->>UI: streetlight:classification-update
    end
    ENG->>ST: area blackout (R13) from confirmed power losses
    TK->>ST: read current faults
    TK->>TK: open, resolve or reopen maintenance tickets
```

Only ingestion (and the simulator, the 18:00 day-burner reset and the ruleset check) writes rule states. Map and report requests only read them. Sensor and clock diagnostics (R05, R06, R07, R19) and low voltage (R10) never open a ticket. See [STREETLIGHT_RULE_ENGINE_V2.md](../s5-api/STREETLIGHT_RULE_ENGINE_V2.md).

Alert acknowledge and resolve are HTTP actions (`/api/alerts`). "Create issue" on an alert creates or reuses a row in the older `tickets` table.

## Night results

A night runs from 19:00 to 07:00 Malaysia time and is named by its morning date.

```mermaid
sequenceDiagram
    participant Cron as node-cron (lead copy only)
    participant SVC as nightOperationDailyService
    participant DB as PostgreSQL

    Cron->>SVC: 07:05 first pass
    SVC->>DB: write night_operation_lantern_daily for the night just ended
    SVC->>DB: replay the night through the rule engine (worst state per lantern)
    Cron->>SVC: 09:20 second pass (NIGHT_DAILY_CONSOLIDATION_CRON)
    SVC->>DB: rewrite the same night with late readings
```

One minute after start, the API checks that today's night is complete (rows exist, every row replayed after its last write, second pass done if due) and re-runs it if not. A pass takes a long time; deploys avoid 07:05-08:15 and 09:20-11:45. `POST /api/analytics/night-operation-daily/generate` or `npm run night:v2:backfill` re-runs a night by hand.

## SELMOS synchronization

```mermaid
sequenceDiagram
    participant Start as Start-up / cron / manual route
    participant Sync as selmosSyncService
    participant External as SELMOS REST
    participant DB as PostgreSQL
    participant UI as Clients

    Start->>Sync: run sync
    Sync->>External: parliament and node status requests
    External-->>Sync: status payloads
    Sync->>DB: latest status + history, rule engine for SELMOS lanterns
    Sync-->>UI: selmos:status-update
```

Runs at start and on `SELMOS_SYNC_CRON`, plus a raw-telemetry sweep on `SELMOS_RAW_SWEEP_CRON`, only when SELMOS is configured and `SELMOS_INGEST_ENABLED` is not `false`. On the server it is `false`, so no SELMOS data arrives after 2026-10-01 and the map serves the stored SELMOS rows.
