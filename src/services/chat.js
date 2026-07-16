/**
 * chat.js
 * Version: 1.1.4 (Moderation, philosophical announcements, and chunking implemented)
 */

const io = require("socket.io-client");
const readline = require("readline");
const fs = require("fs");
const path = require("path");
const {
  SOCKET_URL,
  SOCKET_PATH,
  ROOM,
  NICK,
  AI_BUSY,
  AI_IDLE,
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

  LATITUDE,
  LONGITUDE,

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
const {
  logToVirtualWindow,
  rawLogToVirtualWindow,
} = require(process.cwd() + "/src/utils/logger"
);
const { cleanForOBS } = require(process.cwd() + "/src/utils/formatters");
const { updateOBSText } = require(process.cwd() + "/src/services/obs");
const { generateAIResponse } = require(process.cwd() + "/src/services/ai");
const state = require(process.cwd() + "/src/core/state");
const moderation = require(process.cwd() + "/src/services/moderation");

const NICK_FILE = process.cwd() + "/src/config/known_nicks.txt";
const { HIDDEN_TAG } = require(process.cwd() + "/src/config");
const { sunPosition } = require(process.cwd() + "/src/services/exposure");

let currentViewers = null;
let announcementInterval = null;
let chatSocket = null;
let readlineInterface = null;

function splitMessage(message, maxLength = 200) {
  const words = message.split(" ");
  const chunks = [];
  let currentChunk = "";

  for (const word of words) {
    if ((currentChunk + word).length > maxLength) {
      chunks.push(currentChunk.trim());
      currentChunk = word + " ";
    } else {
      currentChunk += word + " ";
    }
  }
  chunks.push(currentChunk.trim());
  return chunks;
}

function sendSplitMessage(socket, message) {
  const parts = splitMessage(message);
  parts.forEach((part, i) => {
    setTimeout(() => {
      socket.emit("message", {
        message: parts.length > 1 ? `(${i + 1}/${parts.length}) ${part}` : part,
      });
    }, i * 1000);
  });
}

function isOwnerCommand(name, message) {
  const cleanName = name.replace(HIDDEN_TAG, "").trim();
  const isOwner = cleanName === "Greg M0ODZ" && name.includes(HIDDEN_TAG);
  return isOwner;
}

function isNickKnown(nick) {
  try {
    if (!fs.existsSync(NICK_FILE)) fs.writeFileSync(NICK_FILE, "");
    const data = fs.readFileSync(NICK_FILE, "utf8");
    return data
      .split(NEWLINE_TEXT)
      .map((n) => n.toUpperCase())
      .includes(nick.toUpperCase());
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, CHAT_TEXT, `fs read failed: ${err.message}`);
    return false;
  }
}

function addNickToStore(nick) {
  try {
    fs.appendFileSync(NICK_FILE, `${nick}${NEWLINE_TEXT}`);
    logToVirtualWindow(
      SYSTEM_TEXT,CHAT_TEXT,`Added ${nick} to persistent storage.`,
    );
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, CHAT_TEXT, `fs write failed: ${err.message}`);
  }
}

function getHumanReadableTime(date) {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  if (hours === 0 && minutes === 0) return "It is midnight";
  if (hours === 12 && minutes === 0) return "It is midday";

  const displayHour = hours % 12 || 12;
  let period = "";

  if (hours >= 5 && hours < 12) period = "in the morning";
  else if (hours >= 12 && hours < 17) period = "in the afternoon";
  else if (hours >= 17 && hours < 21) period = "in the evening";
  else period = "at night";

  return `The actual time in 24 hour format is ${hours}:${minutes} ${period}`;
  //return `It is ${displayHour} ${period}`;

}

function scheduleHourlyAnnouncement(socket) {
  if (announcementInterval) clearInterval(announcementInterval);
  announcementInterval = setInterval(async () => {
    const now = new Date();
    if (now.getMinutes() === 0 && now.getSeconds() === 0) {
      try {
        const timeString = getHumanReadableTime(now);
        const sunPos = sunPosition();

        const aiReply = await generateAIResponse(
          `Write one concise philosophical sentence for an amateur radio chat room. Include the current time in 12 hour format.

        Current local time: ${timeString}.
        Current solar elevation: ${sunPos.altitude.toFixed(1)}°.
        Current latitude is: ${LATITUDE}
        Current longitude is: ${LONGITUDE}

        Facts you must follow:
        - The current time is authoritative.`,
          "System",
        );
        const message = aiReply
          ? aiReply.text
          : "Another hour has slipped away into the ether.";
        sendSplitMessage(socket, message);
        logToVirtualWindow(
          SYSTEM_TEXT,AI_TEXT,`Hourly announcement triggered.`,
        );
      } catch (err) {
        logToVirtualWindow(
          ERROR_TEXT,AI_TEXT,`${err.stack ?? err}`,
        );
      }
    }
  }, 1000);
}

async function cleanupText() {
  const offline = "System offline";
  await updateOBSText(OBS_SOURCE_AI_OUTPUT, offline);
  await updateOBSText(OBS_SOURCE_BATC_STATS_1, offline);
  await updateOBSText(OBS_SOURCE_VIEWERS_NUMBER, offline);
  await updateOBSText(OBS_SOURCE_NICKS, offline);
  await updateOBSText(OBS_SOURCE_VIDEO_DESCRIPTION_TEXT, offline);
  await updateOBSText(OBS_SOURCE_YT_CHANNEL_NAME, offline);
  await updateOBSText(OBS_SOURCE_YT_UPLOAD_DATE, offline);
}

async function initialiseChatClient() {
  try {
    logToVirtualWindow(
      SYSTEM_TEXT,
      CHAT_TEXT,
      `Initialising chat connection ${SOCKET_URL}${SOCKET_PATH} [Room: ${ROOM}]`,
    );
    chatSocket = io(SOCKET_URL, {
      path: SOCKET_PATH,
      query: `room=${ROOM}`,
      transports: ["websocket"],
    });

    const socket = chatSocket;

    readlineInterface = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const rl = readlineInterface;

    state.fullChatHistory = state.fullChatHistory || [];

    socket.on("connect", () => {
      logToVirtualWindow(
        INFO_TEXT,CHAT_TEXT,`Connected. Setting bot nick: ${NICK}`,
      );
      socket.emit("setnick", { nick: NICK });
      scheduleHourlyAnnouncement(socket);
      cleanupText();
      updateOBSText(OBS_SOURCE_AI_OUTPUT, "");
    });

    socket.on("history", async (data) => {
      logToVirtualWindow(INFO_TEXT,CHAT_TEXT,`Received history packet.`);
      updateOBSText(OBS_SOURCE_NICKS, "Waiting for viewers");
      if (data.nicks) {
        logToVirtualWindow(
          INFO_TEXT,CHAT_TEXT,`Received history->nicks packet.`,
        );
        state.currentNicks = data.nicks;
        state.isInitialHandshake = false;
        data.nicks.forEach((n) => {
          if (!isNickKnown(n)) addNickToStore(n);
        });
        const formattedNicks = state.currentNicks
          .map(cleanForOBS)
          .join(NEWLINE_TEXT);

        // Filter out NICK
        const otherNicks = state.currentNicks.filter((nick) => nick !== NICK);

        updateOBSText(OBS_SOURCE_NICKS, formattedNicks);

        // Only update AI_OUTPUT if there is at least one other person to nod to
        if (otherNicks.length > 0) {
          const formattedNodList = otherNicks
            .map(cleanForOBS)
            .join(NEWLINE_TEXT);
          updateOBSText(
            OBS_SOURCE_AI_OUTPUT,
            `${NICK} nods to:${NEWLINE_TEXT}${formattedNodList}${NEWLINE_TEXT}${AI_IDLE}`,
          );
        } else {
          // Optionally clear it or set to empty if no one else is there
          updateOBSText(OBS_SOURCE_AI_OUTPUT, AI_IDLE);
        }
      }
    });

    socket.on("viewers", async (data) => {
      const newCount = data.num;

      // Ensure we are comparing numbers, not types
      const count = Number(newCount);

      if (currentViewers !== null && currentViewers !== count) {
        logToVirtualWindow(
          INFO_TEXT,CHAT_TEXT,`Viewers ${count > currentViewers ? "rising" : "falling"} to ${count}.`,
        );
      }

      currentViewers = count;

      // Use the numeric 'count' for the ternary check
      const pluralSuffix = count === 1 ? "" : "s";

      await updateOBSText(
        OBS_SOURCE_VIEWERS_NUMBER,
        `Online: ${cleanForOBS(count)} viewer${pluralSuffix}`,
      );

      const lurkerCount = Math.max(
        0,
        currentViewers - state.currentNicks.length
      );

      const formattedNicks = [
        ...state.currentNicks.map(cleanForOBS),
        ...Array(lurkerCount).fill("<i>A lurker</i>")
      ]
      .join(NEWLINE_TEXT);


      await updateOBSText(
        OBS_SOURCE_NICKS,
        `${formattedNicks}`
      );
    });

    socket.on("nicks", async (data) => {
      const newNicks = data.nicks || [];

      const joined = newNicks.filter(
        (n) => !state.currentNicks.includes(n) && n !== NICK,
      );

      state.currentNicks = newNicks;


      const lurkerCount = Math.max(
        0,
        currentViewers - state.currentNicks.length
      );


      const formattedNicks = [
        ...state.currentNicks.map(cleanForOBS),
        ...Array(lurkerCount).fill("<i>A lurker</i>")
      ]
      .join(NEWLINE_TEXT);


      await updateOBSText(
        OBS_SOURCE_NICKS,
        `${formattedNicks}`
      );

      let isKnown = null;

      for (const newUser of joined) {
        try {
          let isKnown = isNickKnown(newUser);

          let aiReply = null;

          if (moderation.isAdmin(newUser)) {
            if (!isKnown) {
              addNickToStore(newUser);
            }

            // Admin path: AI handles the welcome
            aiReply = await generateAIResponse(
              `Please welcome ${newUser} to the room as a returning visitor. They are an Admin. Welcome them respectfully as an Admin. Feel free to use some good-natured sarcasm.`,
              "System",
            );
          } else {
            // Regular user path
            if (!isKnown) {
              addNickToStore(newUser);
            }

            const greetingType = isKnown
              ? "favourite old friend"
              : "new friend";
            const introductionInstruction = isKnown
              ? "Do not introduce yourself."
              : "Introduce yourself briefly.";

            const prompt = `Please welcome ${newUser} to the room. Say hello. ${introductionInstruction} Only welcome the newcomer. Welcome them as a ${greetingType}.`;
            await updateOBSText(
              OBS_SOURCE_AI_OUTPUT,
              `${prompt}${NEWLINE_TEXT}${AI_BUSY}`,
            );
            aiReply = await generateAIResponse(prompt, "System");
          }

          logToVirtualWindow(
            INFO_TEXT,CHAT_TEXT,`Welcome sequence completed for: ${newUser}`,
          );

          if (aiReply && aiReply.text) {
            sendSplitMessage(socket, aiReply.text);
            await updateOBSText(
              OBS_SOURCE_AI_OUTPUT,
              `${aiReply.text}${NEWLINE_TEXT}${AI_IDLE}`,
            );
          }
        } catch (err) {
          logToVirtualWindow(
            ERROR_TEXT,CHAT_TEXT,`Welcome sequence failed for ${newUser}: ${err.message}`,
          );
        }
      }
    });

    socket.on("message", async (data) => {
      if (data?.name && data?.message && data.name !== NICK) {
        if (isOwnerCommand(data.name, data.message)) {
          const cmd = data.message.replace(HIDDEN_TAG, "").trim().split(" ");
          const action = cmd[0].toLowerCase();
          const target = cmd.slice(1).join(" ");

          const validCommands = [
            "#help",
            "#banuser",
            "#unbanuser",
            "#unbanuserall",
            "#banstream",
            "#unbanstream",
            "#unbanstreamall",
            "#makeadmin",
            "#removeadmin",
            "#listadmins",
            "#banlist",
          ];

          if (validCommands.includes(action)) {
            if (action === "#help") {
              sendSplitMessage(
                socket,
                `Available Commands: ${validCommands.join(", ")}`,
              );
            } else if (action === "#banuser") {
              moderation.banUser(target);
              sendSplitMessage(socket, `Banned user: ${target}`);
            } else if (action === "#unbanuser") {
              moderation.unbanUser(target);
              sendSplitMessage(socket, `Unbanned user: ${target}`);
            } else if (action === "#unbanuserall") {
              moderation.clearUsers();
              sendSplitMessage(socket, "All users unbanned.");
            } else if (action === "#banstream") {
              moderation.banStream(target);
              sendSplitMessage(socket, `Banned stream: ${target}`);
            } else if (action === "#unbanstream") {
              moderation.unbanStream(target);
              sendSplitMessage(socket, `Unbanned stream: ${target}`);
            } else if (action === "#unbanstreamall") {
              moderation.clearStreams();
              sendSplitMessage(socket, "All streams unbanned.");
            } else if (action === "#makeadmin") {
              moderation.makeAdmin(target);
              sendSplitMessage(socket, `Added admin: ${target}`);
            } else if (action === "#removeadmin") {
              moderation.removeAdmin(target);
              sendSplitMessage(socket, `Removed admin: ${target}`);
            } else if (action === "#listadmins") {
              sendSplitMessage(
                socket,
                `Admins: ${moderation.getAdminList().join(", ")}`,
              );
            } else if (action === "#banlist") {
              const lists = moderation.getBannedLists();
              sendSplitMessage(
                socket,
                `Banned Users: ${lists.users.join(", ")} | Streams: ${lists.streams.join(", ")}`,
              );
            }

            logToVirtualWindow(
              SYSTEM_TEXT,WARN_TEXT,`Moderation command executed: ${action}`,
            );
            return;
          }
        }

        if (moderation.isUserBanned(data.name)) return;

        logToVirtualWindow(
          INFO_TEXT,CHAT_TEXT,`${data.name}: ${data.message}`,
        );
        state.fullChatHistory.push({ name: data.name, message: data.message });
        if (state.fullChatHistory.length > 20) state.fullChatHistory.shift();

        if (/(?:@|🤖)?(ODZBot|Bot)(?:,|\s|$)/i.test(data.message)) {
          const recentContext = state.fullChatHistory
            .map((m) => `${m.name}: ${m.message}`)
            .join(NEWLINE_TEXT);
          try {
            const prompt = `Recent conversation context:${NEWLINE_TEXT}${recentContext}${NEWLINE_TEXT}User Question: ${data.message}`;

            // LOG the prompt to see if it is malformed
            /*
            logToVirtualWindow(
              INFO_TEXT,AI_TEXT,`Sending prompt to AI: ${prompt}`,
            );
            */
            const aiReply = await generateAIResponse(
              prompt,
              data.name,
              data.message,
            );

            if (aiReply && aiReply.text) {
              sendSplitMessage(socket, aiReply.text);
            } else {
              logToVirtualWindow(
                INFO_TEXT,AI_TEXT,`AI returned empty response for: ${data.name}`,
              );
            }
          } catch (err) {
            // Now you will see the exact cause (404, 500, Timeout, or JSON parse error)
            logToVirtualWindow(
              WARN_TEXT,AI_TEXT,`Chat AI generation failed: ${err.message}`,
            );
          }
        }
      }
    });

    rl.on("line", (input) => {
      if (input.trim()) {
        socket.emit("message", { message: input });
        state.conversationHistory.push({
          role: "user",
          content: `Greg M0ODZ: ${input}`,
        });
      }
    });
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, CHAT_TEXT, `startup failure: ${err.message}`);
  }
}

let client = null;

async function disconnectChatClient() {
  if (client) {
    client.quit();

    client = null;
  }
}

function stopChatClient() {
  if (announcementInterval) {
    clearInterval(announcementInterval);

    announcementInterval = null;

    logToVirtualWindow(
      SYSTEM_TEXT,AI_TEXT,`Hourly announcement timer stopped.`,
    );
  }

  if (readlineInterface) {
    readlineInterface.close();

    readlineInterface = null;
  }

  if (chatSocket) {
    chatSocket.removeAllListeners();

    chatSocket.disconnect();

    chatSocket = null;

    logToVirtualWindow(
      SYSTEM_TEXT,CHAT_TEXT,`Chat socket disconnected.`,
    );
  }
}

module.exports = {
  initialiseChatClient,
  cleanupText,
  disconnectChatClient,
  stopChatClient,
};
