/**
 * exposure.js
 * Version: 1.1.0
 * Purpose: Use V4L2 controls to retrain webcam exposure and apply
 *          brightness-appropriate settings.
 */

const SunCalc = require("suncalc");
const { exec } = require("child_process");
const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);
const { obs, updateOBSText, stopOBSService, bufferOBSRequest } = require(process.cwd() + "/src/services/obs");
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
  STDERR_TEXT,
  SYSTEM_TEXT,
  MEDIA_TEXT,
  ROTATION_TEXT,
  AI_TEXT,
  OBS_TEXT,
  CHAT_TEXT,
  YOUTUBE_TEXT,
  JUKEBOX_TEXT,
  CAMERA_TEXT,

  ESCAPE_TEXT,
  NEWLINE_TEXT,

  //OBS source names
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

  LATITUDE,
  LONGITUDE,
} = require(process.cwd() + "/src/config");

const CAMERA_DEVICE = "/dev/video0";

const MAX_EXPOSURE = 5000;
const EXPOSURE_INTERVAL_MS = 300000;

function runCommand(command) {
  return new Promise((resolve, reject) => {
    exec(command, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }

      if (stderr && stderr.trim()) {
        logToVirtualWindow(
          ERROR_TEXT,
          STDERR_TEXT,
          stderr.trim()
        );
      }

      resolve(stdout.trim());
    });
  });
}

async function resetCameraExposure(targetExposure) {
  logToVirtualWindow(
    INFO_TEXT,
    CAMERA_TEXT,
    "Enabling camera recalibration.",
  );

  /*

  // Enable camera auto exposure
  await runCommand(`v4l2-ctl -d ${CAMERA_DEVICE} -c auto_exposure=3`);

  // Allow camera firmware time to adjust
  await new Promise((resolve) => setTimeout(resolve, 3000));

  // Lock exposure
  await runCommand(`v4l2-ctl -d ${CAMERA_DEVICE} -c auto_exposure=1`);

  // Apply calculated exposure
  await runCommand(
    `v4l2-ctl -d ${CAMERA_DEVICE} -c exposure_time_absolute=${targetExposure}`,
  );
   */

  bufferOBSRequest("SetInputSettings", {
    inputName: `Webcam`,
    inputSettings: { device_id: "" }
  });

  await runCommand(`reset-webcam`);
  bufferOBSRequest("SetInputSettings", {
    inputName: `Webcam`,
    inputSettings: { device_id: "/dev/video0" }
  });

}

function sunPosition()
{
  const now = new Date();
  return SunCalc.getPosition(now, LATITUDE, LONGITUDE);
}

async function adjustExposure() {
  try {
    const now = new Date();

    const position = SunCalc.getPosition(now, LATITUDE, LONGITUDE);

    let altitudeDegrees = position.altitude;

    // Clamp altitude
    //altitudeDegrees = Math.max(-90, Math.min(90, altitudeDegrees));

    logToVirtualWindow(INFO_TEXT, CAMERA_TEXT, JSON.stringify(position));

    let targetExposure;

    if (altitudeDegrees > 40) {
      targetExposure = 300;
    } else if (altitudeDegrees > 20) {
      targetExposure = 500;
    } else if (altitudeDegrees > 5) {
      targetExposure = 1000;
    } else if (altitudeDegrees > -6) {
      targetExposure = 2500;
    } else {
      targetExposure = 5000;
    }

    logToVirtualWindow(
      INFO_TEXT,
      CAMERA_TEXT,
      "Retraining webcam exposure via V4L2.",
    );

    await resetCameraExposure(targetExposure);

    logToVirtualWindow(
      INFO_TEXT,
      CAMERA_TEXT,
      `Sun altitude: ${altitudeDegrees.toFixed(2)}. Exposure: ${targetExposure}`,
    );
  } catch (error) {
    logToVirtualWindow(ERROR_TEXT, CAMERA_TEXT, `exposure adjustment failed: ${error.message}`);
  }
}

let exposureTimer = null;

function startExposureService() {
  if (exposureTimer) {
    logToVirtualWindow(
      WARN_TEXT,
      CAMERA_TEXT,
      "Exposure service already running.",
    );
    return;
  }

  logToVirtualWindow(
    SYSTEM_TEXT,
    CAMERA_TEXT,
    "Exposure adjustment service started.",
  );

  exposureTimer = setInterval(adjustExposure, EXPOSURE_INTERVAL_MS);

  adjustExposure().catch((err) => {
    logToVirtualWindow(ERROR_TEXT, CAMERA_TEXT, `exposure service init failed: ${err.message}`);
  });
}

function stopExposureService() {
  if (exposureTimer) {
    clearInterval(exposureTimer);

    exposureTimer = null;

    logToVirtualWindow(
      INFO_TEXT,
      CAMERA_TEXT,
      "Exposure adjustment service stopped.",
    );
  }
}

module.exports = {
  sunPosition,
  startExposureService,
  stopExposureService,
};
