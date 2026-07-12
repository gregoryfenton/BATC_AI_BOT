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

      bufferOBSRequest("SetInputSettings", {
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
      await sleep(500);
    } catch (err) {
      logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `clearOBSStreamWindows failed: Window ${i}: ${err.message}`);
    }
  }
}

function updateScrollingText(index, streamId) {
  if (scrollStates[index] === undefined) {
    scrollStates[index] = 0;
  }

  const textSource = `${OBS_SOURCE_BATC_STREAMS}${index} Text`;

  const fullText = `${streamId || "NONE"}  `;
  let display;

  if (fullText.length <= 5) {
    display = fullText.padEnd(5, " ");
  } else {
    const str = fullText + fullText;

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

      if (id) updateScrollingText(i, id);
    }
  }, 500);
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

async function commitTextStats() {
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
      `<markup><span font_weight="bold" size="large">BATC STREAMS:</span>${NEWLINE_TEXT}` +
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

    if (meta && meta.type === type) {
      if (oldest === null || meta.age < oldest.age) {
        oldest = {
          window: i,
          age: meta.age,
        };
      }
    }
  }

  return oldest ? oldest.window : null;
}

function ageWindows() {
  for (let i = 1; i <= MAX_STREAMS; i++) {
    if (state.windowMeta[i]) state.windowMeta[i].age++;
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

  if (current && current.toUpperCase() === entry.id.toUpperCase()) {
    return;
  }

  await updateOBSWindow(
    window,
    entry.id,
    type,
    entry.index,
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

    logToVirtualWindow(
      SYSTEM_TEXT,
      ROTATION_TEXT,
      `${group.name} moved to X:${group.x} Y:${newY} (height ${groupHeight}).`
    );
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
 async function slideWindowsAlphabetically() {
   try {
     if (state.isSystemReady === false) {
       logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, "Rotation skipped: System still initializing.");
       return;
     }

     const activeEntries = Object.entries(state.activeWindows || {}).filter(([_, v]) => v);
     const combinedStreams = [
       ...activeEntries.filter(([id, name]) => state.batcData.events.some(e => e.id.toLowerCase() === name.toLowerCase())).sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" })),
       ...activeEntries.filter(([id, name]) => !state.batcData.events.some(e => e.id.toLowerCase() === name.toLowerCase())).sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }))
     ];

     const sceneItems = await obs.call("GetSceneItemList", { sceneName: OBS_SCENE_NAME });
     const slots = [];
     for (let i = 1; i <= MAX_STREAMS; i++) {
       const item = sceneItems.sceneItems.find(it => it.sourceName === `BATC Stream ${i} Group`);
       if (item) {
         const t = await obs.call("GetSceneItemTransform", { sceneName: OBS_SCENE_NAME, sceneItemId: item.sceneItemId });
         slots.push({ x: Number(t.sceneItemTransform.positionX), y: Number(t.sceneItemTransform.positionY) });
       }
     }
     slots.sort((a, b) => a.y - b.y);

     const slideDuration = await getSlideSpeed();

     // Strategy: Run all animations in parallel (using Promise.all)
     // but ensure the moveSourceSmoothly internal loop is non-blocking.
     const moveTasks = [];
     for (let i = 0; i < Math.min(combinedStreams.length, slots.length); i++) {
       const groupItem = sceneItems.sceneItems.find(it => it.sourceName === `BATC Stream ${combinedStreams[i][0]} Group`);
       if (groupItem) {
         // We push the promise without 'await'-ing it here,
         // allowing all moves to begin simultaneously.
         moveTasks.push(moveSourceSmoothly(groupItem.sceneItemId, slots[i].x, slots[i].y, slideDuration, 100));
       }
     }

     // Run parallel animations
     await Promise.all(moveTasks);

     logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, `Groups sorted: ${combinedStreams.length} streams moved.`);
   } catch (err) {
     logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `slideWindowsAlphabetically failed: ${err.message}`);
   }
 }

 async function refreshBATCStreams() {
   try {
     logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, `refreshBATCStreams started.`);

     const res = await axios.get(BATC_API_URL, { timeout: 5000 });

     if (!res?.data) {
       throw new Error("No data received from BATC API.");
     }

     const uniqueCaseInsensitive = (array) => {
       const seen = new Set();
       return array.filter((item) => {
         if (typeof item !== 'string') return false;
         const key = item.toLowerCase();
         if (seen.has(key)) return false;
         seen.add(key);
         return true;
       });
     };

     const extractUrls = (items) => (items || [])
       .filter((s) => s?.active > 0 && s?.stream_output_url)
       .map((s) => s.stream_output_url);

     const rawEvents = extractUrls(res.data.events);
     const rawRepeaters = extractUrls(res.data.repeaters);
     const rawMembers = extractUrls(res.data.members);

     const finalEvents = uniqueCaseInsensitive(rawEvents).sort((a, b) =>
       a.localeCompare(b, undefined, { sensitivity: "base" }),
     );

     const eventKeys = new Set(finalEvents.map((s) => s.toLowerCase()));

     const finalRepeaters = uniqueCaseInsensitive(rawRepeaters)
       .filter((s) => !eventKeys.has(s.toLowerCase()))
       .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

     const repeaterKeys = new Set(finalRepeaters.map((s) => s.toLowerCase()));

     const finalMembers = uniqueCaseInsensitive(rawMembers)
       .filter((s) => !eventKeys.has(s.toLowerCase()) && !repeaterKeys.has(s.toLowerCase()))
       .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

     state.batcData = {
       members: finalMembers.map((id) => ({ id })),
       repeaters: finalRepeaters.map((id) => ({ id })),
       events: finalEvents.map((id) => ({ id })),
     };

     const filterRoom = (list) =>
       list.filter((id) => id && id.toLowerCase() !== (ROOM?.toLowerCase() || "") && id.toLowerCase() !== "gb3ut");

     const events = filterRoom(finalEvents);
     const others = filterRoom([...finalRepeaters, ...finalMembers]);

     if (!state.streamRotation.initialised) {
       state.streamRotation = { events, others, eventPtr: 0, otherPtr: 0, eventSlots: [], otherSlots: [], initialised: true };
       let slot = 1;

       for (let i = 0; i < events.length && slot <= MAX_STREAMS; i++) {
         await updateOBSWindow(slot, events[i], "event", i);
         state.streamRotation.eventSlots.push({ slot, stream: events[i] });
         slot++;
       }
       for (let i = 0; i < others.length && slot <= MAX_STREAMS; i++) {
         await updateOBSWindow(slot, others[i], "other", i);
         state.streamRotation.otherSlots.push({ slot, stream: others[i] });
         slot++;
       }
       updateSlotStatus();
       await commitTextStats();
       return;
     }

     state.streamRotation.events = events;
     state.streamRotation.others = others;

     // Helper: Use a fire-and-forget wrapper to avoid blocking the loop
     const replaceOldest = async (type, list, slots, pointerName) => {
       if (!list.length || !slots.length) return;

       let candidate = null;
       let ptr = state.streamRotation[pointerName];
       const active = Object.values(state.activeWindows || {}).filter((v) => typeof v === 'string').map((x) => x.toLowerCase());

       for (let i = 0; i < list.length; i++) {
         const possible = list[ptr];
         if (possible && !active.includes(possible.toLowerCase())) {
           candidate = possible;
           break;
         }
         ptr = (ptr + 1) % list.length;
       }

       if (!candidate) return;

       const oldest = slots.shift();
       state.streamRotation[pointerName] = (ptr + 1) % list.length;

       logToVirtualWindow(SYSTEM_TEXT, ROTATION_TEXT, `Replaced ${type} window ${oldest.slot}: ${candidate}`);

       // We do NOT await updateOBSWindow here if we want to remain responsive
       // or we await it individually without blocking the parent chain
       updateOBSWindow(oldest.slot, candidate, type, state.streamRotation[pointerName])
         .catch(err => logToVirtualWindow(ERROR_TEXT, OBS_TEXT, `Background update failed: ${err.message}`));

       slots.push({ slot: oldest.slot, stream: candidate });
     };

     // Trigger replacements in parallel
     await Promise.all([
       replaceOldest("event", state.streamRotation.events, state.streamRotation.eventSlots, "eventPtr"),
       replaceOldest("other", state.streamRotation.others, state.streamRotation.otherSlots, "otherPtr")
     ]);

     await commitTextStats();
   } catch (err) {
     logToVirtualWindow(ERROR_TEXT, BATC_TEXT, `refreshBATCStreams failed: ${err.message}`);
   }
 }

async function handleStreamPlaybackEnded(inputName) {
  try {
    const match = inputName.match(
      new RegExp(`^${OBS_SOURCE_BATC_STREAMS}(\\d+)$`, "i"),
    );

    if (!match) return;

    const index = parseInt(match[1], 10);

    if (Date.now() < state.ignoreWindowEventsUntil[index]) return;

    logToVirtualWindow(
      INFO_TEXT,MEDIA_TEXT,`Media playback stopped on ${inputName}`
    );

    /*
       Force this slot to be old.

       The next tick will replace it.
    */

    if (state.windowMeta[index])
      state.windowMeta[index].age = Number.MAX_SAFE_INTEGER;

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
