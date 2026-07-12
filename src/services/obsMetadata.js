const {
  OBS_SOURCE_VIDEO_DESCRIPTION_TEXT,
  OBS_SOURCE_YT_CHANNEL_NAME,
  OBS_SOURCE_YT_UPLOAD_DATE
} = require(process.cwd() + "/src/config");

const {
  bufferOBSRequest
} = require(process.cwd() + "/src/services/obs");

const {
  cleanForOBS
} = require(process.cwd() + "/src/utils/formatters");


function updateVideoDescription(text = "") {
  bufferOBSRequest(
    "SetInputSettings",
    {
      inputName: OBS_SOURCE_VIDEO_DESCRIPTION_TEXT,
      inputSettings: {
        text: cleanForOBS(text)
      }
    }
  );
}


function updateYTChannelName(name = "") {
  bufferOBSRequest(
    "SetInputSettings",
    {
      inputName: OBS_SOURCE_YT_CHANNEL_NAME,
      inputSettings: {
        text: cleanForOBS(name)
      }
    }
  );
}


function updateYTUploadDate(date = "") {
  bufferOBSRequest(
    "SetInputSettings",
    {
      inputName: OBS_SOURCE_YT_UPLOAD_DATE,
      inputSettings: {
        text: cleanForOBS(date)
      }
    }
  );
}


function clearYouTubeMetadata() {
  updateVideoDescription("");
  updateYTChannelName("");
  updateYTUploadDate("");
}


function updateYouTubeMetadata(meta) {
  if (!meta) return;

  updateYTChannelName(meta.channelName);
  updateVideoDescription(meta.description);
  updateYTUploadDate(meta.uploadDate);
}


module.exports = {
  updateVideoDescription,
  updateYTChannelName,
  updateYTUploadDate,
  clearYouTubeMetadata,
  updateYouTubeMetadata
};
