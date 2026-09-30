// ticket-system.js

// -------------------- Tickets --------------------
export const tickets = [
  { id:'T001', node:'FTD01', status:'Open', severity:'High', createdBy:'System' },
  { id:'T002', node:'SEN05', status:'In-Progress', severity:'Medium', createdBy:'Staff' },
  { id:'T003', node:'DRV03', status:'Resolved', severity:'High', createdBy:'System' },
  { id:'T004', node:'FTD02', status:'Verified', severity:'Low', createdBy:'Staff' },
  { id:'T005', node:'SEN06', status:'Open', severity:'High', createdBy:'System' },
];

// -------------------- Work Orders --------------------
export const workOrders = [
  { id:'WO001', ticketId:'T001', node:'FTD01', assignedTo:'John', schedule:'2025-09-26 09:00-11:00', resources:['Replacement PSU'] },
  { id:'WO002', ticketId:'T002', node:'SEN05', assignedTo:'Anna', schedule:'2025-09-26 10:00-12:00', resources:['Check PF relay'] },
  { id:'WO003', ticketId:'T003', node:'DRV03', assignedTo:'Mike', schedule:'2025-09-26 13:00-15:00', resources:['Update Driver Firmware'] },
];

// -------------------- Firmware / OTA --------------------
export const firmwareUpdates = [
  { device:'FTD01', version:'v2.1.0', status:'Pending', scheduled:'2025-09-28' },
  { device:'SEN05', version:'v1.4.3', status:'Staged', scheduled:'2025-09-27' },
  { device:'DRV03', version:'v3.0.1', status:'Completed', scheduled:'2025-09-25' },
  { device:'FTD02', version:'v2.0.5', status:'Pending', scheduled:'2025-09-29' },
];

// -------------------- Diagnostics --------------------
export const diagnostics = [
  { device:'FTD01', test:'Ping', status:'Pass', lastRun:'2025-09-01' },
  { device:'SEN05', test:'TempCheck', status:'Fail', lastRun:'2025-09-02' },
  { device:'DRV03', test:'DriverTest', status:'Pass', lastRun:'2025-09-03' },
  { device:'FTD02', test:'VoltageCheck', status:'Pass', lastRun:'2025-09-04' },
];
