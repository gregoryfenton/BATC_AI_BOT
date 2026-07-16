const { TEXT_WIDTH, BAR_WIDTH, GLYPHS, POSITION_WIDTH, MEDIA_TEXT, CHAT_TEXT } = require(process.cwd() + "/src/config");
const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);

function cleanForOBS(text) {
  if (!text) return "";
  let str = String(text).substring(0, 2500);
  str = str.replace(/[\x00-\x1F\x7F-\x9F]/g, "");
  str = str.replace(/&/g, "&amp;");
  return str.replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function cleanTitleOld(file) {
  try {
    return file
      .replace(/\.[^.]+$/, "")
      .replace(/\[.*?\]/g, "")
      .replace(/^.*?(?=[A-Za-z])/, "")
      .replace(/\s+/g, " ")
      .replace(/_/g, " ")
      .trim();
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, MEDIA_TEXT, `cleanTitle failed: ${err.message}`);
    return file;
  }
}

function cleanTitle(file) {
  try {
    return file
      .replace(/\.[^.]+$/, "")
      .replace(/\[.*?\]/g, "")
      .replace(/^\d{8}\s*[-_ ]?\s*/, "")
      .replace(/\s+/g, " ")
      .replace(/_/g, " ")
      .trim();
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, MEDIA_TEXT, `cleanTitle failed: ${err.message}`);
    return file;
  }
}

function centre(text, cursor = 0, duration = 0, scrollOffset = 0) {
  const timestamp = ` [${fmt(cursor)}/${fmt(duration)}]`;
  const availableWidth = TEXT_WIDTH - timestamp.length;

  try {
    let display = text;
    if (text.length > availableWidth) {
      const padded = text + "  ";
      const loop = padded + padded;
      display = loop.substring(
        scrollOffset % padded.length,
        (scrollOffset % padded.length) + availableWidth,
      );
    } else {
      display = text.padEnd(availableWidth, " ");
    }

    return display + timestamp;
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, CHAT_TEXT, `centre failed: ${err.message}`);
    return (text + timestamp).substring(0, TEXT_WIDTH);
  }
}

function makeBar(pos, duration) {
  try {
    const ratio = duration > 0 ? pos / duration : 0;
    const total = BAR_WIDTH * 8;
    const p = Math.floor(ratio * total);
    let out = "";
    for (let i = 0; i < BAR_WIDTH; i++) {
      const v = p - i * 8;
      if (v <= 0) out += ":";
      else out += GLYPHS[Math.min(8, Math.max(0, v))];
    }
    return `${out}`;
  } catch (err) {
    return `[]`;
  }
}

function fmt(ms) {
  try {
    const s = Math.floor(ms / 1000);
    return (
      String(Math.floor(s / 3600)).padStart(2, "0") +
      ":" +
      String(Math.floor((s % 3600) / 60)).padStart(2, "0") +
      ":" +
      String(s % 60).padStart(2, "0")
    );
  } catch (err) {
    return "00:00:00";
  }
}

module.exports = { cleanForOBS, cleanTitle, centre, makeBar, fmt };
