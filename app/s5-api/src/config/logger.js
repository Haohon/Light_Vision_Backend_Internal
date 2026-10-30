import fs from 'fs';
import path from 'path';
import { format as formatMessage } from 'util';
import pino from 'pino';

const LOG_DIR = process.env.LOG_DIR || path.resolve(process.cwd(), 'logs');
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const KL_OFFSET_MS = 8 * 60 * 60 * 1000;

const originalConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

const levelNames = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

let currentDate = null;
let streams = null;
let consoleBridgeInstalled = false;

function getKlDateLabel(date = new Date()) {
  const klDate = new Date(date.getTime() + KL_OFFSET_MS);
  const year = klDate.getUTCFullYear();
  const month = String(klDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(klDate.getUTCDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function ensureLogDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function createDailyStreams(dateLabel) {
  ensureLogDir();

  return {
    combined: fs.createWriteStream(path.join(LOG_DIR, `combined-${dateLabel}.log`), { flags: 'a' }),
    info: fs.createWriteStream(path.join(LOG_DIR, `info-${dateLabel}.log`), { flags: 'a' }),
    warn: fs.createWriteStream(path.join(LOG_DIR, `warn-${dateLabel}.log`), { flags: 'a' }),
    error: fs.createWriteStream(path.join(LOG_DIR, `error-${dateLabel}.log`), { flags: 'a' }),
  };
}

function closeStreams() {
  if (!streams) return;

  for (const stream of Object.values(streams)) {
    stream.end();
  }
}

function getStreams() {
  const dateLabel = getKlDateLabel();

  if (!streams || currentDate !== dateLabel) {
    closeStreams();
    currentDate = dateLabel;
    streams = createDailyStreams(dateLabel);
  }

  return streams;
}

function getLevelFileName(line) {
  try {
    const record = JSON.parse(line);
    const level = levelNames[record.level];

    if (level === 'warn') return 'warn';
    if (level === 'error' || level === 'fatal') return 'error';
    if (level === 'info') return 'info';
  } catch (err) {
    originalConsole.error('[Logger] Failed to parse log line:', err.message);
  }

  return null;
}

const fanoutStream = {
  write(line) {
    process.stdout.write(line);

    try {
      const activeStreams = getStreams();
      activeStreams.combined.write(line);

      const levelFileName = getLevelFileName(line);
      if (levelFileName && activeStreams[levelFileName]) {
        activeStreams[levelFileName].write(line);
      }
    } catch (err) {
      originalConsole.error('[Logger] Failed to write log file:', err.message);
    }
  },
};

const logger = pino(
  {
    level: LOG_LEVEL,
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'],
      censor: '[redacted]',
    },
    base: {
      service: 's5-api',
    },
  },
  fanoutStream,
);

function serializeConsoleArgs(args) {
  return args.map((arg) => {
    if (arg instanceof Error) {
      return arg.stack || arg.message;
    }

    return arg;
  });
}

export function installConsoleBridge() {
  if (consoleBridgeInstalled) return;
  consoleBridgeInstalled = true;

  console.log = (...args) => {
    logger.info({ source: 'console' }, formatMessage(...serializeConsoleArgs(args)));
  };

  console.info = (...args) => {
    logger.info({ source: 'console' }, formatMessage(...serializeConsoleArgs(args)));
  };

  console.warn = (...args) => {
    logger.warn({ source: 'console' }, formatMessage(...serializeConsoleArgs(args)));
  };

  console.error = (...args) => {
    logger.error({ source: 'console' }, formatMessage(...serializeConsoleArgs(args)));
  };
}

installConsoleBridge();

export default logger;
