export const nodes = [
  {
    id: "FEFE", otbr: "OTBR-Sri Petaling", group: "A", status: "online", brightness: 80,
    analytics: {
      todaysEnergy: 124,
      estimatedCost: 58,
      uptime: 99.8,
      avgRSSI: -72,
      energyConsumption: [5,6,4,7,8,6,5,4],
      powerQuality: { vrms: 240, irms: 0.245, pf: 0.93 }
    }
  },
  {
    id: "FAFA", otbr: "OTBR-Sri Petaling", group: "A", status: "offline", brightness: 0,
    analytics: {
      todaysEnergy: 0,
      estimatedCost: 0,
      uptime: 0,
      avgRSSI: null,
      energyConsumption: [],
      powerQuality: { vrms: 0, irms: 0, pf: 0 }
    }
  },
  {
    id: "FABA", otbr: "OTBR-Kuchai Lama", group: "B", status: "online", brightness: 60,
    analytics: {
      todaysEnergy: 95,
      estimatedCost: 45,
      uptime: 97.5,
      avgRSSI: -68,
      energyConsumption: [4,5,6,5,7,6,5,4],
      powerQuality: { vrms: 230, irms: 0.215, pf: 0.88 }
    }
  }
];
