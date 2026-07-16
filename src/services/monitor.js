/**
 * src/services/monitor.js
 * Multi-channel live stream monitor and controller.
 */

const { exec } = require("child_process");
const util = require("util");
const execPromise = util.promisify(exec);

const {
  logToVirtualWindow,
} = require(process.cwd() + "/src/utils/logger"
);

const { seekMediaInput } = require(process.cwd() + "/src/services/media");

const {
  updateYouTubeMetadata,
  clearYouTubeMetadata
} = require(process.cwd() + "/src/services/obsMetadata");

const {
  updateLiveQR
} = require(process.cwd() + "/src/services/qr");

const {
  INFO_TEXT,
  MEDIA_TEXT,
  ERROR_TEXT,
  OBS_SOURCE_MAIN_STREAM_VIDEO,
  OBS_SOURCE_LIVE_VIDEO,
} = require(process.cwd() + "/src/config");

const { obs } = require(process.cwd() + "/src/services/obs");

// -----------------------------------------------------------------------------
// Global state
// -----------------------------------------------------------------------------

// URL of the channel currently controlling playback
let activeLiveChannel = null;
const monitoredChannels = new Map();

// Saved jukebox state
let savedPlaylist = null;
let savedPosition = 0;

// Prevent shutdown running twice
let shuttingDown = false;


// -----------------------------------------------------------------------------
// Channel monitoring
// -----------------------------------------------------------------------------

/**
 * Checks whether a YouTube channel is currently live.
 *
 * Returns:
 * {
 *   live: Boolean,
 *   streamUrl: String|null,
 *   metadata: Object|null
 * }
 */
async function checkChannelStatus(channelUrl) {
  try {
    const { stdout } = await execPromise(
      `yt-dlp --js-runtime node:/usr/bin/node -J "${channelUrl}/live"`
    );


    const info = JSON.parse(stdout);


    if (info.live_status !== "is_live") {
      return {
        live: false,
        streamUrl: null,
        metadata: null
      };
    }


    const { stdout: streamUrl } = await execPromise(
      `yt-dlp --js-runtime node:/usr/bin/node -g "${channelUrl}/live"`
    );


    return {
      live: true,

      streamUrl: streamUrl.trim(),

      metadata: {
        channelName:
          info.channel ||
          info.uploader ||
          info.uploader_id ||
          "",

        description:
          info.description ||
          info.title ||
          "Live stream",

        uploadDate:
          info.release_date ||
          info.upload_date ||
          info.timestamp
            ? new Date(
                (info.timestamp || Date.now() / 1000) * 1000
              )
              .toISOString()
              .slice(0, 10)
            : ""
      }
    };


  } catch (err) {

    return {
      live: false,
      streamUrl: null,
      metadata: null
    };
  }
}

/**
 * Core controller.
 * Only one channel may take over playback at a time.
 */
async function updateLiveStatus(channelUrl, status, priority = 0) {

  if (status.live && !activeLiveChannel) {

    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      `Channel ${channelUrl} is LIVE (priority ${priority}). Taking control.`
    );


    clearYouTubeMetadata();


    if (status.metadata) {

      updateYouTubeMetadata(status.metadata);


      await updateLiveQR(
        channelUrl,
        status.metadata.channelName
      );
    }

    try {

      await switchToLiveStream(status.streamUrl);

      activeLiveChannel = channelUrl;

    } catch (err) {

      logToVirtualWindow(
        ERROR_TEXT,
        MEDIA_TEXT,
        `Live takeover failed: ${err.message}`
      );
    }

    return;
  }


  if (!status.live && activeLiveChannel === channelUrl) {

    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      `Channel ${channelUrl} has gone offline. Restoring jukebox.`
    );


    activeLiveChannel = null;

    await restoreJukebox();
  }
}


/**
 * Switch OBS to the supplied live stream URL.
 */
 /**
  * Switch OBS to the supplied live stream URL.
  * Uses separate Live Video source so playlist is untouched.
  */
async function switchToLiveStream(streamUrl) {

  try {

    if (!savedPlaylist) {

      const status = await obs.call(
        "GetMediaInputStatus",
        {
          inputName: OBS_SOURCE_MAIN_STREAM_VIDEO
        }
      );


      const settings = await obs.call(
        "GetInputSettings",
        {
          inputName: OBS_SOURCE_MAIN_STREAM_VIDEO
        }
      );


      savedPlaylist =
        settings.inputSettings.playlist;


      savedPosition =
        status.mediaCursor || 0;


      logToVirtualWindow(
        INFO_TEXT,
        MEDIA_TEXT,
        `Saved jukebox position (${savedPosition} ms).`
      );
    }


    // Pause current jukebox
    await obs.call(
      "TriggerMediaInputAction",
      {
        inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,
        mediaAction: "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE"
      }
    );


    // Load live stream into separate VLC source
    await obs.call(
      "SetInputSettings",
      {
        inputName: OBS_SOURCE_LIVE_VIDEO,

        inputSettings: {
          playlist: [
            {
              value: streamUrl,
              selected: true
            }
          ]
        }
      }
    );


    // Start live playback
    await obs.call(
      "TriggerMediaInputAction",
      {
        inputName: OBS_SOURCE_LIVE_VIDEO,
        mediaAction: "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY"
      }
    );


    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      "Live stream started in Live Video source."
    );


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `Failed to start live stream: ${err.message}`
    );

    throw err;
  }
}


/**
 * Restore the original jukebox playlist.
 */
 /**
  * Stop live video and resume jukebox.
  */
 async function restoreJukebox() {

   if (!savedPlaylist) {
     return;
   }


   try {

     // Stop live source
     await obs.call(
       "TriggerMediaInputAction",
       {
         inputName: OBS_SOURCE_LIVE_VIDEO,
         mediaAction: "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP"
       }
     );


     // Clear live playlist
     await obs.call(
       "SetInputSettings",
       {
         inputName: OBS_SOURCE_LIVE_VIDEO,

         inputSettings: {
           playlist: []
         }
       }
     );


     // Resume jukebox
     await obs.call(
       "TriggerMediaInputAction",
       {
         inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,
         mediaAction: "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY"
       }
     );


     // Restore exact position
     await new Promise(
       resolve => setTimeout(resolve, 500)
     );


     await seekMediaInput(
       OBS_SOURCE_MAIN_STREAM_VIDEO,
       savedPosition
     );


     clearYouTubeMetadata();


     logToVirtualWindow(
       INFO_TEXT,
       MEDIA_TEXT,
       "Live ended. Jukebox resumed."
     );


   } catch (err) {

     logToVirtualWindow(
       ERROR_TEXT,
       MEDIA_TEXT,
       `Failed to restore jukebox: ${err.message}`
     );
   }


   savedPlaylist = null;
   savedPosition = 0;
 }

/**
 * Gracefully shut down.
 */
async function shutdown(reason) {

  if (shuttingDown) {
    return;
  }


  shuttingDown = true;


  logToVirtualWindow(
    INFO_TEXT,
    MEDIA_TEXT,
    `Shutdown requested (${reason}).`
  );


  try {

    if (savedPlaylist) {

      logToVirtualWindow(
        INFO_TEXT,
        MEDIA_TEXT,
        "Restoring jukebox before exit..."
      );


      await restoreJukebox();

      activeLiveChannel = null;
    }


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `Shutdown restore failed: ${err.message}`
    );
  }
}


// -----------------------------------------------------------------------------
// Process termination handlers
// -----------------------------------------------------------------------------

process.on("SIGINT", async () => {
  await shutdown("SIGINT");
  process.exit(0);
});


process.on("SIGTERM", async () => {
  await shutdown("SIGTERM");
  process.exit(0);
});


process.on("SIGHUP", async () => {
  await shutdown("SIGHUP");
  process.exit(0);
});


process.on("uncaughtException", async (err) => {

  logToVirtualWindow(
    ERROR_TEXT,
    MEDIA_TEXT,
    `Uncaught exception: ${err.stack || err.message}`
  );


  await shutdown("uncaughtException");

  process.exit(1);
});


process.on("unhandledRejection", async (reason) => {

  logToVirtualWindow(
    ERROR_TEXT,
    MEDIA_TEXT,
    `Unhandled rejection: ${reason}`
  );


  await shutdown("unhandledRejection");

  process.exit(1);
});


// -----------------------------------------------------------------------------
// Start monitoring
// -----------------------------------------------------------------------------

function startMonitoring(
  channelUrl,
  priority = 0,
  intervalMs = 180000
) {

  if (monitoredChannels.has(channelUrl)) {
    return;
  }


  logToVirtualWindow(
    INFO_TEXT,
    MEDIA_TEXT,
    `Monitoring started: ${channelUrl} (priority ${priority}, every ${intervalMs} ms)`
  );


  let running = false;


  const poll = async () => {

    if (running || shuttingDown) {
      return;
    }


    running = true;


    try {

      const status =
        await checkChannelStatus(channelUrl);


      await updateLiveStatus(
        channelUrl,
        status,
        priority
      );


    } catch (err) {

      logToVirtualWindow(
        ERROR_TEXT,
        MEDIA_TEXT,
        `Monitor error for ${channelUrl}: ${err.message}`
      );


    } finally {

      running = false;
    }
  };


  poll();


  const timer = setInterval(
    poll,
    intervalMs
  );


  monitoredChannels.set(
    channelUrl,
    {
      timer,
      priority
    }
  );
}

function stopMonitoring(channelUrl) {

  const monitor =
    monitoredChannels.get(channelUrl);


  if (!monitor) {
    return;
  }


  clearInterval(
    monitor.timer
  );


  monitoredChannels.delete(
    channelUrl
  );


  logToVirtualWindow(
    INFO_TEXT,
    MEDIA_TEXT,
    `Monitoring stopped: ${channelUrl}`
  );


  if (activeLiveChannel === channelUrl) {

    activeLiveChannel = null;

    restoreJukebox();

  }
}

module.exports = {
  startMonitoring,
  stopMonitoring
};
