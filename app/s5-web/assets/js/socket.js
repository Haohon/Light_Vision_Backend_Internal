// //export const socket = io("http://localhost:8081");  // Connect to backend server

// // assets/js/socket.js
// import { getApiBase } from './config.js';  // ✅ Dynamic: Resolves to correct host:8081
// import io from 'socket.io-client';         // ✅ Socket.IO client import

// export const socket = io(getApiBase());    // ✅ Connects dynamically (local/remote)

// socket.on("connect", () => {
//   console.log("✅ Connected to backend via Socket.IO");
// });

// socket.on("disconnect", () => {
//   console.warn("⚠️ Disconnected from Socket.IO server");
// });

// socket.on("connect_error", (err) => {
//   console.error("❌ Socket.IO connection error:", err.message);
// });

// assets/js/socket.js - CDN Socket.IO (ES Module Compatible)
// import { getApiBase } from './config.js';
// import { io } from '/node_modules/socket.io-client/dist/socket.io.esm.min.js';  // ✅ Browser-Ready ES Module

// export const socket = io(getApiBase(), {
//   transports: ['websocket', 'polling'],
//   autoConnect: true
// });

import { getApiBase } from './config.js';
import { io } from '/node_modules/socket.io-client/dist/socket.io.esm.min.js';

const API_BASE = getApiBase();

export const socket = io(API_BASE, {
  transports: ['websocket', 'polling'],
  autoConnect: true
});


// Event Handlers
socket.on("connect", () => {
  console.log("✅ Connected to backend via Socket.IO");
});

socket.on("disconnect", () => {
  console.warn("⚠️ Disconnected from Socket.IO server");
});

socket.on("connect_error", (err) => {
  console.error("❌ Socket.IO connection error:", err.message);
});

//==========
// assets/js/socket.js
