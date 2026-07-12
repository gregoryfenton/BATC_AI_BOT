const fs = require("fs");
const path = require("path");

const BANNED_USERS_PATH = process.cwd() + "/src/config/bannedusers.txt";
const BANNED_STREAMS_PATH = process.cwd() + "/src/config/bannedstreams.txt";
const ADMINS_PATH = process.cwd() + "/src/config/admins.txt";

const { HIDDEN_TAG } = require(process.cwd() + "/src/config");

function getList(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?`${NEWLINE_TEXT}`/)
    .map((l) => l.trim().toUpperCase())
    .filter((l) => l.length > 0);
}

function saveList(filePath, list) {
  fs.writeFileSync(filePath, list.join(NEWLINE_TEXT));
}

function getAdmins() {
  if (!fs.existsSync(ADMINS_PATH)) return [];
  return fs
    .readFileSync(ADMINS_PATH, "utf8")
    .split(/\r?`${NEWLINE_TEXT}`/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function saveAdmins(list) {
  fs.writeFileSync(ADMINS_PATH, list.join(NEWLINE_TEXT));
}

module.exports = {
  banUser: (nick) => {
    const list = getList(BANNED_USERS_PATH);
    if (!list.includes(nick.toUpperCase())) {
      list.push(nick.toUpperCase());
      saveList(BANNED_USERS_PATH, list);
    }
  },
  banStream: (streamId) => {
    const list = getList(BANNED_STREAMS_PATH);
    if (!list.includes(streamId.toUpperCase())) {
      list.push(streamId.toUpperCase());
      saveList(BANNED_STREAMS_PATH, list);
    }
  },
  unbanUser: (nick) => {
    saveList(
      BANNED_USERS_PATH,
      getList(BANNED_USERS_PATH).filter((n) => n !== nick.toUpperCase()),
    );
  },
  unbanStream: (streamId) => {
    saveList(
      BANNED_STREAMS_PATH,
      getList(BANNED_STREAMS_PATH).filter((s) => s !== streamId.toUpperCase()),
    );
  },
  clearUsers: () => saveList(BANNED_USERS_PATH, []),
  clearStreams: () => saveList(BANNED_STREAMS_PATH, []),
  isUserBanned: (nick) =>
    getList(BANNED_USERS_PATH).includes(nick.toUpperCase()),
  getBannedLists: () => ({
    users: getList(BANNED_USERS_PATH),
    streams: getList(BANNED_STREAMS_PATH),
  }),
  makeAdmin: (nick) => {
    const list = getAdmins();
    const cleanNick = nick.trim();
    if (!list.includes(cleanNick)) {
      list.push(cleanNick);
      saveAdmins(list);
    }
  },
  removeAdmin: (nick) => {
    saveAdmins(
      getAdmins().filter((n) => n.toUpperCase() !== nick.trim().toUpperCase()),
    );
  },
  isAdmin: (nick) => {
    return getAdmins().includes(nick.replace(HIDDEN_TAG, "").trim());
  },
  getAdminList: () => getAdmins(),
};
