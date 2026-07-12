const express = require("express");
const path = require("path");
const fs = require("fs");

const {
  JUKEBOX_PORT,
  MEDIA_DIRECTORY,
  SYSTEM_TEXT,
  JUKEBOX_TEXT,
  INFO_TEXT,
  ERROR_TEXT,
  OBS_SOURCE_MAIN_STREAM_VIDEO,
} = require(process.cwd() + "/src/config");

const { obs } = require(process.cwd() + "/src/services/obs");
const state = require(process.cwd() + "/src/core/state");
const { refreshBATCStreams } = require(process.cwd() + "/src/core/rotation");
const {
  logToVirtualWindow,
  rawLogToVirtualWindow,
} = require(process.cwd() + "/src/utils/logger"
);

let ioServer = null;
let overrideTimer = null;
let resumeTimer = null;
let middlewareInstalled = false;

function startJukeboxServer(app, server) {
  if (!middlewareInstalled) {
    app.use(express.static(process.cwd() + "/src/web/public"));
    middlewareInstalled = true;
  }

  if (!ioServer) {
    ioServer = require("socket.io")(server);

    ioServer.on("connection", (socket) => {
      logToVirtualWindow(
        INFO_TEXT,
        JUKEBOX_TEXT,
        "Dashboard client connected.",
      );

      try {
        const tracks = fs
          .readdirSync(MEDIA_DIRECTORY)
          .filter((f) => /\.(mp4|mkv)$/i.test(f))
          .map((f) => ({
            rawName: f,
            cleanTitle: f.replace(/\.[^.]+$/, ""),
            thumbnailUrl: "/thumb.png",
          }));

        socket.emit("library_data", tracks);
      } catch (err) {
        logToVirtualWindow(ERROR_TEXT, JUKEBOX_TEXT, err.message);
      }

      socket.on("trigger_video", async (data) => {
        try {
          logToVirtualWindow(
            INFO_TEXT,JUKEBOX_TEXT,`User ${data.user} requested ${data.file}`,
          );

          state.isJukeboxOverrideActive = true;

          if (overrideTimer) {
            clearTimeout(overrideTimer);
          }

          overrideTimer = setTimeout(() => {
            state.isJukeboxOverrideActive = false;
            overrideTimer = null;

            logToVirtualWindow(
              INFO_TEXT,JUKEBOX_TEXT,`Override expired, resuming rotation.`,
            );
          }, 300000);

          const targetPath = path.join(MEDIA_DIRECTORY, data.file);

          bufferOBSRequest("SetInputSettings", {
            inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,
            inputSettings: {
              playlist: [{ value: targetPath }],
            },
          });

          logToVirtualWindow(
            INFO_TEXT,JUKEBOX_TEXT,`Overriding playlist for: ${data.file}`,
          );

          if (resumeTimer) {
            clearTimeout(resumeTimer);
          }

          resumeTimer = setTimeout(async () => {
            resumeTimer = null;

            logToVirtualWindow(
              INFO_TEXT,JUKEBOX_TEXT,`Resuming standard rotation loop.`,
            );

            try {
              await refreshBATCStreams();
            } catch (err) {
              logToVirtualWindow(
                ERROR_TEXT,
                JUKEBOX_TEXT
                  `jukebox-refresh failed: ${err.message}`
              );
            }
          }, 10000);
        } catch (err) {
          logToVirtualWindow(ERROR_TEXT, JUKEBOX_TEXT, `jukebox-trigger failed: ${err.message}`);
        }
      });
    });
  }

  if (!server.listening) {
    server.listen(JUKEBOX_PORT, () => {
      logToVirtualWindow(
        SYSTEM_TEXT,JUKEBOX_TEXT,`Jukebox Dashboard active on port ${JUKEBOX_PORT}`,
      );
    });
  }
}

function stopJukeboxServer(server) {
  if (overrideTimer) {
    clearTimeout(overrideTimer);
    overrideTimer = null;
  }

  if (resumeTimer) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }

  state.isJukeboxOverrideActive = false;

  if (ioServer) {
    ioServer.close();
    ioServer = null;
  }

  if (server && server.listening) {
    server.close();
  }

  middlewareInstalled = false;
}

module.exports = {
  startJukeboxServer,
  stopJukeboxServer,
};
