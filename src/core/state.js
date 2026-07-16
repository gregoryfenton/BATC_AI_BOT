const { SYSTEM_INSTRUCTIONS } = require(process.cwd() + "/src/config");

const state = {
  currentNicks: [],
  isInitialHandshake: true,
  conversationHistory: [{ role: "system", content: SYSTEM_INSTRUCTIONS }],
  // New: Added to track all room messages for AI context
  fullChatHistory: [],
  currentFile: "",
  lastQR: "",
  mediaCursor: 0,
  mediaDuration: 0,
  frame: {
    title: "",
    progress: "",
  },
  isJukeboxOverrideActive: false,
  activeWindows: { 1: null, 2: null, 3: null, 4: null },
  batcData: { members: [], repeaters: [], events: [] },
  tickCounter: 0,
  isInitialStreamLoad: true,
  ignoreWindowEventsUntil: { 1: 0, 2: 0, 3: 0, 4: 0 },
  isIntentionallyStopped: false,
  restartInProgress: false,
  reconnectTimer: null,
  obsReady: false,
  eventRotationPtr: 0,
  otherRotationPtr: 0,

  windowMeta: {
    1: null,
    2: null,
    3: null,
    4: null,
  },

  streamRotation: {
    events: [],
    others: [],
    eventPtr: 0,
    otherPtr: 0,

    eventSlots: [],
    pinnedSlots: [],
    otherSlots: [],

    initialised: false,
  },
};

module.exports = state;
