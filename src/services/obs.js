const OBSWebSocket = require("obs-websocket-js").default;
const path = require("path");
const { ERROR_TEXT, OBS_TEXT } = require(process.cwd() + "/src/config");
const logger = require(process.cwd() + "/src/utils/logger");

const obs = new OBSWebSocket();

let lastSentText = new Map();
let pendingUpdates = new Map();
let updateTimer = null;

let pendingRequests = [];
let requestTimer = null;

let logButtonCache = new Map();
let logButtonCacheTime = 0;
const LOG_BUTTON_CACHE_MS = 1000;

async function isOBSConnected() {
  try {
    return !!obs.socket;
  } catch (err) {
    return false;
  }
}

function bufferOBSRequest(requestType, requestData) {

  // Requests that must happen immediately because later operations
  // depend on OBS being in this state.
  const immediateRequests = new Set([
    "SetInputSettings",
    "StartInput",
    "StopInput",
  ]);

  let requests;

  if (Array.isArray(requestType)) {
    requests = requestType;
  } else {
    requests = [
      {
        requestType,
        requestData,
      }
    ];
  }

  for (const request of requests) {

    const isImmediate =
      immediateRequests.has(request.requestType) &&
      (
        request.requestType === "StartInput" ||
        request.requestType === "StopInput" ||
        (
          request.requestType === "SetInputSettings" &&
          request.requestData?.inputSettings?.playlist !== undefined
        )
      );

    if (isImmediate) {

      obs.call(
        request.requestType,
        request.requestData
      ).catch(err => {
        logToVirtualWindow(
          ERROR_TEXT,
          OBS_TEXT,
          `Immediate OBS request failed: ${request.requestType}: ${err.message}`
        );
      });

    } else {

      pendingRequests.push(request);

    }
  }

  if (pendingRequests.length && !requestTimer) {
    requestTimer = setTimeout(async () => {
      await flushRequests();
    }, 100);
  }
}

async function flushRequests() {
  if (pendingRequests.length === 0) {
    requestTimer = null;
    return;
  }

  const batch = [...pendingRequests];
  pendingRequests = [];
  requestTimer = null;

  // DEBUG MODE: We will execute these one by one to find the culprit.
  for (const req of batch) {
    try {
      await obs.call(req.requestType, req.requestData);
    } catch (err) {
      // This will now capture the specific error message from OBS for the specific payload
      const errorMsg = `DEBUG: Request ${req.requestType} failed. Error: ${err.message}. Payload: ${JSON.stringify(req.requestData)}`;
      logger.logToVirtualWindow(ERROR_TEXT, OBS_TEXT, errorMsg);
      console.error(`[${ERROR_TEXT}] ${errorMsg}`);
    }
  }
}

async function isLogButtonEnabled(logType) {
  try {
    if (!(await isOBSConnected())) return true;
    const now = Date.now();

    if (logButtonCache.size === 0 || now - logButtonCacheTime > LOG_BUTTON_CACHE_MS) {
      const sceneItems = await obs.call("GetSceneItemList", { sceneName: "Scene" });
      const group = sceneItems.sceneItems.find((item) => item.sourceName === "logButtons");

      if (!group || !group.sceneItemEnabled) {
        logButtonCache.clear();
        logButtonCache.set("__GROUP_DISABLED__", false);
        logButtonCacheTime = now;
        return false;
      }

      const result = await obs.call("GetGroupSceneItemList", { sceneName: "logButtons" });
      logButtonCache.clear();
      for (const item of result.sceneItems) {
        logButtonCache.set(item.sourceName.toLowerCase(), item.sceneItemEnabled);
      }
      logButtonCacheTime = now;
    }

    if (logButtonCache.has("__GROUP_DISABLED__")) return false;
    const buttonName = `logbutton_${logType.toLowerCase()}`;
    return logButtonCache.has(buttonName) ? logButtonCache.get(buttonName) : true;
  } catch (err) {
    return true;
  }
}

async function updateOBSText(inputName, content) {
  try {
    pendingUpdates.set(inputName, content);
    if (!updateTimer) {
      updateTimer = setTimeout(async () => { await flushUpdates(); }, 100);
    }
  } catch (err) {
    logger.logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `obs-buffer failed: ${err.message}`);
  }
}

async function flushUpdates() {
  try {
    const updatesToProcess = Array.from(pendingUpdates.entries());
    pendingUpdates.clear();
    updateTimer = null;

    for (const [inputName, content] of updatesToProcess) {
      if (lastSentText.get(inputName) === content) continue;
      try {
        bufferOBSRequest("SetInputSettings", { inputName, inputSettings: { text: `${content}` } });
        lastSentText.set(inputName, content);
      } catch (err) {
        logger.logToVirtualWindow(ERROR_TEXT, `obs-update-${inputName}-failed`, err.message);
      }
    }
  } catch (err) {
    logger.logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `obs-flush failed: ${err.message}`);
    updateTimer = null;
  }
}

function stopOBSService() {
  if (updateTimer) clearTimeout(updateTimer);
  if (requestTimer) clearTimeout(requestTimer);
  updateTimer = null;
  requestTimer = null;
  pendingUpdates.clear();
  pendingRequests = [];
  lastSentText.clear();
  logButtonCache.clear();
  logButtonCacheTime = 0;
}

module.exports = {
  obs,
  updateOBSText,
  bufferOBSRequest,
  stopOBSService,
  isLogButtonEnabled,
};
