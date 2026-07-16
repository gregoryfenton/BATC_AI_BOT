const fs = require("fs");
const path = require("path");
const qrCode = require("qrcode");
const axios = require("axios");
const {
  QR_DIR,
  QR_PATH,
  QR_TEMP_PATH,
  DEFAULT_URL,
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
  QR_TEXT,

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
  MEDIA_DIRECTORY,
} = require(process.cwd() + "/src/config");
const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);
const { cleanForOBS } = require(process.cwd() + "/src/utils/formatters");
const { obs, bufferOBSRequest } = require(process.cwd() + "/src/services/obs");
const state = require(process.cwd() + "/src/core/state");
const {
  extractYT,
  getYouTubeMetadata
} = require(process.cwd() + "/src/services/youtube");

const {
  updateYouTubeMetadata,
  clearYouTubeMetadata
} = require(process.cwd() + "/src/services/obsMetadata");


/**
 * Format upload_date from YYYYMMDD -> YYYY-MM-DD
 */
function formatUploadDate(date) {
  if (!date || date.length !== 8) return date || "";
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
}

/**
 * Main QR update pipeline
 */

async function updateQR(file) {
  try {
    if (!fs.existsSync(QR_DIR)) {
      fs.mkdirSync(QR_DIR, { recursive: true });
    }

    const yt = extractYT(file);
    const url = yt ? `https://youtu.be/${yt}` : DEFAULT_URL;

    if (url === state.lastQR) return;
    state.lastQR = url;

    logToVirtualWindow(MEDIA_TEXT, YOUTUBE_TEXT, `Generating QRCode image for ${url}`);

    await qrCode.toFile(QR_TEMP_PATH, url, { errorCorrectionLevel: "H" });
    await fs.promises.rename(QR_TEMP_PATH, QR_PATH);

    // 1. Prepare batch for resetting OBS fields
    const resetBatch = [
      { requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_YT_CHANNEL_NAME, inputSettings: { text: "" } } },
      { requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_VIDEO_DESCRIPTION_TEXT, inputSettings: { text: "" } } },
      { requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_YT_UPLOAD_DATE, inputSettings: { text: "" } } }
    ];
    bufferOBSRequest(resetBatch);

    if (!yt) return;

    logToVirtualWindow(MEDIA_TEXT, YOUTUBE_TEXT, `Metadata lookup for ${yt}`);
    const meta = await getYouTubeMetadata(yt);
    if (!meta) return;

    // 2. Prepare batch for metadata updates
    const metaBatch = [];
    if (meta.channelName) {
      metaBatch.push({ requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_YT_CHANNEL_NAME, inputSettings: { text: cleanForOBS(meta.channelName) } } });
    }
    if (meta.description) {
      metaBatch.push({ requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_VIDEO_DESCRIPTION_TEXT, inputSettings: { text: cleanForOBS(meta.description) } } });
    }
    if (meta.uploadDate) {
      metaBatch.push({ requestType: "SetInputSettings", requestData: { inputName: OBS_SOURCE_YT_UPLOAD_DATE, inputSettings: { text: cleanForOBS(meta.uploadDate) } } });
    }

    // Send as a single atomic batch
    bufferOBSRequest(metaBatch);

  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, YOUTUBE_TEXT, `update QR failed: ${err.message}`);
    try { if (fs.existsSync(QR_TEMP_PATH)) fs.unlinkSync(QR_TEMP_PATH); } catch {}
  }
}
/**
 * Generate QR code for live channel.
 */
async function updateLiveQR(channelUrl, channelName = "") {

  try {

    if (!fs.existsSync(QR_DIR)) {
      fs.mkdirSync(QR_DIR, { recursive: true });
    }


    const url = `${channelUrl}/live`;


    logToVirtualWindow(
      MEDIA_TEXT,
      QR_TEXT,
      `Generating live QRCode image for ${url}`
    );


    await qrCode.toFile(
      QR_TEMP_PATH,
      url,
      {
        errorCorrectionLevel: "H"
      }
    );


    await fs.promises.rename(
      QR_TEMP_PATH,
      QR_PATH
    );


    const text =
      channelName
        ? `Watching the ${channelName} livestream`
        : "Watching livestream";


    bufferOBSRequest([
      {
        requestType: "SetInputSettings",
        requestData: {
          inputName: OBS_SOURCE_NOW_PLAYING_TEXT,
          inputSettings: {
            text: cleanForOBS(text)
          }
        }
      }
    ]);


    // Force OBS image source reload
    await obs.call(
      "SetInputSettings",
      {
        inputName: OBS_SOURCE_QR,
        inputSettings: {
          file: QR_PATH
        }
      }
    );


    logToVirtualWindow(
      MEDIA_TEXT,
      QR_TEXT,
      `Live QR and text updated.`
    );


  } catch (err) {

    logToVirtualWindow(
      ERROR_TEXT,
      QR_TEXT,
      `updateLiveQR failed: ${err.message}`
    );


    try {

      if (fs.existsSync(QR_TEMP_PATH)) {
        fs.unlinkSync(QR_TEMP_PATH);
      }

    } catch {}
  }
}

module.exports = { updateQR, updateLiveQR, extractYT };
