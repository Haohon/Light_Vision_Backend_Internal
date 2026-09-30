# S5 staging deployment

How the staging server runs Light Vision. The application code lives in its own repositories; this one holds only the staging setup.

| File | What it is |
|---|---|
| `docker-compose.staging.yml` | Staging overrides, merged with the backend repo's `docker-compose.yml` |
| `docker-compose.s5-web-runtime.yml` | Runtime settings for the web container |
| `mosquitto/mosquitto.conf` | MQTT broker config |
| `.env.example` | The variables `.env` must define. The real `.env` is not in Git. |
| `s5_frontend_api_reference.md` | API reference for the frontend |

`app` on the server is a shortcut to `/opt/s5/source/s5_main_server` (the backend repository) and is not stored here.

Start or restart the API on staging:

```bash
cd /opt/s5/source/s5_main_server
docker compose -p s5_staging -f docker-compose.yml -f /opt/s5/staging/docker-compose.staging.yml up -d --no-deps s5-api
```
