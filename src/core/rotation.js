const axios = require("axios");

const {
  BATC_API_URL,
  BATC_RTMP_BASE,
  EVENT_IGNORE_MS,
  ROOM,
  MAX_STREAMS,

  ERROR_TEXT,
  INFO_TEXT,
  SYSTEM_TEXT,
  ROTATION_TEXT,
  MEDIA_TEXT,

  NEWLINE_TEXT,

  OBS_SCENE_NAME,
  OBS_SOURCE_BATC_STATS_1,
  OBS_SOURCE_BATC_STREAMS,
  OBS_SOURCE_PINNED_SOURCES,
  OBS_TEXT,
  BATC_TEXT,
} = require(process.cwd() + "/src/config");

const {
  logToVirtualWindow,
  rawlogToVirtualWindow,
  updateSlotStatus,
} = require(process.cwd() + "/src/utils/logger");

const { obs, updateOBSText, stopOBSService, bufferOBSRequest } = require(process.cwd() + "/src/services/obs");

const state = require(process.cwd() + "/src/core/state");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const scrollStates = {};

for (let i = 1; i <= MAX_STREAMS; i++) {
  scrollStates[i] = 0;
}

function resetRotationState() {
  state.eventRotationPtr = 0;
  state.otherRotationPtr = 0;

  state.windowMeta = {};

  for (let i = 1; i <= MAX_STREAMS; i++) {
    state.windowMeta[i] = null;
  }

  state.rotationInitialised = false;
}

async function clearOBSStreamWindows() {
  logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, `clearOBSStreamWindows initiated.`);

  resetRotationState();

  for (let i = 1; i <= MAX_STREAMS; i++) {
    try {
      scrollStates[i] = 0;

      // 1. Handle VLC Source
      obs.call("StopInput", { inputName: `${OBS_SOURCE_BATC_STREAMS}${i}` }).catch(() => {});

      await obs.call("SetInputSettings", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${i}`,
        inputSettings: { playlist: [] } // Only valid for VLC
      });

      // 2. Handle Text Source (GDI+ or FreeType)
      bufferOBSRequest("SetInputSettings", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${i} Text`,
        inputSettings: { text: "" } // Only valid for Text
      });

      state.activeWindows[i] = null;
      updateSlotStatus();
    } catch (err) {
      logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `clearOBSStreamWindows failed: Window ${i}: ${err.message}`);
    }
  }
}

let scrollThisWindow = {};

for (let i = 0; i < MAX_STREAMS; i++) {
  scrollThisWindow[i] = false;
}

function updateScrollingText(index, streamId) {
  if (scrollStates[index] === undefined) {
    scrollStates[index] = 0;
  }

  const textSource = `${OBS_SOURCE_BATC_STREAMS}${index} Text`;

  const fullText = `${streamId || "NONE"}`;
  let display;

  if (fullText.length <= 5) {
    scrollThisWindow[index] = false;
    display = fullText.padEnd(5, " ");
  } else {
    scrollThisWindow[index] = true;
    const str = `${fullText}  `.repeat(2);

    display = str.substring(scrollStates[index], scrollStates[index] + 5);

    scrollStates[index] = (scrollStates[index] + 1) % fullText.length;
  }

  obs
    .call("SetInputSettings", {
      inputName: textSource,

      inputSettings: {
        text: `<markup><span background="#005500" font_weight="bold"> ${display} </span></markup>`,
      },
    })
    .catch(() => {});
}

let rotationTimer = null;

function startScrollTimer() {
  if (rotationTimer) return;

  rotationTimer = setInterval(() => {
    for (let i = 1; i <= MAX_STREAMS; i++) {
      const id = state.activeWindows[i];

      if (id && scrollThisWindow[i]) updateScrollingText(i, id);
    }
  }, 500);
}

async function getPinnedSources() {
  try {
    const result = await obs.call("GetInputSettings", {
      inputName: OBS_SOURCE_PINNED_SOURCES
    });

    return (result.inputSettings.text || "")
					.toLowerCase()
					.split(/\r?\n/)
					.map((x) => x.trim())
					.filter(Boolean);

  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      `Unable to read pinned sources: ${err.message}`
    );

    return [];
  }
}

async function updateOBSWindow(index, streamId, type = "other", listIndex = -1) {
  state.ignoreWindowEventsUntil[index] = Date.now() + EVENT_IGNORE_MS;

  scrollStates[index] = 0;

  try {
    const cleanId = streamId ? streamId.toUpperCase() : null;

    state.activeWindows[index] = cleanId;

    state.windowMeta[index] = streamId
      ? {
          type,
          listIndex,
          id: cleanId,
          age: 0,
        }
      : null;

    updateSlotStatus();

    await obs
      .call("StopInput", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,
      })
      .catch(() => {});

    await sleep(500);

    if (streamId) {
      bufferOBSRequest("SetInputSettings", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,

        inputSettings: {
          playlist: [
            {
              value: `${BATC_RTMP_BASE}${streamId}`,
            },
          ],
        },
      });

      await obs
        .call("StartInput", {
          inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,
        })
        .catch(() => {});

      updateScrollingText(index, cleanId);
    } else {
      bufferOBSRequest("SetInputSettings", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,

        inputSettings: {
          playlist: [],
        },
      });
    }

    // Trigger the slide to ensure visual alphabetical order is maintained
    await slideWindowsAlphabetically();
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      "updateOBSWindow failed",
      `Window ${index}: ${err.message}`,
    );
  }
}

async function commitTextStatsOld() {
  try {
    const activeIds = Object.values(state.activeWindows || {}).filter(Boolean);

    const format = (list, color) => {
      if (!list || !list.length)
        return `<span foreground="${color}">None</span>`;

      return list
        .map((s) => {
          const viewing = activeIds.includes(s.id.toUpperCase());

          return `<span foreground="${color}" font_weight="${viewing ? "bold" : "normal"}">${viewing ? `[${s.id}]` : s.id}</span>`;
        })
        .join(" ");
    };

    const out =
      `<markup><span font_weight="bold" size="large">BATC LIVESTREAMS:</span>${NEWLINE_TEXT}` +
      `<b>MEMBERS:</b> ${format(state.batcData.members, "#ffffff")}${NEWLINE_TEXT}` +
      `<b>REPEATERS:</b> ${format(state.batcData.repeaters, "#00ffff")}${NEWLINE_TEXT}` +
      `<b>EVENTS:</b> ${format(state.batcData.events, "#ffff00")}</markup>`;

    bufferOBSRequest("SetInputSettings", {
      inputName: OBS_SOURCE_BATC_STATS_1,

      inputSettings: {
        text: out,
      },
    });
  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, BATC_TEXT, err.message);
  }
}

async function commitTextStats() {
  try {
    const activeIds = Object.values(state.activeWindows || {})
      .filter(Boolean)
      .map(x => x.toUpperCase());

    const pinnedIds = new Set(
      (state.streamRotation?.pinned || [])
        .map(x => x.toUpperCase())
    );

    const eventIds = new Set(
      (state.streamRotation?.events || [])
        .map(x => x.toUpperCase())
    );

    const format = (list, color) => {
      if (!list || !list.length)
        return `<span foreground="${color}">None</span>`;

      return list
        .slice()
        .sort((a, b) =>
          a.id.localeCompare(
            b.id,
            undefined,
            {
              sensitivity: "base"
            }
          )
        )
        .map((s) => {
          const id = s.id.toUpperCase();

          const viewing = activeIds.includes(id);
          const pinned = pinnedIds.has(id);
          const event = eventIds.has(id);

          let prefix = "";

          if (event)
            prefix += "📡";

          if (pinned)
            prefix += "📌";

          return `<span foreground="${color}" font_weight="${viewing ? "bold" : "normal"}">${viewing ? `[${id}${prefix}]` : `${id}${prefix}`}</span>`;
        })
        .join(" ");
    };

    const out =
      `<markup><span font_weight="bold" size="large">BATC LIVESTREAMS:</span>${NEWLINE_TEXT}` +
      `<b>MEMBERS:</b> ${format(state.batcData.members, "#ffffff")}${NEWLINE_TEXT}` +
      `<b>REPEATERS:</b> ${format(state.batcData.repeaters, "#00ffff")}${NEWLINE_TEXT}` +
      `<b>EVENTS:</b> ${format(state.batcData.events, "#ffff00")}</markup>`;

    bufferOBSRequest("SetInputSettings", {
      inputName: OBS_SOURCE_BATC_STATS_1,
      inputSettings: {
        text: out,
      },
    });

  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, BATC_TEXT, err.message);
  }
}

function removeDuplicatesWithPriority(events, repeaters, members) {
  const eventKeys = new Set();
  const repeaterKeys = new Set();
  const memberKeys = new Set();

  const finalEvents = [];
  const finalRepeaters = [];
  const finalMembers = [];

  for (const id of events) {
    const key = id.toUpperCase();

    if (!eventKeys.has(key)) {
      eventKeys.add(key);
      finalEvents.push(id);
    }
  }

  for (const id of repeaters) {
    const key = id.toUpperCase();

    if (!eventKeys.has(key) && !repeaterKeys.has(key)) {
      repeaterKeys.add(key);
      finalRepeaters.push(id);
    }
  }

  for (const id of members) {
    const key = id.toUpperCase();

    if (!eventKeys.has(key) && !repeaterKeys.has(key) && !memberKeys.has(key)) {
      memberKeys.add(key);
      finalMembers.push(id);
    }
  }

  return {
    events: finalEvents.sort((a, b) => a.localeCompare(b)),
    others: [...finalRepeaters, ...finalMembers].sort((a, b) =>
      a.localeCompare(b),
    ),
  };
}

function nextAvailable(list, pointer) {
  if (!list.length) return null;

  const index = pointer % list.length;

  return {
    id: list[index],

    index,
  };
}

function findOldestWindow(type) {
  let oldest = null;

  for (let i = 1; i <= MAX_STREAMS; i++) {

    const meta = state.windowMeta[i];

    if (!meta)
      continue;

    if (meta.type !== type)
      continue;


    if (
      oldest === null ||
      meta.age > oldest.age
    ) {
      oldest = {
        window: i,
        age: meta.age
      };
    }
  }

  return oldest ? oldest.window : null;
}

function ageWindows() {
  for (let i = 1; i <= MAX_STREAMS; i++) {

    if (state.windowMeta[i]) {

      state.windowMeta[i].age++;

    }
  }
}

async function initialiseSlots(events, others) {
  const slots = [];

  let eventIndex = 0;
  let otherIndex = 0;

  while (slots.length < MAX_STREAMS) {
    if (eventIndex < events.length) {
      slots.push({
        id: events[eventIndex],
        type: "event",
        listIndex: eventIndex,
      });

      eventIndex++;
    } else if (otherIndex < others.length) {
      slots.push({
        id: others[otherIndex],
        type: "other",
        listIndex: otherIndex,
      });

      otherIndex++;
    } else {
      break;
    }
  }

  for (let i = 0; i < MAX_STREAMS; i++) {
    const slot = slots[i];

    if (slot) {
      await updateOBSWindow(
        i + 1,

        slot.id,

        slot.type,

        slot.listIndex,
      );

      state.windowMeta[i + 1] = {
        ...slot,

        age: 0,
      };

      logToVirtualWindow(
        SYSTEM_TEXT,ROTATION_TEXT,`Initial window ${i + 1}: ${slot.id}`,
      );
    }
  }

  state.rotationInitialised = true;
}

async function rotateOneType(type, list) {
  if (!list.length) return;

  const window = findOldestWindow(type);

  if (window === null) return;

  const ptrName = type === "event" ? "eventRotationPtr" : "otherRotationPtr";

  const pointer = state[ptrName] || 0;

  const entry = nextAvailable(list, pointer);

  if (!entry) return;

  state[ptrName] = pointer + 1;

  const current = state.activeWindows[window];

  if (
    current &&
    current.toUpperCase() === entry.id.toUpperCase()
  ) {
    return;
  }


  const alreadyShowing = Object.values(state.activeWindows)
    .filter(Boolean)
    .some(
      x => x.toUpperCase() === entry.id.toUpperCase()
    );

  if (alreadyShowing) {
    return;
  }


  await updateOBSWindow(
    window,
    entry.id,
    type,
    entry.index
  );

  state.windowMeta[window] = {
    type,
    id: entry.id,
    listIndex: entry.index,

    age: 0,
  };

  logToVirtualWindow(
    SYSTEM_TEXT,ROTATION_TEXT,`Replaced window ${window}: ${entry.id}`,
  );
}

async function debugSceneLayout() {
  const sceneItems = await obs.call("GetSceneItemList", { sceneName: OBS_SCENE_NAME });
  const layouts = [];

  for (let i = 1; i <= MAX_STREAMS; i++) {
    const groupName = `BATC Stream ${i} Group`;
    const item = sceneItems.sceneItems.find(it => it.sourceName === groupName);

    if (item) {
      // 1. Get Transform
      const transform = await obs.call("GetSceneItemTransform", {
        sceneName: OBS_SCENE_NAME,
        sceneItemId: item.sceneItemId,
      });

      // 2. Get All Filters for this source
      const filterList = await obs.call("GetSourceFilterList", { sourceName: groupName });
      const filters = [];

      for (const filter of filterList.filters) {
        // 3. Get Settings for each specific filter
        const settings = await obs.call("GetSourceFilterSettings", {
          sourceName: groupName,
          filterName: filter.filterName
        });

        filters.push({
          name: filter.filterName,
          type: filter.filterKind,
          settings: settings.filterSettings
        });
      }

      layouts.push({
        name: groupName,
        x: transform.sceneItemTransform.positionX,
        y: transform.sceneItemTransform.positionY,
        filters: filters
      });
    }
  }

  logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, `Full Layout & Filter Check: ${JSON.stringify(layouts)}`);
  return layouts;
}

async function getSlideSpeed() {
  const DEFAULT_SPEED = 3000; // milliseconds

  try {
    const result = await obs.call("GetInputSettings", {
      inputName: "Slide Speed Text"   // your OBS text source name here
    });

    const value = parseInt(result.inputSettings.text, 10);

    if (Number.isFinite(value) && value > 0) {
      return value;
    }

    return DEFAULT_SPEED;

  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      `Unable to read slide speed: ${err.message}, using default ${DEFAULT_SPEED}ms`
    );

    return DEFAULT_SPEED;
  }
}

async function getSourceNameById(sceneItemId) {
  const sceneItems = await obs.call("GetSceneItemList", { sceneName: OBS_SCENE_NAME });
  const item = sceneItems.sceneItems.find(it => it.sceneItemId === sceneItemId);
  return item ? item.sourceName : null;
}

async function moveSourceSmoothly(sceneItemId, targetX, targetY, durationMs = 1000, intervalMs = 100) {
  try {
    // Fade source to 50%
    const sourceName = await getSourceNameById(sceneItemId);

    try {
      await obs.call("SetSourceFilterSettings", {
        sourceName,
        filterName: "Color Correction",
        filterSettings: {
          opacity: 0.8
        }
      });
    } catch (e) {
      logToVirtualWindow(ERROR_TEXT, ROTATION_TEXT, e.message);
    }

    // Get current position
    const transform = await obs.call("GetSceneItemTransform", {
      sceneName: OBS_SCENE_NAME,
      sceneItemId: sceneItemId,
    });

    const startX = Number(transform.sceneItemTransform.positionX);
    const startY = Number(transform.sceneItemTransform.positionY);
    const totalSteps = Math.max(1, Math.round(durationMs / intervalMs));

    // Move smoothly
    for (let step = 1; step <= totalSteps; step++) {
      const progress = step / totalSteps;
      const nextX = startX + (Number(targetX) - startX) * progress;
      const nextY = startY + (Number(targetY) - startY) * progress;

      bufferOBSRequest("SetSceneItemTransform", {
        sceneName: OBS_SCENE_NAME,
        sceneItemId: sceneItemId,
        sceneItemTransform: {
          positionX: nextX,
          positionY: nextY
        }
      });

      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    // Restore opacity
    try {
      await obs.call("SetSourceFilterSettings", {
        sourceName,
        filterName: "Color Correction",
        filterSettings: {
          opacity: 1.0
        }
      });
    } catch (e) {
      logToVirtualWindow(ERROR_TEXT, ROTATION_TEXT, e.message);
    }

  } catch (err) {
    logToVirtualWindow(ERROR_TEXT, ROTATION_TEXT, `moveSourceSmoothly2 error: ${err.message}`);
  }
}

async function resetGroupPositions() {
  logToVirtualWindow(
    SYSTEM_TEXT,
    ROTATION_TEXT,
    `Normalising group positions to linear order.`
  );

  const sceneItems = await obs.call("GetSceneItemList", {
    sceneName: OBS_SCENE_NAME
  });

  const groupTransforms = [];

  for (let i = 1; i <= MAX_STREAMS; i++) {
    const groupItem = sceneItems.sceneItems.find(
      item => item.sourceName === `BATC Stream ${i} Group`
    );

    if (groupItem) {
      const transform = await obs.call("GetSceneItemTransform", {
        sceneName: OBS_SCENE_NAME,
        sceneItemId: groupItem.sceneItemId,
      });

      groupTransforms.push({
        id: groupItem.sceneItemId,
        name: groupItem.sourceName,
        x: Math.round(transform.sceneItemTransform.positionX),
        y: Math.round(transform.sceneItemTransform.positionY),
        height: Math.round(transform.sceneItemTransform.height)
      });
    }
  }

  if (groupTransforms.length === 0) {
    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      `No BATC groups found.`
    );
    return;
  }

  // Use the actual group height as the slot spacing
  const groupHeight = groupTransforms[0].height;

  // Preserve current visual ordering
  const orderedGroups = groupTransforms.sort((a, b) => a.y - b.y);

  for (let i = 0; i < orderedGroups.length; i++) {
    const group = orderedGroups[i];
    const newY = Math.round(1 + (i * groupHeight));

    bufferOBSRequest("SetSceneItemTransform", {
      sceneName: OBS_SCENE_NAME,
      sceneItemId: group.id,
      sceneItemTransform: {
        positionX: group.x,
        positionY: newY
      }
    });

    /*
    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      `${group.name} moved to X:${group.x} Y:${newY} (height ${groupHeight}).`
    );
    */
  }
}

/**
 * Smoothly moves an OBS source to new coordinates
 * @param {number} sceneItemId - The ID of the item to move
 * @param {number} targetX - Target X coordinate
 * @param {number} targetY - Target Y coordinate
 * @param {number} durationMs - Total time for the movement
 * @param {number} intervalMs - Delay between steps (e.g., 50ms)
 */
 // Optimized helper: Use a more robust loop and ensure we yield execution
 /**
  * moveSourceSmoothly
  * Now includes dynamic opacity control to allow transparency during slides.
  */

 /**
  * slideWindowsAlphabetically
  * Optimized to run animations in parallel while preventing WebSocket starvation.
  */

let slideBusy = false;

async function slideWindowsAlphabetically() {
  if (slideBusy) {
    logToVirtualWindow(
      INFO_TEXT,
      ROTATION_TEXT,
      "Slide skipped: another slide is already in progress."
    );
    return;
  }

  slideBusy = true;

  try {
    if (state.isSystemReady === false) {
      logToVirtualWindow(
        SYSTEM_TEXT,
        ROTATION_TEXT,
        "Rotation skipped: System still initializing."
      );
      return;
    }

    const activeEntries = Object.entries(state.activeWindows || {})
      .filter(([_, v]) => v);

    if (!activeEntries.length) {
      return;
    }

    const eventIds = new Set(
      (state.batcData.events || [])
        .map(e => e.id.toLowerCase())
    );

    const pinnedIds = new Set(
      (state.batcData.pinned || [])
        .map(e => e.id.toLowerCase())
    );

    const combinedStreams = [
      ...activeEntries.filter(([_, name]) =>
        eventIds.has(name.toLowerCase())
      ),

      ...activeEntries.filter(([_, name]) =>
        pinnedIds.has(name.toLowerCase())
      ),

      ...activeEntries.filter(([_, name]) =>
        !eventIds.has(name.toLowerCase()) &&
        !pinnedIds.has(name.toLowerCase())
      )
    ];

    const sceneItems = await obs.call(
      "GetSceneItemList",
      {
        sceneName: OBS_SCENE_NAME
      }
    );

    const groups = [];

    for (let i = 1; i <= MAX_STREAMS; i++) {
      const item = sceneItems.sceneItems.find(
        it => it.sourceName === `BATC Stream ${i} Group`
      );

      if (!item)
        continue;

      const transform = await obs.call(
        "GetSceneItemTransform",
        {
          sceneName: OBS_SCENE_NAME,
          sceneItemId: item.sceneItemId
        }
      );

      groups.push({
        slot: i,
        sceneItemId: item.sceneItemId,
        x: Number(transform.sceneItemTransform.positionX),
        y: Number(transform.sceneItemTransform.positionY)
      });
    }

    if (!groups.length) {
      return;
    }

    const slots = [...groups]
      .sort((a, b) => a.y - b.y);

    const slideDuration = await getSlideSpeed();

    const moves = [];

    for (
      let position = 0;
      position < Math.min(combinedStreams.length, slots.length);
      position++
    ) {
      const windowIndex = Number(combinedStreams[position][0]);

      const group = groups.find(
        g => g.slot === windowIndex
      );

      if (!group)
        continue;

      const target = slots[position];

      // Don't move if already there
      if (
        Math.round(group.x) === Math.round(target.x) &&
        Math.round(group.y) === Math.round(target.y)
      ) {
        continue;
      }

      moves.push(
        moveSourceSmoothly(
          group.sceneItemId,
          target.x,
          target.y,
          slideDuration,
          100
        )
      );
    }

    await Promise.all(moves);

    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      `Groups sorted: ${combinedStreams.length} streams moved.`
    );

  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      OBS_TEXT,
      `slideWindowsAlphabetically failed: ${err.message}`
    );

  } finally {
    slideBusy = false;
  }
}

let rotationBusy = false;

async function refreshBATCStreams() {
  try {
    if (rotationBusy) return;

    rotationBusy = true;

    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      `refreshBATCStreams started.`
    );

    const res = await axios.get(BATC_API_URL, { timeout: 5000 });

    if (!res?.data) {
      throw new Error("No data received from BATC API.");
    }

    ageWindows();

    const unique = (arr) => {
      const seen = new Set();

      return arr.filter(x => {
        const k = x.toLowerCase();

        if (seen.has(k))
          return false;

        seen.add(k);
        return true;
      });
    };

    const extract = (items) =>
      (items || [])
        .filter(s => s?.active > 0 && s?.stream_output_url)
        .map(s => s.stream_output_url);


    const filterRoom = (list) =>
      list.filter(id =>
        id &&
        id.toLowerCase() !== (ROOM || "").toLowerCase() &&
        id.toLowerCase() !== "gb3ut"
      );


    //
    // Raw live streams
    //

    const liveEvents = unique(
      filterRoom(extract(res.data.events))
    );

    const liveRepeaters = unique(
      filterRoom(extract(res.data.repeaters))
    );

    const liveMembers = unique(
      filterRoom(extract(res.data.members))
    );


    //
    // Events always win
    //

    const eventKeys = new Set(
      liveEvents.map(x => x.toLowerCase())
    );


    //
    // Pinned streams
    //

    const configuredPinned = await getPinnedSources();

    const pinned = unique(
      configuredPinned
        .filter(x =>
          [...liveEvents,
           ...liveRepeaters,
           ...liveMembers]
          .some(y => y.toLowerCase() === x.toLowerCase())
        )
        .filter(x => !eventKeys.has(x.toLowerCase()))
    );


    const pinnedKeys = new Set(
      pinned.map(x => x.toLowerCase())
    );


    //
    // Others
    //

    const others = unique([
      ...liveRepeaters,
      ...liveMembers
    ])
    .filter(x =>
      !eventKeys.has(x.toLowerCase()) &&
      !pinnedKeys.has(x.toLowerCase())
    )
    .sort((a,b) =>
      a.localeCompare(b, undefined, {sensitivity:"base"})
    );


    state.batcData = {
      events: liveEvents.map(id => ({id})),
      pinned: pinned.map(id => ({id})),
      repeaters: liveRepeaters.map(id => ({id})),
      members: liveMembers.map(id => ({id}))
    };


    //
    // First run
    //

    if (!state.rotationInitialised) {

      state.streamRotation = {
        events: liveEvents,
        pinned,
        others,

        eventPtr:0,
        otherPtr:0,

        eventSlots:[],
        pinnedSlots:[],
        otherSlots:[],

        initialised:true
      };


      let slot = 1;


      for (const id of liveEvents) {

        if (slot > MAX_STREAMS)
          break;

        await updateOBSWindow(
          slot,
          id,
          "event"
        );

        state.streamRotation.eventSlots.push({
          slot,
          stream:id
        });

        slot++;
      }


      for (const id of pinned) {

        if (slot > MAX_STREAMS)
          break;

        await updateOBSWindow(
          slot,
          id,
          "pinned"
        );

        state.streamRotation.pinnedSlots.push({
          slot,
          stream:id
        });

        slot++;
      }


      for (const id of others) {

        if (slot > MAX_STREAMS)
          break;

        await updateOBSWindow(
          slot,
          id,
          "other"
        );

        state.streamRotation.otherSlots.push({
          slot,
          stream:id
        });

        slot++;
      }


      state.rotationInitialised = true;

      updateSlotStatus();

      await commitTextStats();

      return;
    }


    //
    // Existing rotation
    //

    state.streamRotation.events = liveEvents;
    state.streamRotation.pinned = pinned;
    state.streamRotation.others = others;

    //
    // Remove streams that are no longer valid
    //

    const validStreams = new Set([
      ...liveEvents,
      ...pinned,
      ...others
    ].map(x => x.toLowerCase()));


    for (let slot = 1; slot <= MAX_STREAMS; slot++) {

      const current = state.activeWindows[slot];

      if (!current)
        continue;


      const currentLower = current.toLowerCase();

      const meta = state.windowMeta[slot];


      //
      // Pinned stream removed from pinned list
      //
      if (
        meta?.type === "pinned" &&
        !pinned.some(
          x => x.toLowerCase() === currentLower
        )
      ) {

        logToVirtualWindow(
          SYSTEM_TEXT,
          ROTATION_TEXT,
          `Pinned stream removed: ${current}`
        );


        await updateOBSWindow(
          slot,
          null,
          "empty"
        );


        state.activeWindows[slot] = null;
        state.windowMeta[slot] = null;

        continue;
      }


      //
      // Stream disappeared completely
      //
      if (!validStreams.has(currentLower)) {

        logToVirtualWindow(
          SYSTEM_TEXT,
          ROTATION_TEXT,
          `Stream no longer live: ${current}`
        );


        await updateOBSWindow(
          slot,
          null,
          "empty"
        );


        state.activeWindows[slot] = null;
        state.windowMeta[slot] = null;
      }
    }


    const active = new Set(
      Object.values(state.activeWindows)
        .filter(Boolean)
        .map(x => x.toLowerCase())
    );


    //
    // Fill empty slots
    //

    for (let i = 1; i <= MAX_STREAMS; i++) {

      if (state.activeWindows[i])
        continue;


      let candidate = null;
      let type = null;


      candidate = liveEvents.find(
        x => !active.has(x.toLowerCase())
      );

      if (candidate)
        type="event";


      if (!candidate) {

        candidate = pinned.find(
          x => !active.has(x.toLowerCase())
        );

        if (candidate)
          type="pinned";
      }


      if (!candidate) {

        candidate = others.find(
          x => !active.has(x.toLowerCase())
        );

        if (candidate)
          type="other";
      }


      if (!candidate)
        continue;


      await updateOBSWindow(
        i,
        candidate,
        type
      );

      active.add(candidate.toLowerCase());


      active.add(candidate.toLowerCase());
    }


    //
    // Rotate normal streams only
    //
    //
    /*
    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      JSON.stringify(state.windowMeta)
    );
    */
    await rotateOneType(
      "other",
      others
    );


    await commitTextStats();


  } catch(err) {

    logToVirtualWindow(
      ERROR_TEXT,
      BATC_TEXT,
      `refreshBATCStreams failed:\n${err.stack || err.message}`
    );

  } finally {

    rotationBusy=false;

  }
}

async function handleStreamPlaybackEnded(inputName) {
  try {
    const match = inputName.match(
      new RegExp(`^${OBS_SOURCE_BATC_STREAMS}(\\d+)$`, "i"),
    );

    if (!match) return;

    const index = parseInt(match[1], 10);

    if (state.streamRotation?.eventSlots) {
      state.streamRotation.eventSlots =
        state.streamRotation.eventSlots.filter(s => s.slot !== index);
    }

    if (state.streamRotation?.otherSlots) {
      state.streamRotation.otherSlots =
        state.streamRotation.otherSlots.filter(s => s.slot !== index);
    }

    if (
      state.ignoreWindowEventsUntil &&
      Date.now() < (state.ignoreWindowEventsUntil[index] || 0)
    ) {
      logToVirtualWindow(
        INFO_TEXT,
        MEDIA_TEXT,
        `Ignoring playback event for ${inputName} during startup grace period`
      );
      return;
    }

    logToVirtualWindow(
      INFO_TEXT,MEDIA_TEXT,`Media playback stopped on ${inputName}`
    );

    /*
       Force this slot to be old.

       The next tick will replace it.
    */

    // Release this window immediately
    state.activeWindows[index] = null;
    state.windowMeta[index] = null;

    // Remove VLC content immediately
    await obs
      .call("StopInput", {
        inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,
      })
      .catch(() => {});

    bufferOBSRequest("SetInputSettings", {
      inputName: `${OBS_SOURCE_BATC_STREAMS}${index}`,
      inputSettings: {
        playlist: [],
      },
    });

    bufferOBSRequest("SetInputSettings", {
      inputName: `${OBS_SOURCE_BATC_STREAMS}${index} Text`,
      inputSettings: {
        text: "",
      },
    });

    updateSlotStatus();

    await refreshBATCStreams();
  } catch (err) {
    logToVirtualWindow(
      ERROR_TEXT,
      MEDIA_TEXT,
      `handleStreamPlaybackEnded failed: ${err.message}`,
    );
  }
}

function getNextStream(listName, active) {
  const list = state.streamRotation[listName];

  if (!list.length) return null;

  let attempts = 0;

  while (attempts < list.length) {
    const stream =
      list[
        listName === "events"
          ? state.streamRotation.eventPtr
          : state.streamRotation.otherPtr
      ];

    if (!active.includes(stream.toUpperCase())) {
      if (listName === "events") {
        state.streamRotation.eventPtr =
          (state.streamRotation.eventPtr + 1) % list.length;
      } else {
        state.streamRotation.otherPtr =
          (state.streamRotation.otherPtr + 1) % list.length;
      }

      return stream;
    }

    if (listName === "events") {
      state.streamRotation.eventPtr =
        (state.streamRotation.eventPtr + 1) % list.length;
    } else {
      state.streamRotation.otherPtr =
        (state.streamRotation.otherPtr + 1) % list.length;
    }

    attempts++;
  }

  return null;
}

async function startRotationService() {
  stopRotationService();

  await resetGroupPositions();

  startScrollTimer();
}

function stopRotationService() {
  if (rotationTimer) {
    clearInterval(rotationTimer);
    rotationTimer = null;
  }

  for (let i = 1; i <= MAX_STREAMS; i++) {
    scrollStates[i] = 0;
    state.activeWindows[i] = null;
    state.ignoreWindowEventsUntil[i] = 0;
  }

  resetRotationState();
  state.streamRotation = {
    initialised:false,

    events:[],
    pinned:[],
    others:[],

    eventSlots:[],
    pinnedSlots:[],
    otherSlots:[],

    eventPtr:0,
    otherPtr:0
  };

}

module.exports = {
  clearOBSStreamWindows,
  refreshBATCStreams,
  slideWindowsAlphabetically,
  handleStreamPlaybackEnded,
  resetGroupPositions,
  startRotationService,
  stopRotationService,
};
