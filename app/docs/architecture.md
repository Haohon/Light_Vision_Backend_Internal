# Architecture

**Baseline:** deployed staging working tree, verified 2026-07-23  
**Status:** current-state architecture, not a target-state design

## System context

S5 monitors and controls smart-streetlighting assets. Browser clients use the API for inventory, maps, analytics, commands, schedules, maintenance, and OTA operations. The API persists state, consumes telemetry, emits browser updates, and translates user or scheduled actions into gateway commands. OTBR gateways bridge the server-facing network to Thread FTD lighting nodes.

```mermaid
C4Context
    title S5 system context
    Person(operator, "Technical operator", "Monitors assets and issues operational commands")
    Person(developer, "Developer", "Builds and supports S5 components")
    System(s5, "S5", "Streetlight monitoring, analytics, inventory, and control")
    System_Ext(field, "Field network", "Node-OTBR/R5 OTBR gateways and Thread FTD nodes")
    System_Ext(selmos, "SELMOS", "External status and inventory REST feed")
    System_Ext(nginx, "Nginx", "Public routing and TLS termination")

    Rel(operator, nginx, "Uses", "HTTPS")
    Rel(developer, s5, "Develops and diagnoses")
    Rel(nginx, s5, "Routes V1, V2, API, and Socket.IO")
    Rel(s5, field, "Telemetry and commands", "MQTT/Kafka via gateways")
    Rel(s5, selmos, "Pulls status data", "HTTP REST")
```

## Container view

```mermaid
flowchart TB
    subgraph Browser
        V2[React/Vite V2\nprimary]
        V1[Vanilla JS V1\nlegacy]
    end

    NGINX[Nginx\npublic entry]
    API[Node.js / Express\nREST + Socket.IO]
    DB[(PostgreSQL 16)]
    MQTT[MQTT broker]
    KAFKA[Apache Kafka]
    SELMOS[SELMOS REST service]
    OTBR[Node-OTBR or R5 OTBR]
    FTD[Thread FTD nodes / lantern controllers]

    V2 --> NGINX
    V1 --> NGINX
    NGINX -->|/api and /socket.io| API
    API <--> DB
    API <--> MQTT
    KAFKA --> API
    API --> SELMOS
    MQTT <--> OTBR
    OTBR <--> FTD
```

## Technology stack

| Layer | Verified implementation |
|---|---|
| V2 client | React 18, Vite 5, TanStack Query, Zustand, Mapbox GL, Deck.gl, Recharts, Socket.IO client |
| V1 client | Static HTML and ES modules, served by a small Express server, Socket.IO client |
| API | Node.js ES modules, Express 4, Helmet, CORS, Morgan, Pino, Socket.IO 4, Zod |
| Database | PostgreSQL 16, Sequelize 6, `pg`, Sequelize CLI migrations |
| Messaging | MQTT.js 5 and KafkaJS 2 |
| Scheduling | `node-cron`; process timezone set to `Asia/Kuala_Lumpur` by the scheduling module |
| Deployment | Docker Compose; Nginx configuration is outside the inspected repositories |
| Testing | Node's built-in test runner; V2 ESLint and Vite build |

Redis, JWT authentication, bcrypt, RBAC, MongoDB, and Mongoose appear in older documents or commented code but are not active runtime components.

## Component responsibilities

| Component | Responsibility | Status |
|---|---|---|
| React/Vite V2 | Primary maps, analytics, inventory, maintenance, simulation UI, notifications, and API adapters | **Active**, with interface gaps listed in the [gap register](gap-register.md) |
| V1 `s5-web` | Compatibility UI for mature commissioning, OTA, time-profile, and gateway workflows | **Legacy alias/client** |
| `s5-api` | REST routing, validation, persistence, scheduled processing, messaging adapters, and Socket.IO fan-out | **Active** |
| PostgreSQL | Operational records, latest/history telemetry, inventory, schedules/jobs, alerts, OTA, and derived analytics state | **Active** |
| MQTT | Primary device/gateway command and telemetry path | **Active** |
| Kafka | Compatibility ingestion for `heartbeat`, `kwh_report`, `findme`, and `location_register` | **Active** when configured |
| SELMOS | External parliament/node status feed, periodic synchronization, and optional overview merge | **Active** when configured |
| Simulation backend | Road preview, scenarios, and simulated lanterns | **Present but unreachable** because its router is not mounted in `server.js` |

## API internal structure

```mermaid
flowchart LR
    ROUTES[Express routers] --> CONTROLLERS[Controllers]
    CONTROLLERS --> SERVICES[Domain and integration services]
    CONTROLLERS --> MODELS[Sequelize models]
    SERVICES --> MODELS
    SERVICES --> MQTT[MQTT adapter]
    SERVICES --> KAFKA[Kafka consumer]
    SERVICES --> SOCKET[Socket.IO server]
    SERVICES --> SELMOS[SELMOS adapter]
    MODELS --> DB[(PostgreSQL)]
```

The separation is pragmatic rather than strict: some routes contain integration logic, some controllers publish directly through the MQTT service, and services may persist and emit Socket.IO events.

## Frontend relationship

- V2 lives in a separate repository and is built with base path `/v2/`.
- V2 uses `/api` by default and proxies `/api` plus `/socket.io` during development.
- The staging comment identifies Nginx port `5174` as the public entry and a V2 development/deployment port of `4200`; the Nginx configuration itself was not inspected, so exact public routes are **Unverified**.
- V1 remains in `s5-web` and is served on container port `4000` (mapped to loopback `4100` in the staging override).
- Both clients target the same API and Socket.IO server.

## Deployment view

```mermaid
flowchart TB
    USER[Browser] --> NGINX[Nginx public entry\nconfiguration unverified]
    NGINX -->|V1| V1[s5-web\nloopback 4100 -> 4000]
    NGINX -->|V2 /v2/| V2[V2 Vite/static deployment\nseparate repository]
    NGINX -->|API + Socket.IO| API[s5-api\nloopback 8181 -> 8081]
    API --> PG[(PostgreSQL\nloopback 5434 -> 5432)]
    API --> KAFKA[Kafka\ninternal 29092]
    API --> MQTT[MQTT broker\nconfigured endpoint]
    API --> SELMOS[SELMOS REST endpoint]
```

The base Compose file defines `s5-api`, `s5-web`, PostgreSQL, and Kafka. The staging override changes host bindings, mounts staging logs, configures SELMOS, and advertises Kafka externally. MQTT is configured in application environment; the broker service in the staging override is commented out.

## Runtime startup and failure boundaries

1. `server.js` loads configuration and installs logging middleware.
2. It calls `connectDB()` and then `sequelize.sync({})`.
3. It creates the HTTP/Socket.IO server and starts listening.
4. It initializes Kafka, MQTT, scheduling, night-daily generation, and SELMOS synchronization.

Although `server.js` logs that the API can continue when the database is unavailable, `connectDB()` currently calls `process.exit(1)` on authentication failure. In practice, initial database failure terminates the process. Background integrations initialize after the HTTP listener and may reconnect or fail independently.

## Trust boundaries

- Browser-to-API CORS is a hardcoded origin allowlist; there is no mounted authentication or authorization middleware.
- MQTT can be configured with credentials in environment variables, but the included broker configuration allows anonymous clients.
- Kafka listeners in Compose use plaintext protocols.
- API request logging redacts authorization, cookie, and API-key headers, but multiple controllers and messaging handlers log payload details.
- SELMOS credentials are environment values and must never appear in documentation or source control.

See [Technical gap register](gap-register.md) for the actionable risk inventory.
