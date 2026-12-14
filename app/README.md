# S5 Smart Streetlighting API

S5 is the backend of the LightVision street-lighting dashboard. It reads gateway readings from Kafka (and MQTT), classifies every lantern with a rule engine, stores the results in PostgreSQL, serves REST and Socket.IO to the website, and sends polls and lighting timetables to OTBR gateways over MQTT.

This folder holds the API (`s5-api/`), its migrations, the base Docker Compose file and the technical handbook. The website, LightVision, is a separate repository (my-react-project). The old V1 website is retired.

For the handover (how the system ran, how to deploy without downtime, loose ends), start with the repository root [README.md](../README.md) and [HANDOVER.md](../HANDOVER.md).

## System at a glance

```mermaid
flowchart LR
    WEB[LightVision website\n/v2/, separate repo] -->|REST + Socket.IO via nginx| API[s5-api\nExpress + Socket.IO]
    API <--> DB[(PostgreSQL)]
    INGK[Ingestion Kafka\nanother team's stack] -->|canonical heartbeats| API
    API <--> MQTT[MQTT broker]
    S5K[S5 Kafka\nolder topics] --> API
    API -. switched off .-> SELMOS[SELMOS REST]
    MQTT <--> OTBR[OTBR gateways]
    OTBR <--> FTD[Thread FTD nodes]
```

| Component | Implementation |
|---|---|
| Website | LightVision: React 18, Vite 5, TanStack Query, Zustand, Mapbox GL (separate repository) |
| API | Node.js 18, Express 4, Socket.IO 4, JWT cookie sessions |
| Persistence | PostgreSQL 16, Sequelize 6, migrations |
| Messaging | KafkaJS (live readings and older topics), MQTT.js (gateway commands) |
| Deployment | Docker Compose with a server override; a front door for zero-downtime handover; nginx in front |

## Quick start

```bash
cd s5-api
npm install
npm run dev        # or: npm start
```

Set the environment first (see the [developer guide](docs/developer-guide.md)). A local run connects to whatever database and brokers its environment names; set `DEV_DISABLE_SCHEDULE_JOBS=true` and `DEV_DISABLE_MQTT_PUBLISH=true` to keep it quiet.

There is no ready-made local compose setup (GAP-04 in the [gap register](docs/gap-register.md)). Never restart or recreate the live API to ship a change; see [deployment and operations](docs/deployment-operations.md).

## Checks

```bash
cd s5-api
npm test
npm run lint
npm run format:check
```

GitHub Actions runs the same checks on every push. On the server, run tests in a throwaway container, never in the running API (HANDOVER.md has the command).

## Technical handbook

- [Handbook index](docs/README.md)
- [Architecture](docs/architecture.md)
- [Developer guide](docs/developer-guide.md)
- [Domain model](docs/domain-model.md)
- [Interfaces](docs/interfaces.md)
- [Workflows](docs/workflows.md)
- [Deployment and operations](docs/deployment-operations.md)
- [Gap register](docs/gap-register.md)
- [Canonical heartbeat flow](s5-api/CANONICAL_HEARTBEAT_FLOW.md)
- [Street-light rule engine](s5-api/STREETLIGHT_RULE_ENGINE_V2.md)

## When sources disagree

1. The running container (`docker inspect`) and the code it runs.
2. `src/server.js` and the controllers and services it starts.
3. Sequelize models and the live database schema.
4. Compose files and deployment scripts.
5. This handbook.

Do not commit credentials, tokens, public addresses, production device identifiers or raw telemetry.
