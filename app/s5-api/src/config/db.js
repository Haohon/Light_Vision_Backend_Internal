// src/config/db.js

import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import path from 'path';
import { limitWebReads } from './webReadQueries.js';

// Load .env explicitly from project root
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

// Debug: check env variables
console.log('DB_NAME:', process.env.DB_NAME);
console.log('DB_USER:', process.env.DB_USER);
console.log('DB_PASS:', process.env.DB_PASS ? '***' : undefined, typeof process.env.DB_PASS);
console.log('DB_HOST:', process.env.DB_HOST);
console.log('DB_PORT:', process.env.DB_PORT);

// Initialize Sequelize
const sequelize = new Sequelize(
  process.env.DB_NAME,
  process.env.DB_USER,
  String(process.env.DB_PASS), // ensure password is string
  {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 5432,
    dialect: 'postgres',
    logging: false, // set to true to debug SQL queries
    pool: {
      max: Number(process.env.DB_POOL_MAX) || 25,
      min: Number(process.env.DB_POOL_MIN) || 2,
      idle: Number(process.env.DB_POOL_IDLE_MS) || 10000,
      acquire: Number(process.env.DB_POOL_ACQUIRE_MS) || 30000,
    },
  },
);

/*
 * Web reads (GET requests) get their own small pool whose connections carry a
 * statement time limit, so a query nobody waits for any more cannot run for
 * hours (13 Nov: one Statistics query ran 4 h after its browser had gone).
 * Background jobs, writes and transactions stay on the pool above, unlimited:
 * the night pass runs single statements of 30+ minutes. See webReadQueries.js.
 * WEB_READ_STATEMENT_TIMEOUT_MS=0 turns the split off.
 */
export const WEB_READ_STATEMENT_TIMEOUT_MS = Number(
  process.env.WEB_READ_STATEMENT_TIMEOUT_MS ?? 5 * 60_000,
);

export const createWebReadSequelize = () =>
  new Sequelize(process.env.DB_NAME, process.env.DB_USER, String(process.env.DB_PASS), {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 5432,
    dialect: 'postgres',
    logging: false,
    pool: {
      max: Number(process.env.DB_WEB_POOL_MAX) || 15,
      min: 0,
      idle: Number(process.env.DB_POOL_IDLE_MS) || 10000,
      acquire: Number(process.env.DB_POOL_ACQUIRE_MS) || 30000,
    },
    dialectOptions: {
      // Shows in pg_stat_activity, so a slow web read is told apart at a glance.
      application_name: 's5-api-web-read',
      statement_timeout: WEB_READ_STATEMENT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: WEB_READ_STATEMENT_TIMEOUT_MS,
    },
  });

if (WEB_READ_STATEMENT_TIMEOUT_MS > 0) limitWebReads(sequelize, createWebReadSequelize);

// ✅ Move debug logs here
console.log('Sequelize connected to DB:', sequelize.config.database);
console.log('Host:', sequelize.config.host);
console.log('Port:', sequelize.config.port);

// Function to connect/test DB
export const connectDB = async () => {
  try {
    await sequelize.authenticate();
    console.log('PostgreSQL connected successfully!');
  } catch (err) {
    console.error('Unable to connect to Postgres:', err);
    process.exit(1);
  }
};

// Export Sequelize instance for models
export default sequelize;

/*

import mongoose from 'mongoose';

export async function connectDB(){
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI missing');
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri);
  console.log('Mongo connected');
}
*/
