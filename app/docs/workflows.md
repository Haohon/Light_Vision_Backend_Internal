# Technical Workflows

**Baseline:** deployed staging working tree, verified 2026-07-23

Identifiers and payloads in these diagrams are placeholders. For exact routes, topics, and event names, see [Interfaces](interfaces.md).

## FTD heartbeat ingestion

```mermaid
sequenceDiagram
    participant FTD as Thread FTD
    participant OTBR as Parent OTBR
    participant MQTT as MQTT broker
    participant API as mqttHandler
    participant DB as PostgreSQL
    participant Classifier as Fault/blackout services
    participant UI as Socket.IO clients

    FTD->>OTBR: heartbeat telemetry
    OTBR->>MQTT: mainserver/node_ftd/<otbr>/snode/heartbeat/<eui64>
    MQTT->>API: subscribed message
    API->>API: parse payload and normalize EUI-64
    API->>DB: verify Device and parent OTBR binding
    alt identity and parent binding valid
        API->>DB: append heartbeat history
        API->>DB: upsert latest_heartbeats
        API->>Classifier: evaluate expected vs actual state
        Classifier->>DB: update fault/power-loss/blackout state
        Classifier-->>UI: alert/event updates when state changes
        API-->>UI: heartbeat and snode_heartbeat_update
    else invalid or unbound
        API-->>UI: unknown_snode_heartbeat
    end
```

The Node-OTBR self-heartbeat path is similar but uses `mainserver/node_otbr/<otbr>/heartbeat/<eui64>` and updates the OTBR record before emitting `otbr_self_heartbeat_update`.

## Scheduled heartbeat polling

```mermaid
sequenceDiagram
    participant Cron as node-cron
    participant DB as PostgreSQL
    participant API as MQTT publisher
    participant OTBR as Each OTBR
    participant FTD as Bound FTDs

    Cron->>DB: list OTBR records every 15 minutes
    loop each OTBR
        Cron->>API: publishOtbrHeartbeatPoll
        API->>OTBR: otbr/<id>/poll_heartbeat
    end
    Cron->>Cron: wait 500 ms
    loop each OTBR
        Cron->>API: publishFtdHeartbeatPollAll
        API->>OTBR: otbr/<id>/poll_ftd_all
        OTBR->>FTD: fan out heartbeat poll
    end
```

This work is disabled when `DEV_DISABLE_SCHEDULE_JOBS=true`.

## Manual lamp control

```mermaid
sequenceDiagram
    participant UI as V1 or V2
    participant API as POST /api/lamp_control/send
    participant DB as PostgreSQL
    participant MQTT as MQTT broker
    participant OTBR as OTBR gateway
    participant FTD as Thread FTD

    UI->>API: target type/value, command, optional dim
    API->>API: validate target and command
    alt node_id or eui64
        API->>DB: resolve Device and otbr_id
    else group_id
        API->>DB: resolve devices and group by otbr_id
    end
    API->>DB: persist expected lantern state
    loop each affected gateway
        API->>MQTT: otbr/<otbr-id>/lamp_control
        MQTT->>OTBR: command with resolved targets
        OTBR->>FTD: gateway-specific Thread/CoAP delivery
    end
    API-->>UI: publication summary
    FTD-->>API: later heartbeat confirms actual state
```

The HTTP success response confirms publication, not physical execution. Actual state is inferred from subsequent telemetry.

## Commissioning

```mermaid
sequenceDiagram
    participant UI as Client
    participant API as Commissioning controller
    participant DB as PostgreSQL
    participant MQTT as MQTT broker
    participant GW as Selected OTBR
    participant UI2 as Socket.IO clients

    UI->>API: POST /api/commissioning/send
    API->>DB: validate OTBR and candidate EUI-64s
    API->>DB: create commission log
    alt NODE_OTBR
        API->>MQTT: otbr/<id>/commission (batch)
    else R5_OTBR
        loop each device
            API->>MQTT: otbr/<id>/register_ftd
        end
    end
    MQTT->>GW: commission/register command
    GW-->>MQTT: commission status or FTD response
    MQTT-->>API: subscribed result
    API->>DB: update device/log status
    API-->>UI2: commission_status_update or ftd_registration_response
```

Node-OTBR may also publish `ftd_join_request`; the server validates the request, resolves or generates a PSKd according to configuration, persists decision metadata, and publishes `ftd_join_response`.

## Time-profile delivery and activation

```mermaid
sequenceDiagram
    participant UI as Client
    participant API as Time-profile routes
    participant DB as PostgreSQL
    participant Cron as Scheduler
    participant MQTT as MQTT broker
    participant OTBR as Target OTBR

    UI->>API: create durable job or send smart command
    API->>DB: resolve lantern/group/device targets
    API->>DB: store job and per-target attempts
    alt immediate operation
        API->>MQTT: set_time_profile or set_active_profile
    else scheduled operation
        Cron->>DB: find due jobs at second 0 or 10
        Cron->>MQTT: publish each due attempt
    end
    MQTT->>OTBR: profile payload
    API->>DB: update attempt/job state
    API-->>UI: job state through REST reads
```

Durable `time_profile_jobs` and `active_profile_jobs` are the intended source of truth. `schedules` and `active_profile_schedules` remain legacy compatibility tables.

## OTA rollout

```mermaid
sequenceDiagram
    participant UI as Client
    participant API as OTA service
    participant DB as PostgreSQL
    participant MQTT as MQTT broker
    participant OTBR as Node-OTBR
    participant FTD as Optional FTD targets
    participant Socket as Socket.IO clients

    UI->>API: POST /api/ota/start
    API->>API: validate HTTPS URL, SHA-256, targets, hardware metadata
    API->>DB: create ota_job and ota_attempts
    alt Node-OTBR rollout
        API->>MQTT: otbr/<id>/ota_update for next attempt
    else Node-FTD rollout
        API->>DB: group FTD targets by parent Node-OTBR
        API->>MQTT: otbr/<id>/ota_update with FTD target list
        MQTT->>OTBR: relayed rollout command
        OTBR->>FTD: gateway-managed transfer
    end
    OTBR-->>MQTT: ota_update_status via otbr_status topic
    MQTT-->>API: status message
    API->>DB: update attempt and aggregate progress
    API-->>Socket: ota_rollout_update
```

Node-OTBR rollout publication is serialized and stops progressing when an attempt fails or is rejected. FTD rollout validates parent gateways as `NODE_OTBR` and publishes grouped target lists.

## Tilt, fault, power-loss, and blackout processing

```mermaid
sequenceDiagram
    participant Device as Field node
    participant API as MQTT/telemetry services
    participant Latest as latest_heartbeats
    participant Rules as Classifiers
    participant State as State tables
    participant Alerts as device_events/device_alerts
    participant UI as Notification clients

    Device->>API: heartbeat or tilt alarm
    API->>Latest: persist current electrical/control state
    API->>Rules: compare actual state, expected command/profile, and thresholds
    Rules->>State: update lantern fault or power-loss state
    Rules->>State: aggregate group blackout state
    opt transition requires event/alert
        Rules->>Alerts: create/update/resolve record
        Rules-->>UI: device_event_update / device_alert_update / resolved
    end
```

Alert acknowledgement and resolution are operator HTTP actions. Creating a maintenance issue from an alert creates or reuses an open ticket keyed through the alert description.

## SELMOS synchronization

```mermaid
sequenceDiagram
    participant Start as API startup / cron / manual route
    participant Sync as SELMOS sync service
    participant External as SELMOS REST service
    participant DB as PostgreSQL
    participant UI as Socket.IO/REST clients

    Start->>Sync: run synchronization
    Sync->>External: request configured parliament/node feeds
    External-->>Sync: external status payloads
    Sync->>DB: upsert latest status and append history
    Sync->>Sync: derive optional incidents/overview state
    Sync-->>UI: updated data becomes available to REST consumers
```

Synchronization runs at startup and on `SELMOS_SYNC_CRON` when enabled and configured. The staging default is every 15 minutes. Network failures are logged and do not change the external source contract.
