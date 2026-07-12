const fs = require("fs");
const path = require("path");
const axios = require("axios");

const {
  MEDIA_DIRECTORY,
  ERROR_TEXT,
  YOUTUBE_TEXT,
  MEDIA_TEXT
} = require(process.cwd() + "/src/config");

const {
  logToVirtualWindow
} = require(process.cwd() + "/src/utils/logger"
);


function extractYT(file) {
  try {
    const m = file.match(/.*\[([a-zA-Z0-9_-]+)\]/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}


function formatUploadDate(date) {
  if (!date || date.length !== 8) return date || "";

  return `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}`;
}


async function getYouTubeMetadata(videoId) {
  try {
    if (!videoId) return null;

    const jsonPath = path.join(
      MEDIA_DIRECTORY,
      "yt_sorted/cache",
      `${videoId}.json`
    );

    if (fs.existsSync(jsonPath)) {
      const metadata = JSON.parse(
        fs.readFileSync(jsonPath, "utf8")
      );

      return {
        channelName:
          metadata.ownerChannelName ||
          metadata.channel ||
          metadata.uploader ||
          "",

        description:
          metadata.description || "",

        uploadDate:
          formatUploadDate(
            metadata.upload_date ||
            metadata.uploadDate
          ),

        source: "cache"
      };
    }


    const url =
      `https://www.youtube.com/watch?v=${videoId}`;

    const { data } =
      await axios.get(url, { timeout: 5000 });


    const match =
      data.match(
        /var ytInitialPlayerResponse = ({.*?});/
      );


    if (!match) return null;


    const playerResponse =
      JSON.parse(match[1]);


    const mfr =
      playerResponse.microformat
      ?.playerMicroformatRenderer;


    return {
      channelName:
        mfr?.ownerChannelName || "",

      description:
        mfr?.description?.simpleText || "",

      uploadDate:
        mfr?.uploadDate || "",

      source: "live"
    };

  } catch(err) {

    logToVirtualWindow(
      ERROR_TEXT,
      YOUTUBE_TEXT,
      `Metadata error ${videoId}: ${err.message}`
    );

    return null;
  }
}


module.exports = {
  extractYT,
  getYouTubeMetadata
};
