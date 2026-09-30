# S5 Frontend API Reference

This document is for the new React + Vite frontend. The frontend should keep using the existing `s5-api` backend.

## Base Config

```env
VITE_API_BASE=http://localhost:8081
VITE_SOCKET_URL=http://localhost:8081

const API_BASE = import.meta.env.VITE_API_BASE;

export async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  if (!res.ok) {
    throw new Error(`API ${res.status}: ${path}`);
  }

  if (res.status === 204) return null;
  return res.json();
}

Core
Method	Endpoint	Purpose
GET	/api/health	Backend health check
POST	/api/logout	Logout session
Devices / Node FTD
Method	Endpoint	Purpose
GET	/api/devices	List devices
GET	/api/devices/:id	Get device
POST	/api/devices	Create device
PATCH	/api/devices/:id	Update device
DELETE	/api/devices/:id	Delete device
GET	/api/devices/nodes_locations	Node map locations
GET	/api/devices/latest-heartbeats	Latest heartbeat data
GET	/api/devices/heatmap-replay	Network heatmap replay
GET	/api/devices/ftd-search	Search FTDs
GET	/api/devices/ftd-filter-options	FTD filter options
POST	/api/devices/poll-heartbeat	Poll FTD heartbeat
POST	/api/devices/poll-all-heartbeats	Poll all FTD heartbeats
POST	/api/devices/:id/poll-heartbeat	Poll one FTD heartbeat
POST	/api/devices/:id/command	Send device command
POST	/api/devices/set-lantern-id	Link device to lantern
OTBR
Method	Endpoint	Purpose
GET	/api/otbr	List OTBRs
GET	/api/otbr/:id	Get OTBR
POST	/api/otbr	Register OTBR
PATCH	/api/otbr/:id	Update OTBR
DELETE	/api/otbr/:id	Delete OTBR
GET	/api/otbr/locations	OTBR map locations
GET	/api/otbr/ping/:ip	Ping OTBR
POST	/api/otbr/:id/status	Update runtime status
POST	/api/otbr/:id/poll-heartbeat	Poll OTBR heartbeat
POST	/api/otbr/:id/poll-ftd-all	Poll all FTDs under OTBR
POST	/api/otbr/:id/dataset	Update OTBR dataset
Compatibility alias:

/api/otbrs
Lanterns
Method	Endpoint	Purpose
GET	/api/lanterns	List lanterns
GET	/api/lanterns/:lantern_id	Get lantern
GET	/api/lanterns/by-eui64/:eui64	Get lantern by EUI64
GET	/api/lanterns/:eui64/gps	Get lantern GPS
POST	/api/lanterns/register	Register lantern
Groups
Method	Endpoint	Purpose
GET	/api/groups	List groups
POST	/api/groups	Create group
PATCH	/api/groups/:id	Update group
DELETE	/api/groups/:id	Delete group
POST	/api/groups/:id/nodes	Add node to group
DELETE	/api/groups/:groupId/nodes/:nodeId	Remove node from group
Time Profile
Method	Endpoint	Purpose
GET	/api/time_profile/get_profiles	Get global profiles
POST	/api/time_profile/update_profile	Update profile config
GET	/api/time_profile/list	Legacy profile list
POST	/api/time_profile/upsert	Legacy profile upsert
POST	/api/time_profile/:id/distribute	Distribute profile
POST	/api/time_profile/send_time_profile	Send profile command
POST	/api/time_profile/set_active	Set active profile
GET	/api/time_profile/available_node_ids	Node dropdown data
GET	/api/time_profile/available_otbr_ids	OTBR dropdown data
Time Profile Schedules
Method	Endpoint	Purpose
GET	/api/time_profile/schedules	List schedules
POST	/api/time_profile/schedules	Create schedule
DELETE	/api/time_profile/schedules/:id	Cancel schedule
GET	/api/time_profile/active_schedules	List active-profile schedules
POST	/api/time_profile/active_schedules	Create active-profile schedule
DELETE	/api/time_profile/active_schedules/:id	Cancel active-profile schedule
Time Profile Lantern / Group
Method	Endpoint	Purpose
GET	/api/time_profile/lantern/:lanternId	Get lantern profile
POST	/api/time_profile/lantern/:lanternId	Save lantern profile
POST	/api/time_profile/lantern/:lanternId/active	Set lantern active profile
POST	/api/time_profile/lantern/:lanternId/send_time_profile	Send profile to lantern
POST	/api/time_profile/lantern/:lanternId/set_active	Set active on lantern
GET	/api/time_profile/group/:groupId/profile	Get group profile
POST	/api/time_profile/group/:groupId/profile	Save group profile
POST	/api/time_profile/group/:groupId/profile/active	Set group active profile
GET	/api/time_profile/group/:groupId/eui64s	Get group members
Time Profile Smart / Jobs
Method	Endpoint	Purpose
POST	/api/time_profile/send_time_profile_smart	Smart send profile
POST	/api/time_profile/set_active_smart	Smart set active
GET	/api/time_profile/jobs	List profile jobs
POST	/api/time_profile/jobs	Create profile job
GET	/api/time_profile/jobs/:id	Get profile job
GET	/api/time_profile/jobs/:id/attempts	Get job attempts
DELETE	/api/time_profile/jobs/:id	Cancel profile job
GET	/api/time_profile/active-jobs	List active-profile jobs
POST	/api/time_profile/active-jobs	Create active-profile job
GET	/api/time_profile/active-jobs/:id	Get active-profile job
GET	/api/time_profile/active-jobs/:id/attempts	Get active job attempts
DELETE	/api/time_profile/active-jobs/:id	Cancel active-profile job
GET	/api/time_profile/expected-state	Expected profile state
GET	/api/time_profile/popup-summary	Map popup summary
GET	/api/time_profile/resolve-active-profile	Resolve active profile
Inventory
Method	Endpoint	Purpose
GET	/api/inventory	List inventory
GET	/api/inventory/dashboard	Inventory dashboard
GET	/api/inventory/poles	List poles
POST	/api/inventory/poles	Create pole
PATCH	/api/inventory/poles/:pole_id	Update pole
POST	/api/inventory/assets	Create asset
PATCH	/api/inventory/assets/:id	Update asset
POST	/api/inventory/poles/:pole_id/lanterns	Bind lantern to pole
POST	/api/inventory/lanterns/:lantern_id/node	Bind node to lantern
Analytics / Alerts / Events
Method	Endpoint	Purpose
GET	/api/analytics/network-health	Network health analytics
GET	/api/analytics/dashboard-summary	Dashboard summary
GET	/api/analytics/kwh/lantern-history	Lantern KWH history
GET	/api/kwh	KWH data
GET	/api/alerts	List alerts
GET	/api/alerts/active	Active alerts
GET	/api/alerts/:id	Get alert
PATCH	/api/alerts/:id/ack	Acknowledge alert
PATCH	/api/alerts/:id/resolve	Resolve alert
GET	/api/events	List events
GET	/api/events/:id	Get event
GET	/api/tickets	List tickets
Commands / OTA / Commissioning
Method	Endpoint	Purpose
POST	/api/lamp_control/send	Send lamp command
GET	/api/ota	List OTA jobs
GET	/api/ota/jobs	List OTA jobs
GET	/api/ota/jobs/:id	Get OTA job
POST	/api/ota/start	Start OTA rollout
POST	/api/commission/send	Send commission command
POST	/api/commissioning/send	Send commissioning command
GET	/api/commissioning/history	Commissioning history
GET	/api/commissioning/ping	Commissioning test endpoint
Reports / QR
Method	Endpoint	Purpose
GET	/api/reports/generate	Generate report
GET	/api/qr/:qr_code_id	Resolve QR as API
GET	/qr/:qr_code_id	Browser QR redirect
Socket.IO
Connect to:

import { io } from 'socket.io-client';

const socket = io(import.meta.env.VITE_SOCKET_URL, {
  transports: ['websocket', 'polling'],
});
Frontend events currently used:

heartbeat
findme
kwh_report
location_registry

ftd_registration_response
ftd_delete_response
ftd_join_request_update

otbr_status_update
otbr_heartbeat_update
otbr_self_heartbeat_update
snode_heartbeat_update

device_alert_update
device_alert_resolved
device_event_update
snode_tilt_alarm_update
unknown_snode_tilt_alarm
unknown_snode_heartbeat

commission_status_update
ota_rollout_update

snode_kwh_report_update
otbr_kwh_report_update
Recommended React API Modules
src/api/client.js
src/api/devices.js
src/api/otbr.js
src/api/lanterns.js
src/api/groups.js
src/api/timeProfiles.js
src/api/inventory.js
src/api/analytics.js
src/api/alerts.js
src/api/ota.js
src/api/commissioning.js
src/api/socket.js