export const nodes = [
  {
    id: 1,
    otbr: "Seputeh",
    road: "Jalan Radin Bagus 3",
    coordinates: [101.6921, 3.0715],
    todaysEnergy: 6.7, // sum of night usage
    uptime: 96,
    energyConsumption: [
      0, 0, 0, 0, 0, 0,   // 00:00-05:00 (off during day) or early morning if lights off earlier
      0.2, 0.4, 0.6, 0.7, 0.8, 0.8,  // 06:00-11:00 (lights off) adjust as per schedule
      0.9, 1.0, 1.0, 0.9, 0.8, 0.7, 0.5, 0.3, 0, 0, 0, 0
    ]
  },
  {
    id: 2,
    otbr: "Seputeh",
    road: "Jalan Radin Bagus 3",
    coordinates: [101.6867, 3.1009],
    todaysEnergy: 6.0,
    uptime: 94,
    energyConsumption: [
      0, 0, 0, 0, 0, 0,
      0.1, 0.3, 0.5, 0.6, 0.7, 0.7,
      0.8, 0.9, 0.9, 0.8, 0.7, 0.6, 0.4, 0.2, 0, 0, 0, 0
    ]
  },
  {
    id: 3,
    otbr: "Seputeh",
    road: "Jalan Radin Bagus 4",
    coordinates: [101.6870, 3.1010],
    todaysEnergy: 7.2,
    uptime: 97,
    energyConsumption: [
      0, 0, 0, 0, 0, 0,
      0.3, 0.5, 0.7, 0.8, 0.9, 0.9,
      1.0, 1.1, 1.0, 0.9, 0.8, 0.7, 0.5, 0.3, 0, 0, 0, 0
    ]
  }
];

export const roadCenters = {
  "Jalan Radin Bagus 3": [101.692061, 3.071453],
  "Jalan Radin Bagus 4": [101.6870, 3.1010],
  "Jalan Radin Bagus 5": [101.6875, 3.1015]
};
