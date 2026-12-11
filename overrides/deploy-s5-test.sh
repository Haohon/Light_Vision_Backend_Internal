#!/usr/bin/env bash
set -euo pipefail

export S5_DEPLOY_PROJECT=s5_test
export S5_DEPLOY_SERVICE=s5-api
export S5_DEPLOY_DB_CONTAINER=s5_test-postgres-1
export S5_DEPLOY_DOOR_URL=http://127.0.0.1:8182/api/health
export S5_DEPLOY_IMAGE=s5_staging-s5-api

export S5_DEPLOY_COMPOSE_FILES="\
/opt/s5/source/s5_main_server/docker-compose.yml \
/opt/s5/staging/docker-compose.staging.yml \
/opt/s5/staging/docker-compose.test.yml \
/opt/s5/staging/overrides/docker-compose.api-image.yml \
/opt/s5/staging/overrides/docker-compose.production-ingestion.yml"

cd /opt/s5/source/s5_main_server

exec /opt/s5/staging/bin/s5-api-deploy.sh "$@"
