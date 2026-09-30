#!/usr/bin/env bash
# Gateway health: MQTT session -> data flowing -> reaching our DB.
echo "=== 1. MQTT SESSION (link alive?) ==========================="
docker exec lightvision-emqx emqx ctl clients list 2>/dev/null \
| grep -E "gw-01|876164|sripetaling|otbr" \
| sed -E 's/Client\(([^,]*),.*peername=([^,]*),.*connected=([a-z]*).*/  \1  peer=\2  connected=\3/' \
| sort || echo "  (EMQX unreachable)"

echo
echo "=== 2. LAST DATA SENT, per gateway (MYT) ===================="
docker logs --since 24h lightvision-telemetry-normalizer 2>&1 \
| grep -oE '^[0-9-]+ [0-9:]+.*Gateway=[^ ]+' \
| sed -E 's/^([0-9-]+ [0-9:]+).*Class=([^ ]+).*Gateway=([^ ]+).*/\3|\2|\1/' \
| awk -F'|' '{k=$1" ("$2")"; t[k]=$3} END {for (g in t) printf "  %-34s %s\n", g, t[g]}' \
| sort || echo "  (no normalizer logs)"

echo
echo "=== 3. REACHED OUR DATABASE ================================="
docker exec s5_staging-postgres-1 psql -U postgres -d s5db -t -A -F'|' -c \
"select canonical_payload->>'gateway_id', canonical_payload->>'node_class',
        count(*), count(distinct node_id), to_char(max(received_at) at time zone 'Asia/Kuala_Lumpur','YYYY-MM-DD HH24:MI')
 from canonical_node_observations
 where data_source='CANONICAL_HEARTBEAT_V1'
 group by 1,2 order by 3 desc;" 2>/dev/null \
| awk -F'|' '{printf "  %-14s %-12s hb=%-6s nodes=%-5s last=%s MYT\n",$1,$2,$3,$4,$5}' \
|| echo "  (db unreachable)"

echo
echo "=== 4. CONSUMER LAG (0 = we are caught up) =================="
docker exec lightvision-kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server lightvision-kafka:29092 --describe \
  --group s5-api-canonical-heartbeat-v1 2>/dev/null \
| awk 'NR>1 && NF{p++; lag+=$6} END{printf "  partitions=%s  total_lag=%s\n", p+0, lag+0}'
