process.on("uncaughtException", err => {
    console.error("UNCAUGHT EXCEPTION:");
    console.error(err.stack);
});

process.on("unhandledRejection", err => {
    console.error("UNHANDLED REJECTION:");
    console.error(err);
});

console.log("index.js starting");
const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const axios = require("axios");

const { startMonitoring } = require(process.cwd() + "/src/services/monitor");

const {
  setupTerminalUI,
  rawLogToVirtualWindow,
  logToVirtualWindow,
  updateTerminalLine,
  getTimestamp,
} = require(process.cwd() + "/src/utils/logger"
);

const {
  cleanForOBS,
  cleanTitle,
  centre,
  makeBar,
  fmt,
} = require(process.cwd() + "/src/utils/formatters");

const { seekMediaInput } = require(process.cwd() + "/src/services/media");
const logger = require(process.cwd() + "/src/utils/logger"
);

const { obs, updateOBSText, stopOBSService, bufferOBSRequest } = require(process.cwd() + "/src/services/obs");
const { updateQR, extractYT } = require(process.cwd() + "/src/services/qr");
const { getObsPid, getMediaFiles } = require(process.cwd() + "/src/utils/procfs");

const {
  clearOBSStreamWindows,
  refreshBATCStreams,
  handleStreamPlaybackEnded,
  resetGroupPositions,
  stopRotationService,
  startRotationService,
} = require(process.cwd() + "/src/core/rotation");

const {
  initialiseChatClient,
  cleanupText,
  disconnectChatClient,
  stopChatClient,
} = require(process.cwd() + "/src/services/chat");

const { ensureOnlyModelRunning } = require(process.cwd() + "/src/services/ai");

const { startJukeboxServer, stopJukeboxServer } = require(process.cwd() + "/src/web/server");

const state = require(process.cwd() + "/src/core/state");

const {
  TICK_MS,
  REFRESH_INTERVAL_TICKS,
  TEXT_WIDTH,
  OBS_URL,
  MAX_STREAMS,
  PRIMARY_MODEL,
  FAILOVER_MODEL,
  AI_IDLE,
  AI_BUSY,
  OLLAMA_FAILOVER_URL,
  FATAL_ERROR_TEXT,
  ERROR_TEXT,
  DEBUG_TEXT,
  INFO_TEXT,
  WARN_TEXT,
  SYSTEM_TEXT,
  MEDIA_TEXT,
  ROTATION_TEXT,
  AI_TEXT,
  OBS_TEXT,
  CHAT_TEXT,
  YOUTUBE_TEXT,
  JUKEBOX_TEXT,

  ESCAPE_TEXT,
  NEWLINE_TEXT,

  OBS_SOURCE_NICKS,
  OBS_SOURCE_NOW_PLAYING_TEXT,
  OBS_SOURCE_AI_OUTPUT,
  OBS_SOURCE_BATC_STATS_1,
  OBS_SOURCE_BATC_STREAMS,
  OBS_SOURCE_QR,
  OBS_SOURCE_VIEWERS_NUMBER,
  OBS_SOURCE_VIDEO_DESCRIPTION_TEXT,
  OBS_SOURCE_YT_CHANNEL_NAME,
  OBS_SOURCE_YT_UPLOAD_DATE,
  OBS_SOURCE_MAIN_STREAM_VIDEO,
  OBS_SOURCE_LIVE_VIDEO,
  OBS_SOURCE_LIVE_PLAYLIST,
  OBS_SCENE_NAME,
} = require(process.cwd() + "/src/config");

const {
  startExposureService,
  stopExposureService,
} = require(process.cwd() + "/src/services/exposure");

const timers = {
  engine: null,
  streamMonitor: null,
  ollamaKeepAlive: null,
};

const app = express();

let server = http.createServer(app);

// initialise scroll offset in global state if not already defined
if (state.scrollOffset === undefined) {
  state.scrollOffset = 0;
}

// prevents duplicate restarts
let restarting = false;

logger.setLogFilter(async (logType) => {
  return await require(process.cwd() + "/src/services/obs").isLogButtonEnabled(logType);
});


setupTerminalUI();

// ==========================================================
// Application restart handler
// ==========================================================

async function restartApplication(reason) {
  if (restarting) {
    return;
  }

  restarting = true;
  state.isJukeboxOverrideActive = false;
  state.restartInProgress = false;
  state.rotationPtr = 0;
  state.otherRotationPtr = 0;
  state.windowRotationPtr = 0;

  logToVirtualWindow(SYSTEM_TEXT,INFO_TEXT,`Restarting application: ${reason}`);

  try {
    clearApplicationTimers();

    // Disconnect OBS cleanly
    try {
      try {
        stopChatClient();
      } catch {}
      try {
        stopOBSService();
      } catch {}
      await obs.disconnect();
    } catch (err) {
      // ignore disconnect failures
    }
    try {
      await disconnectChatClient();
    } catch {}

    try {
      await stopExposureService();
    } catch {}

    try {
      await stopRotationService();
    } catch {}

    if (server) {
      try {
        stopJukeboxServer(server);
      } catch {}

      server = null;
    }

    // Reset runtime state
    state.currentFile = "";
    state.mediaCursor = 0;
    state.mediaDuration = 0;
    state.scrollOffset = 0;
    state.tickCounter = 0;

    logToVirtualWindow(SYSTEM_TEXT,INFO_TEXT,`Runtime state cleared.`);

    // Give OBS time to restart
    await new Promise((resolve) => setTimeout(resolve, 5000));

    server = http.createServer(app);

    restarting = false;

    await main();
  } catch (err) {
    logToVirtualWindow(
      FATAL_ERROR_TEXT,INFO_TEXT,`Restart failed: ${err.message}`,
    );

    process.exit(1);
  }
}

// ==========================================================
// Playlist recovery
// ==========================================================

async function reorderPlaylistToCurrent(inputName, currentFilename) {
  try {
    const settings = await obs.call("GetInputSettings", { inputName });

    const playlist = settings.inputSettings.playlist || [];

    logToVirtualWindow(
      SYSTEM_TEXT, MEDIA_TEXT, `Checking ${inputName}. Playlist length: ${playlist.length}.`,
    );

    if (playlist.length <= 1) {
      logToVirtualWindow(SYSTEM_TEXT, MEDIA_TEXT, "Playlist length is 0");
      return;
    }

    const targetName = path.basename(currentFilename);
    const targetYT = extractYT(targetName);

    if (!targetYT) {
      logToVirtualWindow(
        SYSTEM_TEXT, MEDIA_TEXT, `No YouTube ID found in "${targetName}". Aborting reorder.`,
      );

      return;
    }

    let index = -1;

    for (let i = 0; i < playlist.length; i++) {
      const itemPath = playlist[i].value;
      const itemName = path.basename(itemPath);

      const itemYT = extractYT(itemName);

      if (itemYT && itemYT === targetYT) {
        index = i;

        logToVirtualWindow(
          SYSTEM_TEXT, MEDIA_TEXT, `YT match found: "${itemYT}" at index ${index}.`,
        );

        break;
      }
    }

    if (index === -1) {
      logToVirtualWindow(
        SYSTEM_TEXT, MEDIA_TEXT, `No match found for YouTube ID "${targetYT}".`,
      );

      return;
    }

    if (index > 0) {
      logToVirtualWindow(
        SYSTEM_TEXT, MEDIA_TEXT, `Reordering ${inputName}: moving ${index} items to end.`,
      );

      const rotatedPlaylist = [
        ...playlist.slice(index),
        ...playlist.slice(0, index),
      ];

      bufferOBSRequest("SetInputSettings", {
        inputName,
        inputSettings: {
          playlist: rotatedPlaylist,
        },
      });

      logToVirtualWindow(
        SYSTEM_TEXT, MEDIA_TEXT, `Reorder successful.`,
      );
    }
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT, MEDIA_TEXT, `reorder playlist failed: ${err.stack || err.message}`
    );
  }
}

async function pollMediaStatus() {

  try {

    let inputName = OBS_SOURCE_MAIN_STREAM_VIDEO;

    let res;


    // Check live source first
    const liveStatus = await obs.call(
      "GetMediaInputStatus",
      {
        inputName: OBS_SOURCE_LIVE_VIDEO,
      }
    );


    if (
      liveStatus.mediaState === "OBS_MEDIA_STATE_PLAYING" ||
      liveStatus.mediaState === "OBS_MEDIA_STATE_PAUSED"
    ) {

      inputName = OBS_SOURCE_LIVE_VIDEO;

      res = liveStatus;

    } else {

      res = await obs.call(
        "GetMediaInputStatus",
        {
          inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,
        }
      );
    }


    state.mediaCursor = res.mediaCursor || 0;

    state.mediaDuration = res.mediaDuration || 0;


    updateTerminalLine(
      "media",
      INFO_TEXT,
      MEDIA_TEXT,
      `Media Status: ${JSON.stringify({
        cursor: fmt(state.mediaCursor),
        duration: fmt(state.mediaDuration),
        state: res.mediaState,
      })}`,
    );


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `pollMediaStatus failed: ${err.message}`
    );

  }
}

function updateTitle(text) {
  try {
    if (!text) {
      state.frame.title = "";

      return;
    }

    const cleanedTitleText = cleanTitle(text);

    const totalWidth = TEXT_WIDTH || 40;

    const progressDurationStr = `${fmt(state.mediaCursor)}/${fmt(state.mediaDuration)}`;

    const suffix = `[${progressDurationStr}]`;

    const filenameWidth = Math.max(0, totalWidth - suffix.length);

    let filenamePart = "";

    if (cleanedTitleText.length > filenameWidth) {
      const padding = "   -   ";

      const extendedString = cleanedTitleText + padding;

      const index = Math.floor(state.scrollOffset) % extendedString.length;

      filenamePart =
        extendedString.substring(index) + extendedString.substring(0, index);

      filenamePart = filenamePart.substring(0, filenameWidth);

      state.scrollOffset += 1;
    } else {
      filenamePart = cleanedTitleText.padEnd(filenameWidth, " ");
    }

    const finalLayoutText = filenamePart + suffix;

    const cleaned = cleanForOBS(finalLayoutText);

    state.frame.title = cleaned;

    updateTerminalLine(
      "title",
      INFO_TEXT,MEDIA_TEXT,`Title: ${cleaned}`,
    );
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, MEDIA_TEXT,`updateTitle failed: ${err.message}`);
  }
}

function updateProgress() {
  try {
    state.frame.progress = `<span background="#550055" foreground="#005500">${makeBar(
      state.mediaCursor,
      state.mediaDuration,
    )}</span>`;
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, MEDIA_TEXT, `updateProgress failed: ${err.message}`);
  }
}

async function render() {
  try {
    updateTitle(state.currentFile);

    const output =
      state.frame.progress +
      NEWLINE_TEXT +
      '<span foreground="#ffffff">' +
      state.frame.title +
      "</span>";

    await updateOBSText(OBS_SOURCE_NOW_PLAYING_TEXT, output);
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, MEDIA_TEXT, `render failed: ${err.message}`);
  }
}

function initialiseStreamManager() {
  obs.on("StreamStateChanged", (data) => {
    if (data.outputActive) {
      logToVirtualWindow(INFO_TEXT, OBS_TEXT, "Stream started.");

      return;
    }

    logToVirtualWindow(
      INFO_TEXT,
      OBS_TEXT,
      state.isIntentionallyStopped
        ? "Stream stopped manually."
        : "Stream stopped unexpectedly.",
    );
  });

  timers.streamMonitor = setInterval(async () => {
    if (state.isIntentionallyStopped || state.restartInProgress) {
      return;
    }

    try {
      const status = await obs.call("GetStreamStatus");

      if (!status.outputActive) {
        state.restartInProgress = true;

        logToVirtualWindow(
          WARN_TEXT,
          OBS_TEXT,
          "Unexpected drop detected. Restarting stream...",
        );

        obs.call("StartStream");

        logToVirtualWindow(
          INFO_TEXT,
          OBS_TEXT,
          "Stream restart command sent.",
        );
      }
    } catch (err) {
      logToVirtualWindow(ERROR_TEXT, OBS_TEXT, err.message || String(err));
    } finally {
      state.restartInProgress = false;
    }
  }, 30000);
}

async function dumpSceneItemsToFile() {
  try {
    let fullReport = "--- FULL OBS SCENE AND GROUP HIERARCHY DUMP ---\n\n";

    // Get all groups in OBS
    const groupResponse = await obs.call("GetGroupList");
    const groups = new Set(groupResponse.groups || []);

    fullReport += "Groups found:\n";
    if (groups.size === 0) {
      fullReport += "  (none)\n";
    } else {
      for (const g of groups) {
        fullReport += `  - ${g}\n`;
      }
    }
    fullReport += "\n";

    // Get all scenes
    const sceneList = await obs.call("GetSceneList");

    for (const scene of sceneList.scenes) {
      fullReport += `Scene: ${scene.sceneName}\n`;

      const items = await obs.call("GetSceneItemList", {
        sceneName: scene.sceneName,
      });

      for (const item of items.sceneItems) {
        fullReport += `  - Item: ${item.sourceName}`;

        if (item.inputKind) fullReport += ` (Input: ${item.inputKind})`;

        if (item.sourceType) fullReport += ` (SourceType: ${item.sourceType})`;

        fullReport += `\n`;

        // Expand groups
        if (groups.has(item.sourceName)) {
          try {
            const members = await obs.call("GetGroupSceneItemList", {
              sceneName: item.sourceName,
            });

            for (const member of members.sceneItems) {
              fullReport += `      * ${member.sourceName}`;
              if (member.inputKind)
                fullReport += ` (Input: ${member.inputKind})`;
              if (member.sourceType)
                fullReport += ` (SourceType: ${member.sourceType})`;
              fullReport += `\n`;
            }
          } catch (e) {
            fullReport += `      * ERROR expanding group: ${e.message}\n`;
          }
        }
      }

      fullReport += "\n";
    }

    fs.writeFileSync("sceneItems.txt", fullReport, "utf8");
    logToVirtualWindow(
      SYSTEM_TEXT,OBS_TEXT,`Scene hierarchy written to sceneItems.txt`
    );
  } catch (err) {
    fs.writeFileSync(
      "sceneItems.txt",
      `Error:\n${err.stack || err.message}`,
      "utf8",
    );
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      `obs buffer failed: ${err.message}`
    );
  }
}

async function connectOBS() {
  try {
    logToVirtualWindow(
      SYSTEM_TEXT,
      OBS_TEXT,
      `Connecting to WebSocket link: ${OBS_URL}`,
    );

    // --- DIAGNOSTIC: FIND THE SCENE AND ITEMS ---
    await obs.connect(OBS_URL);
    await dumpSceneItemsToFile();

    logToVirtualWindow(
      SYSTEM_TEXT,
      OBS_TEXT,
      "OBS connection established successfully.",
    );

    obs.removeAllListeners("MediaInputPlaybackEnded");

    obs.on("MediaInputPlaybackEnded", async (data) => {
      if (data && data.inputName) {
        await handleStreamPlaybackEnded(data.inputName);
      }
    });
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      err.message || "Connection error",
    );

    throw err;
  }
}

let livePlaylistChannels = new Map();

async function updateLivePlaylist() {

  try {

    const result = await obs.call(
      "GetInputSettings",
      {
        inputName: OBS_SOURCE_LIVE_PLAYLIST
      }
    );


    const text =
      result.inputSettings.text || "";


    const channels = new Map();


    text
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean)
      .forEach(line => {

        const parts = line.split(",");

        const priority =
          Number(parts[0]) || 0;

        const url =
          parts.slice(1).join(",").trim();


        if (url) {

          channels.set(
            url,
            priority
          );

        }

      });


    // Removed channels
    for (const url of livePlaylistChannels.keys()) {

      if (!channels.has(url)) {

        stopMonitoring(url);

      }

    }


    // New / changed channels
    for (const [url, priority] of channels) {

      const oldPriority =
        livePlaylistChannels.get(url);


      if (
        oldPriority === undefined ||
        oldPriority !== priority
      ) {

        startMonitoring(
          url,
          priority
        );

      }

    }


    livePlaylistChannels = channels;


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `Live playlist update failed: ${err.message}`
    );

  }
}

async function clearLiveVideoPlaylist() {

  try {

    await obs.call(
      "SetInputSettings",
      {
        inputName: OBS_SOURCE_LIVE_VIDEO,

        inputSettings: {
          playlist: []
        }
      }
    );


    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      "Live Video playlist cleared at startup."
    );


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `Failed to clear Live Video playlist: ${err.message}`
    );

  }
}

async function warmupOllama() {
  try {
    logToVirtualWindow(
      SYSTEM_TEXT,AI_TEXT,`initialising and pinning model [${FAILOVER_MODEL}]...`,
    );

    await ensureOnlyModelRunning(FAILOVER_MODEL);

    await axios.post(
      OLLAMA_FAILOVER_URL,
      {
        model: FAILOVER_MODEL,
        prompt: " ",
        stream: false,
      },
      {
        timeout: 120000,
      },
    );

    logToVirtualWindow(SYSTEM_TEXT,AI_TEXT,`Model pinned in VRAM.`);

    await updateOBSText(`AI_OUTPUT`, AI_IDLE);

    timers.ollamaKeepAlive = setInterval(async () => {
      try {
        await axios.post(OLLAMA_FAILOVER_URL, {
          model: FAILOVER_MODEL,
          prompt: ".",
          stream: false,
        });
      } catch (e) {
        logToVirtualWindow(
          WARN_TEXT,AI_TEXT,`Ping failed, model may have unloaded: ${e.message}`,
        );
      }
    }, 300000);
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,AI_TEXT,`Warmup failed: ${err.message}`,
    );
  }
}

async function shutdownCleanup() {
  try {
    logToVirtualWindow(
      SYSTEM_TEXT,INFO_TEXT,`Shutdown signal received. Cleaning up screen...`,
    );

    cleanupText();

    if (server) {
      try {
        stopJukeboxServer(server);
      } catch {}

      server = null;
    }

    try {
      try {
        stopChatClient();
      } catch {}
      try {
        stopOBSService();
      } catch {}
      await obs.disconnect();
    } catch {}

    logToVirtualWindow(SYSTEM_TEXT,INFO_TEXT,`Cleanup complete. Exiting.`);
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT,SYSTEM_TEXT,`Cleanup failed: ${err.message}`);
  } finally {
    process.exit(0);
  }
}

function clearApplicationTimers() {
  if (timers.engine) {
    clearTimeout(timers.engine);
    timers.engine = null;
  }

  if (timers.streamMonitor) {
    clearInterval(timers.streamMonitor);
    timers.streamMonitor = null;
  }

  if (timers.ollamaKeepAlive) {
    clearInterval(timers.ollamaKeepAlive);
    timers.ollamaKeepAlive = null;
  }

  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
}

process.on("SIGINT", shutdownCleanup);

process.on("SIGTERM", shutdownCleanup);

async function main() {
  try {
    initialiseChatClient();

    try {
      await connectOBS();
      await clearLiveVideoPlaylist();
    } catch (err) {
      logToVirtualWindow(
        ERROR_TEXT,
        OBS_TEXT,
        "OBS not available. Waiting for reconnect...",
      );
    }

    initialiseStreamManager();

    obs.removeAllListeners("ConnectionClosed");

    obs.on("ConnectionClosed", () => {
      if (restarting) return;

      logToVirtualWindow(
        ERROR_TEXT,
        OBS_TEXT,
        "OBS connection lost. Restarting application...",
      );

      restartApplication("OBS connection lost");
    });

    startExposureService();

    let startupCursor = 0;

    try {
      const res = await obs.call("GetMediaInputStatus", {
        inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,
      });

      startupCursor = res.mediaCursor || 0;
    } catch (e) {}

    await clearOBSStreamWindows();

    await resetGroupPositions();

    await refreshBATCStreams();

    startJukeboxServer(app, server);

    const pid = getObsPid();

    if (pid) {
      const files = getMediaFiles(pid);

      if (files.length > 0) {
        const f = path.basename(files[0]);

        state.currentFile = f;

        state.scrollOffset = 0;

        updateTitle(f);

        await updateQR(f);

        await reorderPlaylistToCurrent(
          OBS_SOURCE_MAIN_STREAM_VIDEO,
          state.currentFile,
        );

        if (startupCursor > 0) {
          try {
            seekMediaInput(OBS_SOURCE_MAIN_STREAM_VIDEO, startupCursor);
          } catch (e) {
            logToVirtualWindow(
              ERROR_TEXT,MEDIA_TEXT,`: ${e.message}`);
          }
        }
      }
    }

    async function startEngineLoop() {
      try {
        const pid = getObsPid();

        if (pid) {
          await pollMediaStatus();

          const files = getMediaFiles(pid);

          if (files.length > 0) {
            const f = path.basename(files[0]);

            if (f !== state.currentFile && !state.isJukeboxOverrideActive) {
              state.currentFile = f;

              state.scrollOffset = 0;

              updateTitle(f);

              await updateQR(f);

              await reorderPlaylistToCurrent(
                OBS_SOURCE_MAIN_STREAM_VIDEO,
                state.currentFile,
              );
            }
          }
        }

        updateProgress();

        await render();

        state.tickCounter++;

        if (state.tickCounter >= REFRESH_INTERVAL_TICKS) {
          state.tickCounter = 0;

          refreshBATCStreams().catch((err) =>
            logToVirtualWindow(ERROR_TEXT, CHAT_TEXT, `async refresh failed: ${err.message}`),
          );
        }
      } catch (loopErr) {
        logToVirtualWindow(
          ERROR_TEXT,
          SYSTEM_TEXT,
          loopErr.message || String(loopErr),
        );
      } finally {
        timers.engine = setTimeout(startEngineLoop, TICK_MS);
      }
    }

    startRotationService();

    await updateLivePlaylist();

    setInterval(
      updateLivePlaylist,
      10000
    );

    await warmupOllama();

    startEngineLoop();

  } catch (err) {
    logToVirtualWindow(
      FATAL_ERROR_TEXT,SYSTEM_TEXT,`Main engine loop termination triggered: ${err.message}`,
    );
  }
}

main().catch((err) =>
  logToVirtualWindow(FATAL_ERROR_TEXT,SYSTEM_TEXT,`${err.message}`),
);
