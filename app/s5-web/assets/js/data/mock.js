export const nodes = [
  { id: "8E9D", lat: 3.070714, lng: 101.692948, status: "online",  ack_code: "H1", vrms: 240.01, irms: 0.245, powerW: 72, pf: 0.93, group: "A1", brightness: 80 },
  { id: "8E9C", lat: 3.070247, lng: 101.692948, status: "offline", powerW:  0, pf: 0.00, group: "A1", brightness:  0 },
  { id: "8EA7", lat: 3.070714, lng: 101.692305, status: "online",  powerW: 55, pf: 0.88, group: "B2", brightness: 60 },
  { id: "8EA6", lat: 3.070247, lng: 101.692298, status: "warning", powerW: 40, pf: 0.65, group: "B2", brightness:100 },

  { id: "8EB1", lat: 3.071100, lng: 101.693500, status: "online",  ack_code: "H2", vrms: 239.8, irms: 0.230, powerW: 68, pf: 0.91, group: "C1", brightness: 75 },
  { id: "8EB2", lat: 3.070900, lng: 101.693200, status: "offline", powerW: 0, pf: 0.00, group: "C1", brightness: 0 },
  { id: "8EB3", lat: 3.070500, lng: 101.693700, status: "warning", powerW: 50, pf: 0.70, group: "C2", brightness: 90 },
  { id: "8EB4", lat: 3.070300, lng: 101.693400, status: "online",  ack_code: "H3", vrms: 240.2, irms: 0.250, powerW: 75, pf: 0.95, group: "C2", brightness: 85 },
  { id: "8EB5", lat: 3.070800, lng: 101.692900, status: "offline", powerW: 0, pf: 0.00, group: "D1", brightness: 0 },
  { id: "8EB6", lat: 3.070600, lng: 101.692600, status: "warning", powerW: 45, pf: 0.68, group: "D1", brightness: 95 }
];

export const alerts = [
  { id:1, title:"Low PF on FEED", ts:"12:10", sev:"warning" },
  { id:2, title:"Node BC12 offline", ts:"11:55", sev:"critical" },
  { id:3, title:"Router change detected", ts:"11:47", sev:"info" },
];
export const OTBR_COUNT = 10;



export const assets = [
  { type: "FTD", stock: 12, min: 5, max: 20 },
  { type: "Sensor", stock: 50, min: 20, max: 60 },
  { type: "Driver", stock: 8, min: 3, max: 15 },
  { type: "OTBR", stock: 4, min: 2, max: 10 }
];

export const lifecycleCosts = {
  months: ["Jan","Feb","Mar","Apr","May","Jun"],
  costs: [1200, 1150, 1100, 1050, 1000, 950]
};