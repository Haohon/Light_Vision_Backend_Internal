# S5 API and server setup

The backend of the LightVision street-lighting dashboard, and the server
setup around it. The website is a separate repository (my-react-project).

**The project ended in December 2026. Start with [HANDOVER.md](HANDOVER.md)**:
what the system is, how it ran, how to deploy without downtime, and the loose
ends.

| Path | What it is |
|---|---|
| `app/s5-api/` | The API (Node.js, Express, Socket.IO, Sequelize, Kafka, MQTT) |
| `app/docs/` | The technical handbook: architecture, interfaces, workflows, operations |
| `app/docker-compose.yml` | The base compose file for the API stack |
| `docker-compose.staging.yml` | The server's settings on top of the base file |
| `docker-compose.test.yml` | The live project's (`s5_test`) own ports and settings |
| `overrides/` | Further compose overrides used by the live project, and `deploy-s5-test.sh` |
| `bin/s5-api-deploy.sh` | Zero-downtime deploy of the API |
| `door/door.mjs` | The API's front door: holds requests while one API copy hands over to the next |
| `mosquitto/mosquitto.conf` | MQTT broker config |
| `app/gateway-health.sh` | Checks a gateway's MQTT session, data flow and database rows |
| `.env.example`, `app/.env.example` | The variables the real `.env` files define. Those are not in git |

On the server, `/opt/s5/source/s5_main_server` is a link to `app/`.

Never restart or recreate the API container to ship a change: use the
handover described in HANDOVER.md.
