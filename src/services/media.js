const { bufferOBSRequest } = require(process.cwd() + "/src/services/obs");
const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);
const {
  INFO_TEXT,
  MEDIA_TEXT,
  ERROR_TEXT
} = require(process.cwd() + "/src/config");

async function seekMediaInput(inputName, position) {
  try {
    bufferOBSRequest("SetMediaInputCursor", {
      inputName,
      mediaCursor: position
    });

    logToVirtualWindow(
      INFO_TEXT,
      MEDIA_TEXT,
      `Seeked ${inputName} to ${position}ms`
    );

  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `seekMediaInput failed: ${err.message}`
    );

    throw err;
  }
}

module.exports = {
  seekMediaInput,
};
