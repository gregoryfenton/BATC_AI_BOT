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
  INFO_TEXT,
  MEDIA_TEXT,
  ERROR_TEXT,
  OBS_SOURCE_MAIN_STREAM_VIDEO,
} = require(process.cwd() + "/src/config");

const { obs } = require(process.cwd() + "/src/services/obs");

// -----------------------------------------------------------------------------
// Global state
// -----------------------------------------------------------------------------

// URL of the channel currently controlling playback
let activeLiveChannel = null;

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
async function switchToLiveStream(streamUrl) {

  try {

    // Save playlist only once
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
        status.mediaCursor;


      logToVirtualWindow(
        INFO_TEXT,
        MEDIA_TEXT,
        `Saved jukebox position (${savedPosition} ms).`
      );
    }


    await obs.call(
      "SetInputSettings",
      {
        inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,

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


    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      "OBS switched to live stream."
    );


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `Failed to switch to live stream: ${err.message}`
    );

    throw err;
  }
}


/**
 * Restore the original jukebox playlist.
 */
async function restoreJukebox() {

  if (!savedPlaylist) {
    return;
  }


  try {

    await obs.call(
      "SetInputSettings",
      {
        inputName: OBS_SOURCE_MAIN_STREAM_VIDEO,

        inputSettings: {
          playlist: savedPlaylist
        }
      }
    );


    // Allow OBS media source to reload
    await new Promise(
      resolve => setTimeout(resolve, 1000)
    );


    seekMediaInput(
      OBS_SOURCE_MAIN_STREAM_VIDEO,
      savedPosition
    );


    clearYouTubeMetadata();


    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      "Jukebox playlist restored."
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


  // Immediate check
  poll();


  // Continue polling
  setInterval(
    poll,
    intervalMs
  );
}


module.exports = {
  startMonitoring
};
