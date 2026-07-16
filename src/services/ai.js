/**
 * ai.js
 * Version: 2.2.0
 *
 * Purpose:
 *   AI chatbot interface for BATC OBS stream.
 *
 * Features:
 *   - Primary Ollama server with failover support
 *   - Ollama service health checking
 *   - Configurable context sizes
 *   - GPU-friendly response limits
 *   - OBS output integration
 */

const axios = require("axios");
const { exec } = require("child_process");
const {
  OLLAMA_PRIMARY_URL,
  OLLAMA_FAILOVER_URL,
  MAX_HISTORY,
  AI_IDLE,
  AI_BUSY,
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
} = require(process.cwd() + "/src/config");

const { logToVirtualWindow } = require(process.cwd() + "/src/utils/logger"
);

const state = require(process.cwd() + "/src/core/state");
const { updateOBSText } = require(process.cwd() + "/src/services/obs");
const { cleanForOBS } = require(process.cwd() + "/src/utils/formatters");

const REMOTE_IP = "192.168.1.169";

let lastMessageToBot = null;

/*
 * Models
 *
 * Primary:
 *   RTX 3060 12GB machine
 *
 * Failover:
 *   RTX 2080 8GB always-on machine
 */
let keepAliveTimer = null;
const PRIMARY_MODEL = "daredevil:latest";
const FAILOVER_MODEL = "qwen2.5:3b";

/*
 * Generation tuning
 *
 * Short answers are preferred for live streaming.
 */
const PRIMARY_OPTIONS = {
  num_predict: 200,
  num_ctx: 4096,
  temperature: 0.7,
};

const FAILOVER_OPTIONS = {
  num_predict: 150,
  num_ctx: 2048,
  temperature: 0.7,
};

function execAsync(command) {
  return new Promise((resolve, reject) => {
    exec(command, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(stdout.trim());
    });
  });
}
function startAIKeepAlive() {
  if (keepAliveTimer) return;

  keepAliveTimer = setInterval(async () => {
    try {
      await axios.post(
        OLLAMA_FAILOVER_URL,
        {
          model: FAILOVER_MODEL,
          prompt: ".",
          stream: false,
        },
        {
          timeout: 10000,
        },
      );
    } catch (err) {
      logToVirtualWindow(
        WARN_TEXT,AI_TEXT,`Keep alive failed: ${err.message}`,
      );
    }
  }, 300000);
}

function stopAIService() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }

  state.conversationHistory = [];
  lastMessageToBot = null;
}

async function ensureOnlyModelRunning(modelName) {
  try {
    const ps = await execAsync("ollama ps");

    const lines = ps
      .split(NEWLINE_TEXT)
      .slice(1)
      .filter((line) => line.trim());

    for (const line of lines) {
      const runningModel = line.trim().split(/\s+/)[0];

      if (runningModel && runningModel !== modelName) {
        logToVirtualWindow(
          INFO_TEXT,AI_TEXT,`Stopping unused AI model: ${runningModel}`,
        );

        await execAsync(`ollama stop ${runningModel}`);
      } else {
        logToVirtualWindow(
          INFO_TEXT,AI_TEXT,`Found valid AI model: ${runningModel}`,
        );
      }
    }
  } catch (err) {
    logToVirtualWindow(
      WARN_TEXT,AI_TEXT,`Ollama model cleanup failed: ${err.message}`,
    );
  }
}

/**
 * Check whether Ollama is actually running on the primary machine.
 *
 * This is better than ping alone because the machine may be alive
 * but Ollama may not be running.
 */
async function primaryAvailable() {
  try {
    const url = OLLAMA_PRIMARY_URL.replace("/api/chat", "/api/tags");

    await axios.get(url, {
      timeout: 1000,
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Generate AI response.
 */
async function generateAIResponse(prompt, senderName, senderMessage = null) {
  try {
    // Get current time in a clean format
    const now = new Date();
    const timestamp = now.toLocaleString("en-GB", {
      dateStyle: "full",
      timeStyle: "long",
      timeZone: "Europe/London", // Or use 'UTC' if preferred
    });

    const messages = [
      ...state.conversationHistory,
      // Inject the current time as a system-level context
      {
        role: "system",
        content: `The current date and time is ${timestamp}. Use this to answer temporal queries.`,
      },
      {
        role: "user",
        content: `${senderName}: ${prompt}`,
      },
    ];
    lastMessageToBot = `${senderName}: ${prompt}`;

    let t = `AI request started: "name: ${senderName}, prompt: ${prompt}`;
    if (senderMessage)
      t += ` message: ${senderMessage}`;
    t += '"';
    logToVirtualWindow(
      DEBUG_TEXT, AI_TEXT,
      t,
    );

    await updateOBSText(
      OBS_SOURCE_AI_OUTPUT,
      `${lastMessageToBot}${NEWLINE_TEXT}${AI_BUSY}`,
    );

    const callPrimary = async () => {
      const payload = {
        model: PRIMARY_MODEL,
        messages,
        stream: false,
        keep_alive: "1h",
        options: PRIMARY_OPTIONS,
      };

      logToVirtualWindow(
        DEBUG_TEXT,AI_TEXT,`Connecting to PRIMARY: ${OLLAMA_PRIMARY_URL}`,
      );

      //await ensureOnlyModelRunning(PRIMARY_MODEL);
      // We are not on the primary system, so we cannot check if it is
      // the only AI model running.

      const res = await axios.post(OLLAMA_PRIMARY_URL, payload, {
        timeout: 15000,
      });

      return {
        source: "primary",
        data: res.data,
      };
    };

    const callFailover = async () => {
      const payload = {
        model: FAILOVER_MODEL,
        messages,
        stream: false,
        keep_alive: "10m",
        options: FAILOVER_OPTIONS,
      };

      logToVirtualWindow(
        INFO_TEXT,AI_TEXT,`Connecting to FAILOVER: ${OLLAMA_FAILOVER_URL}`,
      );

      await ensureOnlyModelRunning(FAILOVER_MODEL);

      const res = await axios.post(OLLAMA_FAILOVER_URL, payload, {
        timeout: 30000,
      });

      return {
        source: "failover",
        data: res.data,
      };
    };

    let result = null;

    const isPrimaryUp = await primaryAvailable();

    /*
     * PRIMARY CURRENTLY DISABLED FOR TESTING.
     *
     * Remove the leading "0 &&" to enable.
     */
    if (0 && isPrimaryUp) {
      try {
        result = await callPrimary();
      } catch (primaryErr) {
        logToVirtualWindow(
          WARN_TEXT,AI_TEXT,`Primary failed, switching to failover: ${
            primaryErr?.message || primaryErr
          }`,
        );

        result = await callFailover();
      }
    } else {
      logToVirtualWindow(
        WARN_TEXT,AI_TEXT,`Primary disabled or unavailable, using failover.`,
      );

      result = await callFailover();
    }

    let responseText =
      result?.data?.message?.content ?? result?.data?.response ?? null;

    if (!responseText) {
      logToVirtualWindow(
        WARN_TEXT,AI_TEXT,`Unknown response format from ${result.source}: ${JSON.stringify(result.data)}`,
      );

      return null;
    }

    const cleanedResponse = responseText
      .replace(/`${NEWLINE_TEXT}`\s*`${NEWLINE_TEXT}`/g, NEWLINE_TEXT)
      .trim();

    if (!cleanedResponse.length) {
      logToVirtualWindow(
        ERROR_TEXT,AI_TEXT,`Empty response from ${result.source}`,
      );

      return null;
    }

    let finalText =
      result.source === "failover"
        ? `[${result.source}] ${cleanedResponse}`
        : cleanedResponse;

    state.conversationHistory.push(
      {
        role: "user",
        content: `${senderName}: ${prompt}`,
      },
      {
        role: "assistant",
        content: cleanedResponse,
      },
    );

    if (state.conversationHistory.length > MAX_HISTORY + 1) {
      state.conversationHistory = [
        state.conversationHistory[0],
        ...state.conversationHistory.slice(-MAX_HISTORY),
      ];
    }

    try {
      logToVirtualWindow(
        INFO_TEXT,AI_TEXT,`AI response processed: "${finalText}"`,
      );
    } catch (error) {
      logToVirtualWindow(
        ERROR_TEXT,AI_TEXT,`AI logging failed: ${error.message}`,
      );
    }

    try {
      await updateOBSText(
        OBS_SOURCE_AI_OUTPUT,
        //`:: ${lastMessageToBot}${NEWLINE_TEXT}:: ${finalText}${NEWLINE_TEXT}${AI_IDLE}`,
        `🟣 ${finalText}${NEWLINE_TEXT}${AI_IDLE}`,
      );
    } catch (err) {
      logToVirtualWindow(
        ERROR_TEXT,AI_TEXT,`AI_OUTPUT update failed: ${err?.message || err}`,
      );
    }

    return {
      text: finalText,
      source: result.source,
    };
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,AI_TEXT,`AI subsystem failure: ${err?.error?.message || err?.message || JSON.stringify(err)}`,
    );

    return null;
  }
}

module.exports = {
  generateAIResponse,
  ensureOnlyModelRunning,
  startAIKeepAlive,
  stopAIService,
};
