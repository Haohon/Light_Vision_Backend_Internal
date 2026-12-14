# S5 Technical Handbook

**Status:** describes the code as it is at handover.  
**Audience:** developers, architects and operators taking over the system

This handbook describes the S5 API and its server setup. Where the code and this handbook disagree, the code wins. The repository root [README.md](../../README.md) and [HANDOVER.md](../../HANDOVER.md) cover the handover itself: how the system ran, how to deploy, and the loose ends.

Labels used in these pages:

| Label | Meaning |
|---|---|
| **Active** | Mounted or started by the running API |
| **Legacy** | Kept for older devices or clients; nothing current depends on it |
| **Client-only expectation** | The website expects it, but the server has no matching interface |
| **Unverified** | Depends on something outside this repository |

## Reading paths

- New backend developer: [Architecture](architecture.md), then [Developer guide](developer-guide.md) and [Interfaces](interfaces.md).
- Device or integration developer: [Workflows](workflows.md), the MQTT and Kafka sections of [Interfaces](interfaces.md), and [CANONICAL_HEARTBEAT_FLOW.md](../s5-api/CANONICAL_HEARTBEAT_FLOW.md).
- Rule engine: [STREETLIGHT_RULE_ENGINE_V2.md](../s5-api/STREETLIGHT_RULE_ENGINE_V2.md).
- Operator / DevOps: [Deployment and operations](deployment-operations.md) and the [gap register](gap-register.md).
- Database developer: [Domain model](domain-model.md) and the database section of the [Developer guide](developer-guide.md).

## Contents

| Document | Purpose |
|---|---|
| [Architecture](architecture.md) | System boundaries, components, stack, startup |
| [Developer guide](developer-guide.md) | Layout, setup, environment, scripts, tests |
| [Domain model](domain-model.md) | Tables, identifiers and relationships |
| [Interfaces](interfaces.md) | REST, sign-in, Socket.IO, MQTT, Kafka, SELMOS; removed features |
| [Workflows](workflows.md) | End-to-end sequences |
| [Deployment and operations](deployment-operations.md) | Compose, zero-downtime deploys, health, jobs, logs, troubleshooting |
| [Gap register](gap-register.md) | Known gaps and risks |

## Repository boundaries

This repository holds the API (`app/s5-api`), its compose files and the deploy tooling. On the server, `/opt/s5/source/s5_main_server` is a link to `app/`.

The website, LightVision, is a separate repository (my-react-project), served under `/v2/`. This handbook covers only how it talks to the API. The old V1 website is retired.

The ingestion stack (the `lightvision-*` containers and the brokers it runs) belongs to another team; the API reads from it and sends commands through it.

## Documentation safety

Examples use placeholders such as `<otbr-id>` and `<eui64>`. Do not put credentials, public addresses, production device identifiers or raw telemetry in these pages.
