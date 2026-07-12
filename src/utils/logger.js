const fs = require("fs");
const fsPromises = require("fs").promises;
const path = require("path");

const {
  LOG_FILE_PATH,
  NEWLINE_TEXT,
  ERROR_TEXT,
  VERSION,
  MAX_STREAMS,
  INFO_TEXT,
  MEDIA_TEXT,
} = require(process.cwd() + "/src/config");

const state = require(process.cwd() + "/src/core/state");

const BATCH_ERROR_LOG = path.resolve(path.dirname(LOG_FILE_PATH), 'obs_batch_errors.log');

const ANSI = {
  SAVE: "\x1b[s",
  RESTORE: "\x1b[u",
  CLEAR_SCREEN: "\x1b[2J",
  CLEAR_LINE: "\x1b[K",
  MOVE: (row, col = 1) => `\x1b[${row};${col}H`,
  HIDE_CURSOR: "\x1b[?25l",
  SHOW_CURSOR: "\x1b[?25h",
  TOP_LEFT: "┌",
  TOP_RIGHT: "┐",
  BOTTOM_LEFT: "└",
  BOTTOM_RIGHT: "┘",
  HORIZONTAL: "─",
  VERTICAL: "│",
  LEFT_T: "├",
  RIGHT_T: "┤",
};

const LOG_COLOURS = {
  reset: "\x1b[0m",
  "fatal error": "\x1b[41;97m",
  error: "\x1b[31m",
  warn: "\x1b[33m",
  info: "\x1b[32m",
  debug: "\x1b[35m",
  system: "\x1b[36m",
  stderr: "\x1b[91m",
  obs: "\x1b[94m",
  camera: "\x1b[92m",
  batc: "\x1b[96m",
  qr: "\x1b[95m",
  media: "\x1b[34m",
  rotation: "\x1b[36m",
  ai: "\x1b[95m",
  chat: "\x1b[96m",
  youtube: "\x1b[93m",
  jukebox: "\x1b[33m",
  default: "\x1b[37m",
  timestamp: "\x1b[90m",
};

const terminalState = {
  title: "",
  media: "",
  slots: "",
  logs: [],
  dirty: { header: true, slots: true, title: true, media: true, logs: true },
  fullRedraw: true,
};

let terminalTimer = null;
let logFilter = null;

// Asynchronous error logger for batch failures
async function logBatchError(payload, error) {
  const entry = `[${getTimestamp()}] ERROR: ${error.message}\nPAYLOAD: ${JSON.stringify(payload, null, 2)}\n\n`;
  try {
    const dir = path.dirname(BATCH_ERROR_LOG);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    await fsPromises.appendFile(BATCH_ERROR_LOG, entry, "utf8");
  } catch (err) {
    process.stderr.write(`[${ERROR_TEXT}] Batch log failure: ${err.message}${NEWLINE_TEXT}`);
  }
}

function colourLogLine(text) {
  if (!text) return "";
  const match = String(text).match(/^(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}) \[([^\]]+)\]\[([^\]]+)\](.*)$/);
  if (!match) return text;
  const [, timestamp, category, module, message] = match;
  const categoryColour = LOG_COLOURS[category.toLowerCase()] || LOG_COLOURS.default;
  const moduleColour = LOG_COLOURS[module.toLowerCase()] || LOG_COLOURS.default;
  return `${LOG_COLOURS.timestamp}${timestamp}${LOG_COLOURS.reset} ${categoryColour}[${category}]${LOG_COLOURS.reset}${moduleColour}[${module}]${LOG_COLOURS.reset}${message}`;
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

function drawBoxLine(row, width, left, fill, right) {
  process.stdout.write(`${ANSI.MOVE(row)}${left}${fill.repeat(width - 2)}${right}`);
}

function drawSeparator(row, width) {
  drawBoxLine(row, width, ANSI.LEFT_T, ANSI.HORIZONTAL, ANSI.RIGHT_T);
}

function getTimestamp() {
  const now = new Date();
  return `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
}

function setLogFilter(filterFn) {
  logFilter = filterFn;
}

function drawLine(row, text, width) {
  const contentWidth = width - 4;
  const raw = String(text || "").replace(/\n/g, " ").slice(0, contentWidth);
  const coloured = colourLogLine(raw);
  const padding = Math.max(0, contentWidth - stripAnsi(coloured).length);
  process.stdout.write(`${ANSI.MOVE(row)}│ ${coloured}${" ".repeat(padding)} `);
  process.stdout.write(`${ANSI.MOVE(row, width - 1)} │`);
}

function redrawLogs(height, width) {
  const logStart = 9;
  const logEnd = height - 1;
  const logHeight = Math.max(0, logEnd - logStart + 1);
  const visibleLogs = terminalState.logs.slice(-logHeight);
  for (let i = 0; i < logHeight; i++) {
    drawLine(logStart + i, visibleLogs[i] || "", width);
  }
}

function updateSlotStatus() {
  const slots = [];
  for (let i = 1; i <= MAX_STREAMS; i++) {
    slots.push(`[${i}] ${(state.activeWindows[i] || "-----").toUpperCase()}`);
  }
  updateTerminalLine("slots", INFO_TEXT, MEDIA_TEXT, `Slots: ${slots.join("   ")}`);
}

function renderTerminal() {
  try {
    if (!process.stdout.isTTY) return;
    const width = process.stdout.columns || 80;
    const height = process.stdout.rows || 24;

    let output = ANSI.HIDE_CURSOR + ANSI.SAVE;
    if (terminalState.fullRedraw) {
      output += ANSI.CLEAR_SCREEN;
      process.stdout.write(output);
      drawBoxLine(1, width, ANSI.TOP_LEFT, ANSI.HORIZONTAL, ANSI.TOP_RIGHT);
      redrawHeader(width);
      drawSeparator(4, width);
      drawSeparator(8, width);
      drawBoxLine(height, width, ANSI.BOTTOM_LEFT, ANSI.HORIZONTAL, ANSI.BOTTOM_RIGHT);
      terminalState.dirty = { header: true, slots: true, title: true, media: true, logs: true };
      terminalState.fullRedraw = false;
      output = "";
    }

    if (terminalState.dirty.title) { drawLine(5, terminalState.title, width); terminalState.dirty.title = false; }
    if (terminalState.dirty.media) { drawLine(6, terminalState.media, width); terminalState.dirty.media = false; }
    if (terminalState.dirty.slots) { drawLine(7, terminalState.slots, width); terminalState.dirty.slots = false; }
    if (terminalState.dirty.logs) { redrawLogs(height, width); terminalState.dirty.logs = false; }

    process.stdout.write(ANSI.MOVE(height + 1, 1) + ANSI.SHOW_CURSOR);
  } catch {}
}

function updateTerminalLine(name, tag1, tag2, value) {
  if (Object.prototype.hasOwnProperty.call(terminalState, name) && terminalState[name] !== value) {
    terminalState[name] = value;
    if (terminalState.dirty[name] !== undefined) terminalState.dirty[name] = true;
  }
}

function setupTerminalUI() {
  try {
    fs.appendFileSync(LOG_FILE_PATH, NEWLINE_TEXT.repeat(24) + `${getTimestamp()} --- ODZBot Engine Startup ${VERSION} ---${NEWLINE_TEXT}`, "utf8");
    if (process.stdout.isTTY) {
      process.stdout.write(ANSI.CLEAR_SCREEN);
      process.stdout.on("resize", () => { terminalState.fullRedraw = true; });
      if (!terminalTimer) terminalTimer = setInterval(renderTerminal, 100);
    }
  } catch (fileErr) {
    process.stderr.write(`[${ERROR_TEXT}] Failed to open logfile: ${fileErr.message}${NEWLINE_TEXT}`);
  }
  process.on("SIGINT", () => {
    if (terminalTimer) clearInterval(terminalTimer);
    process.stdout.write(ANSI.SHOW_CURSOR + ANSI.MOVE((process.stdout.rows || 24) + 2, 1));
    process.exit(0);
  });
}

function redrawHeader(width) {
  drawLine(2, `ODZBot Engine ${VERSION}`, width);
  drawLine(3, "Author: Gregory Fenton, M0ODZ", width);
  updateSlotStatus();
}

async function rawLogToVirtualWindow(rawMessage) {
  try {
    let logType = "system";
    const match = rawMessage.match(/^\[([^\]]+)\]/);
    if (match) logType = match[1].toLowerCase();
    if (logFilter && !(await logFilter(logType, rawMessage))) return;

    const stampedMessage = `${getTimestamp()} ${rawMessage}`;
    if (process.stdout.isTTY) {
      terminalState.logs.push(stampedMessage);
      terminalState.dirty.logs = true;
      const maxLines = Math.max(1, (process.stdout.rows || 24) - 6);
      while (terminalState.logs.length > maxLines) terminalState.logs.shift();
    } else {
      console.log(stampedMessage);
    }
    // Async append to prevent event loop blocking
    await fsPromises.appendFile(LOG_FILE_PATH, `${stampedMessage}${NEWLINE_TEXT}`, "utf8");
  } catch (err) {
    process.stderr.write(`[${ERROR_TEXT}] Logging system failure: ${err.message}${NEWLINE_TEXT}`);
  }
}

function logToVirtualWindow(module, type, detail) {
  const payload = typeof detail === "object" ? JSON.stringify(detail) : detail;
  rawLogToVirtualWindow(`[${module}][${type}] ${payload}`);
}

module.exports = {
  setupTerminalUI,
  rawLogToVirtualWindow,
  logToVirtualWindow,
  getTimestamp,
  setLogFilter,
  updateTerminalLine,
  updateSlotStatus,
  logBatchError
};
