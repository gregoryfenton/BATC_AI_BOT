const fs = require("fs");
const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);
const { OBS_TEXT } = require(process.cwd() + "/src/config");

function getObsPid() {
  try {
    for (const p of fs.readdirSync("/proc")) {
      if (!/^[0-9]+$/.test(p)) continue;
      try {
        const cmd = fs.readFileSync(`/proc/${p}/cmdline`, "utf8");
        const args = cmd.split("\0");
        const executable = args[0];
        if (executable === "/usr/bin/obs" || executable === "obs") {
          return p;
        }
      } catch (innerErr) {}
    }
  } catch (err) {
    if (!/\permission denied$/i.test(err.message)) {
      logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `getObsPid failed: ${err.message}`);
    }
  }
  return null;
}

function getMediaFiles(pid) {
  const fdDir = `/proc/${pid}/fd`;
  const out = [];
  try {
    for (const fd of fs.readdirSync(fdDir)) {
      try {
        const t = fs.readlinkSync(`${fdDir}/${fd}`);
        if (/\.(mp4|mkv)$/i.test(t)) out.push(t);
      } catch (innerErr) {}
    }
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `getMediaFiles failed: ${err.message}`);
  }
  return out;
}

module.exports = { getObsPid, getMediaFiles };
