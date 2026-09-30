-- Repair for s5db after VM migration: the restore dropped ALL constraints
-- and left every sequence at 1. Adds back primary keys and resyncs sequences.
-- Verified beforehand: no NULLs and no duplicate key values in any table.
BEGIN;

-- 1. Resync sequences to max(id) so new inserts don't collide.
SELECT setval('public.active_profile_attempts_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."active_profile_attempts"), 1), true);
SELECT setval('public.active_profile_jobs_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."active_profile_jobs"), 1), true);
SELECT setval('public.active_profile_schedules_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."active_profile_schedules"), 1), true);
SELECT setval('public.alerts_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."alerts"), 1), true);
SELECT setval('public.canonical_node_observations_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."canonical_node_observations"), 1), true);
SELECT setval('public.commission_logs_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."commission_logs"), 1), true);
SELECT setval('public.device_alerts_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."device_alerts"), 1), true);
SELECT setval('public.device_events_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."device_events"), 1), true);
SELECT setval('public.device_fault_episodes_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."device_fault_episodes"), 1), true);
SELECT setval('public.devices_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."devices"), 1), true);
SELECT setval('public.fpc_commands_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."fpc_commands"), 1), true);
SELECT setval('public.fpc_controllers_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."fpc_controllers"), 1), true);
SELECT setval('public.fpc_lifecycle_events_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."fpc_lifecycle_events"), 1), true);
SELECT setval('public.fpc_manufacturing_records_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."fpc_manufacturing_records"), 1), true);
SELECT setval('public.fpc_mqtt_messages_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."fpc_mqtt_messages"), 1), true);
SELECT setval('public.groups_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."groups"), 1), true);
SELECT setval('public.heartbeats_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."heartbeats"), 1), true);
SELECT setval('public.incident_transitions_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."incident_transitions"), 1), true);
SELECT setval('public.inventory_assets_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."inventory_assets"), 1), true);
SELECT setval('public.inventory_items_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."inventory_items"), 1), true);
SELECT setval('public.inventory_poles_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."inventory_poles"), 1), true);
SELECT setval('public.kwh_reports_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."kwh_reports"), 1), true);
SELECT setval('public.lantern_models_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."lantern_models"), 1), true);
SELECT setval('public.lantern_profiles_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."lantern_profiles"), 1), true);
SELECT setval('public.network_events_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."network_events"), 1), true);
SELECT setval('public.night_operation_lantern_daily_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."night_operation_lantern_daily"), 1), true);
SELECT setval('public.ota_attempts_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."ota_attempts"), 1), true);
SELECT setval('public.ota_jobs_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."ota_jobs"), 1), true);
SELECT setval('public.otbrs_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."otbrs"), 1), true);
SELECT setval('public.profiles_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."profiles"), 1), true);
SELECT setval('public.schedules_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."schedules"), 1), true);
SELECT setval('public.selmos_heartbeats_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."selmos_heartbeats"), 1), true);
SELECT setval('public.streetlight_rule_events_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."streetlight_rule_events"), 1), true);
SELECT setval('public.tickets_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."tickets"), 1), true);
SELECT setval('public.time_profile_attempts_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."time_profile_attempts"), 1), true);
SELECT setval('public.time_profile_jobs_id_seq', GREATEST((SELECT COALESCE(MAX("id"),0) FROM public."time_profile_jobs"), 1), true);

-- 2. Restore primary keys (matches the Sequelize model definitions).
ALTER TABLE public."account_users" ADD CONSTRAINT "account_users_pkey" PRIMARY KEY ("id");
ALTER TABLE public."active_profile_attempts" ADD CONSTRAINT "active_profile_attempts_pkey" PRIMARY KEY ("id");
ALTER TABLE public."active_profile_jobs" ADD CONSTRAINT "active_profile_jobs_pkey" PRIMARY KEY ("id");
ALTER TABLE public."active_profile_schedules" ADD CONSTRAINT "active_profile_schedules_pkey" PRIMARY KEY ("id");
ALTER TABLE public."alerts" ADD CONSTRAINT "alerts_pkey" PRIMARY KEY ("id");
ALTER TABLE public."blackout_states" ADD CONSTRAINT "blackout_states_pkey" PRIMARY KEY ("group_id");
ALTER TABLE public."canonical_node_observations" ADD CONSTRAINT "canonical_node_observations_pkey" PRIMARY KEY ("id");
ALTER TABLE public."commission_logs" ADD CONSTRAINT "commission_logs_pkey" PRIMARY KEY ("id");
ALTER TABLE public."device_alerts" ADD CONSTRAINT "device_alerts_pkey" PRIMARY KEY ("id");
ALTER TABLE public."device_events" ADD CONSTRAINT "device_events_pkey" PRIMARY KEY ("id");
ALTER TABLE public."device_fault_episodes" ADD CONSTRAINT "device_fault_episodes_pkey" PRIMARY KEY ("id");
ALTER TABLE public."devices" ADD CONSTRAINT "devices_pkey" PRIMARY KEY ("id");
ALTER TABLE public."groups" ADD CONSTRAINT "groups_pkey" PRIMARY KEY ("id");
ALTER TABLE public."heartbeats" ADD CONSTRAINT "heartbeats_pkey" PRIMARY KEY ("id");
ALTER TABLE public."inventory_assets" ADD CONSTRAINT "inventory_assets_pkey" PRIMARY KEY ("id");
ALTER TABLE public."inventory_items" ADD CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id");
ALTER TABLE public."inventory_poles" ADD CONSTRAINT "inventory_poles_pkey" PRIMARY KEY ("id");
ALTER TABLE public."kwh_reports" ADD CONSTRAINT "kwh_reports_pkey" PRIMARY KEY ("id");
ALTER TABLE public."lantern_command_expectations" ADD CONSTRAINT "lantern_command_expectations_pkey" PRIMARY KEY ("identity_key");
ALTER TABLE public."lantern_fault_states" ADD CONSTRAINT "lantern_fault_states_pkey" PRIMARY KEY ("identity_key");
ALTER TABLE public."lantern_models" ADD CONSTRAINT "lantern_models_pkey" PRIMARY KEY ("id");
ALTER TABLE public."lantern_power_loss_states" ADD CONSTRAINT "lantern_power_loss_states_pkey" PRIMARY KEY ("identity_key");
ALTER TABLE public."lantern_profiles" ADD CONSTRAINT "lantern_profiles_pkey" PRIMARY KEY ("id");
ALTER TABLE public."latest_heartbeats" ADD CONSTRAINT "latest_heartbeats_pkey" PRIMARY KEY ("node_id");
ALTER TABLE public."network_events" ADD CONSTRAINT "network_events_pkey" PRIMARY KEY ("id");
ALTER TABLE public."night_operation_lantern_daily" ADD CONSTRAINT "night_operation_lantern_daily_pkey" PRIMARY KEY ("id");
ALTER TABLE public."ota_attempts" ADD CONSTRAINT "ota_attempts_pkey" PRIMARY KEY ("id");
ALTER TABLE public."ota_jobs" ADD CONSTRAINT "ota_jobs_pkey" PRIMARY KEY ("id");
ALTER TABLE public."otbrs" ADD CONSTRAINT "otbrs_pkey" PRIMARY KEY ("id");
ALTER TABLE public."profiles" ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");
ALTER TABLE public."schedules" ADD CONSTRAINT "schedules_pkey" PRIMARY KEY ("id");
ALTER TABLE public."selmos_heartbeats" ADD CONSTRAINT "selmos_heartbeats_pkey" PRIMARY KEY ("id");
ALTER TABLE public."selmos_node_statuses" ADD CONSTRAINT "selmos_node_statuses_pkey" PRIMARY KEY ("node_id");
ALTER TABLE public."streetlight_area_rule_states" ADD CONSTRAINT "streetlight_area_rule_states_pkey" PRIMARY KEY ("scope_key");
ALTER TABLE public."streetlight_rule_events" ADD CONSTRAINT "streetlight_rule_events_pkey" PRIMARY KEY ("id");
ALTER TABLE public."streetlight_rule_states" ADD CONSTRAINT "streetlight_rule_states_pkey" PRIMARY KEY ("identity_key");
ALTER TABLE public."tickets" ADD CONSTRAINT "tickets_pkey" PRIMARY KEY ("id");
ALTER TABLE public."time_profile_attempts" ADD CONSTRAINT "time_profile_attempts_pkey" PRIMARY KEY ("id");
ALTER TABLE public."time_profile_jobs" ADD CONSTRAINT "time_profile_jobs_pkey" PRIMARY KEY ("id");

COMMIT;
