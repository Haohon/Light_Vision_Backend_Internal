# Architecture

**Status:** describes the code as it is at handover. Current state, not a target design.

## System context

S5 monitors smart streetlights. The LightVision website uses the API for the live and historical maps, statistics, incidents, maintenance tickets, field reports, inventory and lighting timetables. The API stores state in PostgreSQL, reads gateway readings from Kafka (and MQTT), classifies each lantern with a rule engine, pushes updates to browsers over Socket.IO, and sends polls and timetable commands to gateways over MQTT. OTBR gateways bridge the server network to Thread FTD lighting nodes.

```mermaid
C4Context
    title S5 system context
    Person(operator, "Operator", "Watches the maps, handles incidents and tickets")
    System(s5, "S5 API", "Streetlight monitoring, analytics and timetables")
    System_Ext(web, "LightVision website", "Separate repository: my-react-project")
    System_Ext(ingest, "light-vision-iot-ingestion", "Another team's stack: MQTT broker, normalizer, Kafka")
    System_Ext(field, "Field network", "OTBR gateways and Thread FTD nodes")
    System_Ext(selmos, "SELMOS", "External status REST feed")

    Rel(operator, web, "Uses", "HTTP via nginx")
    Rel(web, s5, "REST + Socket.IO", "/api, /socket.io")
    Rel(field, ingest, "Readings", "MQTT")
    Rel(ingest, s5, "Canonical heartbeats", "Kafka")
    Rel(s5, field, "Polls and timetables", "MQTT")
    Rel(s5, selmos, "Pulls status (switched off on the server)", "HTTP")
```

## Container view

```mermaid
flowchart TB
    WEB[LightVision website\n/v2/, separate repo]
    NGINX[nginx :5174]
    DOOR[Front door\ndoor/door.mjs]
    API[s5-api\nExpress + Socket.IO]
    DB[(PostgreSQL 16)]
    S5K[S5 Kafka\nolder topics]
    INGK[Ingestion Kafka\ncanonical heartbeats]
    MQTT[MQTT broker]
    SELMOS[SELMOS REST]
    OTBR[OTBR gateways]
    FTD[Thread FTD nodes]

    WEB --> NGINX
    NGINX -->|/api, /socket.io| DOOR --> API
    API <--> DB
    S5K --> API
    INGK --> API
    API <--> MQTT
    API --> SELMOS
    MQTT <--> OTBR
    OTBR <--> FTD
```

## Technology stack

| Layer | Implementation |
|---|---|
| Website | LightVision: React 18, Vite 5, TanStack Query, Zustand, Tailwind, Mapbox GL. Separate repository |
| API | Node.js 18 (ES modules), Express 4, Helmet, CORS, compression, Morgan, Pino, Socket.IO 4, Zod |
| Sign-in | JWT sessions (`jsonwebtoken`) in an HttpOnly cookie; scrypt password hashes |
| Database | PostgreSQL 16, Sequelize 6, `pg`, Sequelize CLI migrations |
| Messaging | MQTT.js 5 and KafkaJS 2 |
| Scheduling | `node-cron`, Malaysia time (`Asia/Kuala_Lumpur`) |
| Deployment | Docker Compose, a front-door relay for zero-downtime handover, nginx in front |
| Testing | Node's built-in test runner; ESLint and Prettier; GitHub Actions |

Redis, MongoDB and Mongoose are not used.

## Component responsibilities

| Component | Responsibility | Status |
|---|---|---|
| LightVision website | Maps, statistics, incidents, maintenance, field reports, simulator UI | **Active**, separate repository |
| `s5-api` | REST, sign-in, rule engine, persistence, scheduled jobs, messaging, Socket.IO | **Active** |
| Front door (`door/door.mjs`) | Passes each connection to the API copy that holds the lead; holds connections up to 30 s when none does | **Active** |
| PostgreSQL | Devices, readings, rule states and events, alerts, tickets, night results, accounts | **Active** |
| Ingestion Kafka | The live gateway readings (topic `s5.telemetry.heartbeat.v1`), owned by another team | **Active** |
| S5 Kafka | Older topics `heartbeat`, `kwh_report`, `findme`, `location_register` | **Active** when configured |
| MQTT | Gateway polls, timetable commands, older heartbeat topics, join and location requests | **Active** |
| SELMOS | External status feed and the source of SELMOS lantern positions | Stored data served; new pulls switched off on the server (`SELMOS_INGEST_ENABLED=false`) |

## API internal structure

```mermaid
flowchart LR
    ROUTES[Express routers] --> CONTROLLERS[Controllers]
    CONTROLLERS --> SERVICES[Services]
    CONTROLLERS --> MODELS[Sequelize models]
    SERVICES --> MODELS
    SERVICES --> ENGINE[Rule engine]
    SERVICES --> MQTT[MQTT adapter]
    SERVICES --> KAFKA[Kafka consumers]
    SERVICES --> SOCKET[Socket.IO]
    SERVICES --> SELMOS[SELMOS adapter]
    MODELS --> DB[(PostgreSQL)]
```

- `src/server.js`: start-up, middleware, route mounts, scheduled jobs.
- `src/routes/`, `src/controllers/` (large analytics code in `src/controllers/analytics/`).
- `src/services/`: rule engine (`streetlightRuleEngine.js` and the engines behind it), Kafka and MQTT handling (`src/services/mqtt/`), SELMOS, night results, tickets, lantern state.
- `src/runtime/`: lead/stand-in logic for zero-downtime deploys.
- `src/middleware/`: write guard, account checks, error handler.

The split is loose: some routes hold logic, and services may write to the database and emit socket events.

## Frontend relationship

- LightVision lives in its own repository (my-react-project), built with base path `/v2/`.
- It calls `/api` and connects Socket.IO on the same origin. nginx sends `/api` and `/socket.io` to the API.
- The old V1 website is retired. Its compose service (`s5-web`) only starts with `--profile v1`, and its source is not in this repository.

## Runtime startup

1. `server.js` connects to the database, runs startup schema steps and `sequelize.sync({})`, and makes sure the administrator account exists.
2. It creates the HTTP and Socket.IO server.
3. It asks for the lead (a Postgres advisory lock, `src/runtime/leadership.js`). If another copy holds it, this copy is a **stand-in**: it warms its caches while the disk is quiet and waits.
4. Once it holds the lead it starts listening, then starts the Kafka and MQTT consumers and, unless `DEV_DISABLE_SCHEDULE_JOBS=true`, the scheduled jobs.

`connectDB()` calls `process.exit(1)` when the first database connection fails, although `server.js` logs that the API would keep listening. In practice a database failure at start stops the process.

## Trust boundaries

- Writes need a signed-in account, and some need a permission; most reads need no sign-in. See [Interfaces](interfaces.md#sign-in-and-permissions).
- Anyone who can reach the API can register a `viewer` account.
- CORS uses a fixed origin list in `server.js`.
- The MQTT client sends no credentials. The included Mosquitto config (`mosquitto/mosquitto.conf`) allows anonymous clients.
- Kafka listeners use plaintext.
- Request logs redact authorization, cookie and API-key headers, but message handlers log payloads and device identifiers.
- Secrets (database password, `ACCOUNT_JWT_SECRET`, SELMOS credentials) come from `.env` files that are not in git.

See the [technical gap register](gap-register.md).
