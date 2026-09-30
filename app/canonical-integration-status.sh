#!/usr/bin/env bash
# Verdict on the Kafka canonical heartbeat integration.
# Every check prints PASS / FAIL / PENDING and the evidence behind it.
PG="docker exec s5_staging-postgres-1 psql -U postgres -d s5db -t -A"
K="docker exec lightvision-kafka /opt/kafka/bin"
pass=0; fail=0; pend=0
ok()   { echo "  PASS     $1"; pass=$((pass+1)); }
bad()  { echo "  FAIL     $1"; fail=$((fail+1)); }
wait_() { echo "  PENDING  $1"; pend=$((pend+1)); }

echo "=================================================================="
echo " CANONICAL HEARTBEAT INTEGRATION — $(TZ=Asia/Kuala_Lumpur date '+%a %d %b %H:%M MYT')"
echo "=================================================================="

echo; echo "[1] Consumer"
up=$(docker ps --filter name=s5_staging-s5-api-1 --format '{{.Status}}')
[ -n "$up" ] && ok "API container: $up" || bad "API container is not running"
lag=$(timeout 60 $K/kafka-consumer-groups.sh --bootstrap-server lightvision-kafka:29092 \
  --describe --group s5-api-canonical-heartbeat-v1 2>/dev/null | awk 'NR>1 && NF{p++; l+=$6} END{print (p+0)":"(l+0)}')
parts=${lag%%:*}; lagv=${lag##*:}
[ "${parts:-0}" -ge 12 ] && ok "partitions assigned: $parts" || bad "only $parts partitions assigned (expected 12+)"
[ "${lagv:-1}" -eq 0 ] && ok "consumer lag: 0 (caught up)" || bad "consumer lag: $lagv"

echo; echo "[2] All three node classes ingested in the last 12h"
for c in node-zigbee node-ftd node-otbr; do
  r=$($PG -c "select count(*)||'/'||count(distinct node_id) from canonical_node_observations
       where data_source='CANONICAL_HEARTBEAT_V1' and canonical_payload->>'node_class'='$c'
         and received_at > now() - interval '12 hours';" 2>/dev/null)
  hb=${r%%/*}
  if [ "${hb:-0}" -gt 0 ]; then ok "$c — $r heartbeats/nodes"
  elif [ "$c" = "node-zigbee" ]; then wait_ "$c — none yet (only transmits 18:00-05:00 MYT)"
  else bad "$c — nothing in 12h"; fi
done

echo; echo "[3] Processing errors"
errs=$(docker logs --since 12h s5_staging-s5-api-1 2>&1 | grep -oE 'failed=[0-9]+' | awk -F= '{s+=$2} END{print s+0}')
[ "${errs:-0}" -eq 0 ] && ok "failed=0 across the last 12h" || bad "failed=$errs — inspect the logs"

echo; echo "[4] The 267 migrated nodes"
d=$($PG -c "select count(*) from devices where otbr_id='s3-gw-01';" 2>/dev/null)
[ "${d:-0}" -eq 267 ] && ok "devices rows: $d/267" || bad "devices rows: $d (expected 267)"
gw=$($PG -c "select count(*) from otbrs where otbr_id='s3-gw-01';" 2>/dev/null)
[ "${gw:-0}" -eq 1 ] && ok "gateway row present (carries parliament)" || bad "gateway row missing — parliament grouping will break"
kafkafed=$($PG -c "select count(*) from streetlight_rule_states
   where data_source='CANONICAL_HEARTBEAT_V1';" 2>/dev/null)
if [ "${kafkafed:-0}" -gt 0 ]; then ok "rule states written by Kafka: $kafkafed lantern(s)"
else wait_ "no rule state owned by Kafka yet (expected once zigbee reports)"; fi

echo; echo "[5] Brokers not crossed (the network-alias trap)"
s5=$(docker exec s5_staging-s5-api-1 getent hosts s5-kafka 2>/dev/null | awk '{print $1}')
lv=$(docker exec s5_staging-s5-api-1 getent hosts lightvision-kafka 2>/dev/null | awk '{print $1}')
[ -n "$s5" ] && [ "$s5" != "$lv" ] && ok "s5-kafka=$s5 distinct from lightvision-kafka=$lv" \
  || bad "own broker and ingestion broker resolve alike ($s5 / $lv)"
own=$(docker exec s5_staging-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server s5-kafka:29092 --list 2>/dev/null | grep -c main-server-group)
[ "${own:-0}" -ge 1 ] && ok "legacy consumers are on YOUR broker" || bad "legacy consumers are not on your broker"

echo; echo "[6] Gateways"
for g in "s3-s3-gw-01|s3-gw-01 (zigbee, 245 nodes)" \
         "eg912-876164|otbr-876164 (LTE)" \
         "NPmltLkEBhGk4PtX|sripetaling01 (LAN)"; do
  cid=${g%%|*}; label=${g##*|}
  line=$(docker exec lightvision-emqx emqx ctl clients list 2>/dev/null | grep -F "Client($cid," )
  if echo "$line" | grep -q "connected=true"; then
    peer=$(echo "$line" | grep -oE 'peername=[^,]+' | cut -d= -f2)
    ok "$label — MQTT session up ($peer)"
  else
    bad "$label — no MQTT session"
  fi
done

echo; echo "=================================================================="
if [ "$fail" -gt 0 ]; then echo " VERDICT: NOT INTEGRATED — $fail check(s) failing"
elif [ "$pend" -gt 0 ]; then echo " VERDICT: INTEGRATED, awaiting proof — $pend pending, $pass passing"
else echo " VERDICT: FULLY INTEGRATED AND VERIFIED — all $pass checks pass"; fi
echo "=================================================================="
