# S5 Smart Streetlighting System

S5 is a distributed streetlighting management system. It receives telemetry from field nodes through OTBR gateways, stores operational state in PostgreSQL, exposes HTTP and Socket.IO interfaces, and sends commissioning, lighting, profile, heartbeat, and OTA commands back through MQTT.

This repository contains the backend API, the legacy V1 web client, database migrations, and the base Docker Compose environment. The primary React/Vite V2 frontend is maintained separately and connects to the same API.

> Documentation baseline: deployed staging working tree verified on 2026-07-23. See the [technical gap register](docs/gap-register.md) before treating optional or legacy components as supported.

## System at a glance

```mermaid
flowchart LR
    V2[React/Vite V2\nprimary client] -->|REST + Socket.IO| API[Express API\ns5-api]
    V1[Vanilla JS V1\nlegacy client] -->|REST + Socket.IO| API
    API <--> DB[(PostgreSQL)]
    API <--> MQTT[MQTT broker]
    API <--> KAFKA[Kafka]
    API <--> SELMOS[SELMOS REST service]
    MQTT <--> OTBR[Node-OTBR / R5 OTBR]
    OTBR <--> FTD[Thread FTD lighting nodes]
```

| Component | Current implementation |
|---|---|
| Primary frontend | React 18, Vite 5, TanStack Query, Zustand, Mapbox/Deck.gl, Recharts |
| Legacy frontend | Static HTML/JavaScript served by Express |
| Backend | Node.js 18 container, Express 4, Socket.IO 4 |
| Persistence | PostgreSQL 16 with Sequelize 6 and migrations |
| Field messaging | MQTT 5 client; OTBR-to-FTD delivery uses the gateway implementation |
| Event ingestion | KafkaJS consumer for four compatibility topics |
| Deployment | Docker Compose plus a staging override; Nginx is the public entry point |

## Repositories and deployed paths

| Area | Repository/path in the inspected environment |
|---|---|
| API, V1, migrations, base Compose | `/opt/s5/source/s5_main_server` |
| Staging link to the main repository | `/opt/s5/staging/app` |
| React/Vite V2 | `/opt/s5/my-react-project` |
| Staging Compose override and API logs | `/opt/s5/staging` |

V2 is served separately under `/v2/`. Do not copy its build output into `s5-web`; that directory is the V1 application.

## Quick start

Install dependencies for direct process development:

```bash
# Main repository
npm install
cd s5-api && npm install

# Separate V2 repository
cd /path/to/my-react-project
npm install
cp .env.example .env.local
```

Configure the API environment as described in the [developer guide](docs/developer-guide.md). Then run the processes in separate terminals:

```bash
# API from the main repository
npm run dev:api

# Legacy V1, only when compatibility work is required
npm run dev:web

# Primary V2 from its separate repository
npm run dev
```

V2 defaults to port `4200`. Its example configuration proxies `/api` and `/socket.io` to the staging API on loopback port `8181`. The API port is controlled by `PORT`; the container configuration uses `8081` internally.

The checked-in Compose files do not currently provide a single portable local-development command. Use [deployment and operations](docs/deployment-operations.md) for the verified staging composition and see GAP-04 in the [technical gap register](docs/gap-register.md).

## Verification commands

```bash
# Backend tests
cd s5-api
npm test

# V2 checks, from the separate V2 repository
npm run lint
npm run build

# API health after startup
curl http://localhost:8181/api/health
```

The V2 production build succeeds for the documented baseline. The current V2 lint command reports pre-existing errors and warnings; see GAP-17 in the [technical gap register](docs/gap-register.md).

## Technical handbook

- [Handbook index](docs/README.md)
- [Architecture](docs/architecture.md)
- [Developer guide](docs/developer-guide.md)
- [Domain model](docs/domain-model.md)
- [Interfaces](docs/interfaces.md)
- [Technical workflows](docs/workflows.md)
- [Deployment and operations](docs/deployment-operations.md)
- [Technical gap register](docs/gap-register.md)

## Source-of-truth order

When artifacts disagree, use this order:

1. Active server mounts and startup code.
2. Active controllers, services, and frontend consumers.
3. Sequelize models and applied migrations.
4. Deployment configuration for the target environment.
5. This handbook.
6. Historical comments and superseded documents.

Do not commit credentials, tokens, public addresses, production device identifiers, or raw device telemetry to documentation or examples.
