# S5 Technical Handbook

**Status:** Current staging implementation  
**Baseline verified:** 2026-07-23  
**Primary audience:** Developers, system architects, and DevOps engineers

This handbook describes the S5 smart-streetlighting system as it exists in the deployed staging working tree. Source code and runtime configuration take precedence over this documentation when they disagree. Features are labelled as follows:

| Label | Meaning |
|---|---|
| **Active** | Mounted or started by the running application. |
| **Legacy alias** | Retained for an older client or device implementation. |
| **Present but unreachable** | Implemented in source but not mounted by the server. |
| **Client-only expectation** | Called or consumed by a client without a matching server interface. |
| **Unverified** | Referenced by configuration, but the controlling artifact is not available here. |

## Reading paths

- New backend or frontend developer: [Architecture](architecture.md) then [Developer guide](developer-guide.md) and [Interfaces](interfaces.md).
- Device or integration developer: [Workflows](workflows.md) and the MQTT/Kafka sections of [Interfaces](interfaces.md).
- DevOps engineer: [Deployment and operations](deployment-operations.md) and [Technical gap register](gap-register.md).
- Database developer: [Domain model](domain-model.md) and the migration guidance in the [Developer guide](developer-guide.md).

## Handbook contents

| Document | Purpose |
|---|---|
| [Architecture](architecture.md) | System boundaries, components, stack, and deployment topology. |
| [Developer guide](developer-guide.md) | Setup, environment, development, testing, and debugging. |
| [Domain model](domain-model.md) | Persistent domains, identifiers, relationships, and schema authority. |
| [Interfaces](interfaces.md) | REST, Socket.IO, MQTT, Kafka, and SELMOS contracts. |
| [Workflows](workflows.md) | End-to-end technical sequence diagrams. |
| [Deployment and operations](deployment-operations.md) | Staging layout, jobs, logging, health, and troubleshooting. |
| [Technical gap register](gap-register.md) | Verified drift, risks, and missing controls. |

## Repository boundaries

The main system repository contains the Express API, the legacy V1 browser client, migrations, and the base Compose definition. In the inspected environment it is located at `/opt/s5/source/s5_main_server` and exposed through `/opt/s5/staging/app`.

The primary React/Vite V2 client is a separate repository at `/opt/s5/my-react-project`. It is deployed separately under `/v2/`; this handbook describes its integration points but does not move or duplicate its source.

## Documentation safety

Examples use placeholders such as `<otbr-id>`, `<eui64>`, and `<firmware-url>`. Do not copy credentials, public addresses, production device identifiers, or raw production telemetry into this handbook.
