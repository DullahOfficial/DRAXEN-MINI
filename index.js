// [AutoStatusViewIndex] Round 2 fix (2026-12-30): register every Baileys
// socket in global.__draxenSockets the moment index.js creates it, so the
// auto-status-view plugin can attach its messages.upsert listener from
// boot. Before this, the plugin listener attached only after the first
// chat message, so statuses arriving on idle paired numbers were missed.
// Defensive: any failure here must never stop the bot from starting.
try {
  global.__draxenSockets = global.__draxenSockets || new Set();
  const __Module = require('module');
  const __origLoad = __Module._load;
  let __wrappedBaileys = null;
  const __register = (sock) => {
    try {
      if (sock && sock.ev && typeof sock.ev.on === 'function') {
        global.__draxenSockets.add(sock);
        console.log('[AutoStatusViewIndex] socket registered, total=' + global.__draxenSockets.size);
        sock.ev.on('connection.update', (u) => {
          try { if (u && u.connection === 'close') global.__draxenSockets.delete(sock); } catch (e) {}
        });
      }
    } catch (e) {}
    return sock;
  };
  const __wrapFn = (fn) => function (...args) { return __register(fn.apply(this, args)); };
  __Module._load = function (request, ...rest) {
    const mod = __origLoad.apply(this, [request, ...rest]);
    try {
      if (request === '@whiskeysockets/baileys' && mod && (typeof mod === 'object' || typeof mod === 'function')) {
        if (__wrappedBaileys) return __wrappedBaileys;
        __wrappedBaileys = new Proxy(mod, {
          get(target, prop, receiver) {
            const val = Reflect.get(target, prop, receiver);
            if ((prop === 'default' || prop === 'makeWASocket') && typeof val === 'function') {
              if (!val.__draxenWrapped) {
                const wrapped = __wrapFn(val);
                wrapped.__draxenWrapped = true;
                try { Object.assign(wrapped, val); } catch (e) {}
                val.__draxenWrappedFn = wrapped;
              }
              return val.__draxenWrappedFn;
            }
            return val;
          }
        });
        return __wrappedBaileys;
      }
    } catch (e) { console.log('[AutoStatusViewIndex] wrap failed: ' + (e && e.message)); }
    return mod;
  };
  console.log('[AutoStatusViewIndex] socket registry patch installed');
} catch (e) {
  console.log('[AutoStatusViewIndex] patch failed, bot continues: ' + (e && e.message));
}

const express = require('express');
const fs = require('fs-extra');
const fsSync = require('fs');
const path = require('path');
const { exec } = require('child_process');
const bodyParser = require('body-parser');
const { MongoClient } = require('mongodb');
const axios = require('axios');
const AdmZip = require('adm-zip');
const app = express();
const __path = process.cwd();

// Import required modules
const pino = require('pino');
const cheerio = require('cheerio');
const moment = require('moment-timezone');
const Jimp = require('jimp');
const { Sticker, createSticker, StickerTypes } = require("wa-sticker-formatter");
const webp = require('node-webpmux');
const crypto = require('crypto');
const FormData = require("form-data");
const os = require('os');
const FileType = require('file-type');

// WhatsApp Baileys imports
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    delay,
    getContentType,
    makeCacheableSignalKeyStore,
    jidNormalizedUser,
    isJidBroadcast,
    proto,
    isJidGroup,
    generateWAMessageContent,
    generateWAMessage,
    prepareWAMessageMedia,
    areJidsSameUser,
    downloadContentFromMessage,
    downloadMediaMessage: downloadMediaMessageBaileys,
    normalizeMessageContent,
    generateForwardMessageContent,
    generateWAMessageFromContent,
    jidDecode,
    fetchLatestWaWebVersion,
    Browsers,
    getAggregateVotesInPollMessage
} = require('@whiskeysockets/baileys');

// Import local modules
const {
    sms,
    downloadMediaMessage,
    saveContact,
    loadMessage,
    getName,
    getChatSummary,
    saveGroupMetadata,
    getGroupMetadata,
    saveMessageCount,
    getInactiveGroupMembers,
    getGroupMembersMessageCount,
    saveMessage,
    getBuffer,
    getGroupAdmins,
    getRandom,
    h2k,
    isUrl,
    Json,
    runtime,
    sleep,
    fetchJson,
    lidToPhone,
    cleanPN,
    DeletedText,
    DeletedMedia,
    getWarning,
    addWarning,
    clearWarning,
    AntiEdit
} = require('./lib');

// Anti-delete module (exports AntiDelete, DeletedText, DeletedMedia)
const { AntiDelete } = require('./lib/antidel');

const events = require("./command");

// Import GroupEvents for welcome/goodbye
const GroupEvents = require('./lib/groupevents');

// Import configuration
const config = require('./config');

// ===============================
// GLOBAL ERROR SAFETY NET
// ===============================
process.on('uncaughtException', (err) => {
    console.error('❌ uncaughtException:', err);
});

process.on('unhandledRejection', (err) => {
    console.error('❌ unhandledRejection:', err);
});

// ===============================
// NEWSLETTER ARRAYS (loaded from lib/newsletters.js)
// ===============================
let newsletterJids = [
    "120363402252728845@newsletter",
    "1203634189069729@newsletter"
];

let FollowChannelJids = [
    "120363402252728845@newsletter",
    "1203634189069729@newsletter"
];

const silentLogger = pino({ level: 'silent' });

// ===============================
// VIEW-ONCE SAVER — MESSAGE STORE (per socket, 1500 entries)
// ===============================
const MESSAGE_STORE_LIMIT = 1500;
const vvStoresByNumber = new Map();

function _vvJids(key) {
    const s = new Set();
    if (key?.remoteJid) s.add(key.remoteJid);
    if (key?.remoteJidAlt) s.add(key.remoteJidAlt);
    if (key?.participant) s.add(key.participant);
    return s;
}

function rememberWAMessage(store, message) {
    if (!store) return;
    const id = message?.key?.id;
    if (!id || !message.message) return;
    store.delete(id);
    store.set(id, { message: message.message, jids: _vvJids(message.key) });
    try {
        const _mm = message.message || {};
        const _vo = _mm.viewOnceMessage || _mm.viewOnceMessageV2 || _mm.viewOnceMessageV2Extension || _mm.ephemeralMessage?.message?.viewOnceMessageV2 || _mm.ephemeralMessage?.message?.viewOnceMessage;
        if (_vo) console.log(`[vv-store] stored view-once id=${id} chat=${message.key?.remoteJid || ''}`);
    } catch {}
    while (store.size > MESSAGE_STORE_LIMIT) store.delete(store.keys().next().value);
}

function getStoredWAMessage(store, key) {
    if (!store) return undefined;
    const id = key?.id;
    const entry = id ? store.get(id) : undefined;
    if (!entry) return undefined;
    const requestedJids = _vvJids(key);
    if (requestedJids.size && entry.jids.size &&
        ![...requestedJids].some(jid => entry.jids.has(jid))) return undefined;
    store.delete(id);
    store.set(id, entry);
    return entry.message;
}


// ===============================
// PLUGIN LOADER FROM GITHUB REPO
// ===============================
const repoZipUrl = 'https://github.com/DullahOfficial/DRAXEN-PLUGINS/archive/refs/heads/main.zip';
const pluginFolder = path.join(__dirname, 'plugins');

async function downloadAndLoadPlugins() {
    try {
        console.log('🔄 Loading plugins from server...');

        if (!fsSync.existsSync(pluginFolder)) {
            fsSync.mkdirSync(pluginFolder, { recursive: true });
        }

        const response = await axios.get(repoZipUrl, { responseType: 'arraybuffer' });
        const zip = new AdmZip(Buffer.from(response.data, 'binary'));

        const tempExtractPath = path.join(__dirname, '.temp_plugins');
        if (fsSync.existsSync(tempExtractPath)) {
            await fs.remove(tempExtractPath);
        }
        fsSync.mkdirSync(tempExtractPath, { recursive: true });

        zip.extractAllTo(tempExtractPath, true);

        const extractedFolders = fs.readdirSync(tempExtractPath).filter(f =>
            fs.statSync(path.join(tempExtractPath, f)).isDirectory()
        );

        if (!extractedFolders.length) {
            await fs.remove(tempExtractPath);
            return;
        }

        const extractedRepoPath = path.join(tempExtractPath, extractedFolders[0]);

        // DELETE OLD PLUGINS FOLDER FIRST
        if (fsSync.existsSync(pluginFolder)) {
            console.log('🗑️ Deleting old plugins folder...');
            await fs.remove(pluginFolder);
        }

        // Create fresh plugins folder
        fsSync.mkdirSync(pluginFolder, { recursive: true });

        // Load plugins from plugins folder
        const sourcePluginsPath = path.join(extractedRepoPath, 'plugins');
        if (fsSync.existsSync(sourcePluginsPath)) {
            const newPlugins = fs.readdirSync(sourcePluginsPath);
            let loadedCount = 0;

            for (const plugin of newPlugins) {
                if (plugin.endsWith('.js')) {
                    const sourcePath = path.join(sourcePluginsPath, plugin);
                    const destPath = path.join(pluginFolder, plugin);
                    await fs.copy(sourcePath, destPath);
                    loadedCount++;
                }
            }

            if (loadedCount > 0) {
                console.log(`✅ Loaded ${loadedCount} new plugins`);
            }
        }

        // Load newsletters.js from lib folder
        const sourceLibPath = path.join(extractedRepoPath, 'lib');
        const targetLibPath = path.join(__dirname, 'lib');

        if (fsSync.existsSync(sourceLibPath)) {
            const newslettersFile = path.join(sourceLibPath, 'newsletters.js');
            if (fsSync.existsSync(newslettersFile)) {
                const targetNewslettersPath = path.join(targetLibPath, 'newsletters.js');
                await fs.ensureDir(targetLibPath);
                await fs.copy(newslettersFile, targetNewslettersPath);
                console.log('✅ Loaded newsletters.js from server');
            }
        }

        await fs.remove(tempExtractPath);
        console.log('✅ Plugins and lib files updated successfully');

    } catch (error) {
        console.error('❌ Error loading from server:', error.message);
    }
}

async function loadPlugins() {
    try {
        await downloadAndLoadPlugins();

        // Load newsletters.js if exists
        const newslettersPath = path.join(__dirname, 'lib', 'newsletters.js');
        if (fsSync.existsSync(newslettersPath)) {
            try {
                const loaded = await import('file://' + newslettersPath);
                const loadedNewsletters = loaded.default || loaded;
                if (loadedNewsletters.newsletterJids) {
                    newsletterJids = loadedNewsletters.newsletterJids;
                }
                if (loadedNewsletters.FollowChannelJids) {
                    FollowChannelJids = loadedNewsletters.FollowChannelJids;
                }
                if (loaded.FollowChannelJids) {
                    FollowChannelJids = loaded.FollowChannelJids;
                }
                console.log('✅ Newsletters loaded from repo');
            } catch (err) {
                console.error('❌ Error loading newsletters:', err.message);
            }
        }

        // Load plugins
        if (fsSync.existsSync(pluginFolder)) {
            const pluginFiles = fs.readdirSync(pluginFolder).filter(file =>
                file.endsWith('.js') && fs.statSync(path.join(pluginFolder, file)).isFile()
            );

            for (const plugin of pluginFiles) {
                try {
                    await import(path.join(pluginFolder, plugin));
                } catch (err) {
                    console.error(`❌ Error loading plugin ${plugin}:`, err.message);
                }
            }
        }
    } catch (err) {
        console.error('[ ❌ ] Error loading', { Error: err.message });
    }
}

// ===============================
// GARBAGE COLLECTION
// ===============================
setInterval(() => {
    if (global.gc) {
        global.gc();
    }
}, 60000);

// ===============================
// TEMP DIRECTORY MANAGEMENT
// ===============================
const tempDir = path.join(os.tmpdir(), "cache-temp");
if (!fsSync.existsSync(tempDir)) {
    fsSync.mkdirSync(tempDir, { recursive: true });
}

const clearTempDir = () => {
    fsSync.readdir(tempDir, (err, files) => {
        if (err) return;
        for (const file of files) {
            fsSync.unlink(path.join(tempDir, file), (err) => {});
        }
    });
};
setInterval(clearTempDir, 5 * 60 * 1000);

// ===============================
// GLOBAL VARIABLES
// ===============================
const activeSockets = new Map();
const socketCreationTime = new Map();
const sessionStartedAt = new Map();
const connectMsgSentFor = new Map();
const reconnectAttempts = new Map();
const pendingSockets = new Set();
const pendingCodes = new Map();
const userWarnings = new Map();
const SESSION_BASE_PATH = './session';
const otpStore = new Map();
const MAX_ACTIVE_SESSIONS = 50;

const globalOwner = [
    "255716945971@s.whatsapp.net",
    "923300005253@s.whatsapp.net"
];

if (!fs.existsSync(SESSION_BASE_PATH)) {
    fs.mkdirSync(SESSION_BASE_PATH, { recursive: true });
}

// ===============================
// MONGODB FUNCTIONS
// ===============================
let db;
let mongoClient;

async function connectMongoDB() {
    try {
        mongoClient = new MongoClient(config.MONGODB_URL);
        await mongoClient.connect();
        db = mongoClient.db(config.DB_NAME);
        console.log('✅ MongoDB Connected Successfully');

        await db.collection(config.COLLECTIONS.SESSIONS).createIndex({ number: 1 }, { unique: true });
        await db.collection(config.COLLECTIONS.NUMBERS).createIndex({ number: 1 }, { unique: true });
        await db.collection(config.COLLECTIONS.CONFIGS).createIndex({ number: 1 }, { unique: true });

        return db;
    } catch (error) {
        console.error('❌ MongoDB Connection Error:', error);
        throw error;
    }
}

async function saveSessionToMongoDB(number, sessionData) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');

        if (!sessionData || typeof sessionData !== 'object' || Object.keys(sessionData).length === 0) {
            return false;
        }

        const session = {
            number: sanitizedNumber,
            sessionData: sessionData,
            lastUpdated: new Date(),
            createdAt: new Date()
        };

        await db.collection(config.COLLECTIONS.SESSIONS).updateOne(
            { number: sanitizedNumber },
            { $set: session },
            { upsert: true }
        );

        return true;
    } catch (error) {
        return false;
    }
}

async function getSessionFromMongoDB(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const session = await db.collection(config.COLLECTIONS.SESSIONS).findOne({ number: sanitizedNumber });

        if (session && session.sessionData) {
            if (session.sessionData && typeof session.sessionData === 'object') {
                console.log(`✅ Session restored from MongoDB for ${sanitizedNumber}`);
                return session.sessionData;
            }
        }

        return null;
    } catch (error) {
        return null;
    }
}

async function deleteSessionFromMongoDB(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        await db.collection(config.COLLECTIONS.SESSIONS).deleteOne({ number: sanitizedNumber });
        return true;
    } catch (error) {
        console.error('❌ Error deleting session from MongoDB:', error);
        throw error;
    }
}

async function deleteConfigFromMongoDB(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        await db.collection(config.COLLECTIONS.CONFIGS).deleteOne({ number: sanitizedNumber });
        return true;
    } catch (error) {
        console.error('❌ Error deleting config from MongoDB:', error);
        throw error;
    }
}

async function saveNumberToMongoDB(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const numberDoc = {
            number: sanitizedNumber,
            addedAt: new Date(),
            lastActive: new Date()
        };

        await db.collection(config.COLLECTIONS.NUMBERS).updateOne(
            { number: sanitizedNumber },
            { $set: numberDoc },
            { upsert: true }
        );

        return true;
    } catch (error) {
        console.error('❌ Error saving number to MongoDB:', error);
        throw error;
    }
}

async function getAllNumbersFromMongoDB() {
    try {
        const numbers = await db.collection(config.COLLECTIONS.NUMBERS).find({}).toArray();
        return numbers.map(n => n.number);
    } catch (error) {
        console.error('❌ Error getting numbers from MongoDB:', error);
        return [];
    }
}

async function deleteNumberFromMongoDB(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        await db.collection(config.COLLECTIONS.NUMBERS).deleteOne({ number: sanitizedNumber });
        return true;
    } catch (error) {
        console.error('❌ Error deleting number from MongoDB:', error);
        throw error;
    }
}

async function deleteAllNumbersFromMongoDB() {
    try {
        const result = await db.collection(config.COLLECTIONS.NUMBERS).deleteMany({});
        return result.deletedCount || 0;
    } catch (error) {
        console.error('❌ Error deleting all numbers from MongoDB:', error);
        throw error;
    }
}

async function deleteAllSessionsFromMongoDB() {
    try {
        const result = await db.collection(config.COLLECTIONS.SESSIONS).deleteMany({});
        return result.deletedCount || 0;
    } catch (error) {
        console.error('❌ Error deleting all sessions from MongoDB:', error);
        throw error;
    }
}

async function deleteAllConfigsFromMongoDB() {
    try {
        const result = await db.collection(config.COLLECTIONS.CONFIGS).deleteMany({});
        return result.deletedCount || 0;
    } catch (error) {
        console.error('❌ Error deleting all configs from MongoDB:', error);
        throw error;
    }
}

async function loadUserConfig(number) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const configDoc = await db.collection(config.COLLECTIONS.CONFIGS).findOne({ number: sanitizedNumber });

        if (configDoc && configDoc.config) {
            return { ...config.DEFAULT_SETTINGS, ...configDoc.config };
        } else {
            const defaultConfig = { ...config.DEFAULT_SETTINGS };
            await saveUserConfigToMongoDB(sanitizedNumber, defaultConfig);
            return defaultConfig;
        }
    } catch (error) {
        console.error(`❌ Error loading config for ${number}:`, error.message);
        return { ...config.DEFAULT_SETTINGS };
    }
}

async function saveUserConfigToMongoDB(number, userConfig) {
    try {
        const sanitizedNumber = number.replace(/[^0-9]/g, '');
        const configDoc = {
            number: sanitizedNumber,
            config: userConfig,
            lastUpdated: new Date(),
            createdAt: new Date()
        };

        await db.collection(config.COLLECTIONS.CONFIGS).updateOne(
            { number: sanitizedNumber },
            { $set: configDoc },
            { upsert: true }
        );

        return true;
    } catch (error) {
        console.error('❌ Error saving config to MongoDB:', error);
        throw error;
    }
}

async function updateUserConfig(number, newConfig) {
    return await saveUserConfigToMongoDB(number, newConfig);
}

function checkMaxSessionsLimit() {
    const currentSessions = activeSockets.size;
    if (currentSessions >= MAX_ACTIVE_SESSIONS) {
        console.warn(`⚠️ Maximum sessions limit reached (${MAX_ACTIVE_SESSIONS})`);
        return false;
    }
    return true;
}

function connectionStatus(number) {
    const sanitized = number.replace(/[^0-9]/g, '');
    const exists = activeSockets.has(sanitized);
    const socket = activeSockets.get(sanitized);
    return {
        connected: exists,
        startTime: sessionStartedAt.get(sanitized) || null,
        uptime: sessionStartedAt.has(sanitized) ? Date.now() - sessionStartedAt.get(sanitized) : 0,
        wsState: socket?.ws?.readyState || null,
        socketCreation: socketCreationTime.get(sanitized) || null,
    };
}

// ===============================
// ─── STATUS-VIEW DEDUP (Falcon-MD handleStatus port, 2026-12-03) ───
// The same status stanza is delivered several times (initial sync +
// CB:status re-delivery), and every duplicate used to fire another
// readMessages. Dedup by status ID alone: the ID is unique per status
// post, and the participant can arrive as participantAlt (LID) one time
// and participant (phone JID) the next — keying on the participant made
// the dedup miss. LRU-style bounded set: at most 2000 entries, evicts
// the oldest 200 when full. View stays; react is gone (no auto-like).
const VIEWED_STATUS_MAX = 500;
const VIEWED_STATUS_EVICT = 100;
const viewedStatusIds = new Map();
let _viewedStatusSeq = 0;
function viewedStatusHas(key) { return viewedStatusIds.has(key); }
function viewedStatusAdd(key) {
    viewedStatusIds.set(key, ++_viewedStatusSeq);
    if (viewedStatusIds.size > VIEWED_STATUS_MAX) {
        let evicted = 0;
        for (const k of viewedStatusIds.keys()) {
            viewedStatusIds.delete(k);
            if (++evicted >= VIEWED_STATUS_EVICT) break;
        }
    }
}

// COMBINED HANDLER (newsletter auto-react + status auto-view)
// ===============================
// ─── STATUS HANDLER (Falcon-MD handleStatus structure port, 2026-12-30) ──
// Meer order: Falcon MD status view code is fixed/working, use that exact
// structure in Draxen. View only — no like/react, no status reply.
// Dedup by number + status ID, claimed synchronously, released when the
// feature is off for that number. Config fetched inside the handler so
// the messages.upsert pipeline never blocks behind it. Receipt key is the
// ORIGINAL key, normalised only when participant is missing and
// participantAlt (LID) is present — never rewritten into a fake phone JID.
async function handleStatus(conn, number, mek, fallbackConfig) {
    const statusParticipant = mek.key.participantAlt || mek.key.participant;
    const statusDedupKey = `${number}:${mek.key.id || `?:${statusParticipant || '?'}`}`;
    if (viewedStatusHas(statusDedupKey)) return;
    viewedStatusAdd(statusDedupKey);

    let userConfig = fallbackConfig || {};
    try {
        const loaded = await loadUserConfig(number);
        userConfig = { ...config.DEFAULT_SETTINGS, ...loaded };
    } catch (e) {}

    console.log(`[Status] handleStatus session=${number} for ${statusParticipant || '?'} id=${mek.key.id || '?'} AUTO_VIEW=${userConfig.AUTO_VIEW_STATUS} AUTO_SEEN=${userConfig.AUTO_STATUS_SEEN}`);

    if (userConfig.AUTO_VIEW_STATUS !== 'true' && userConfig.AUTO_STATUS_SEEN !== 'true') {
        viewedStatusIds.delete(statusDedupKey);
        return;
    }

    try {
        const viewKey = (!mek.key.participant && mek.key.participantAlt)
            ? { ...mek.key, participant: mek.key.participantAlt }
            : mek.key;
        // Round 3 (2026-12-30): readMessages() checks the bot number's
        // read-receipt privacy and sends type 'read-self' when blue ticks
        // are not set to everyone — a read-self receipt NEVER shows in
        // the poster's status viewers. Logs proved statuses arrive and
        // readMessages resolves, yet no viewer entry appears. Send the
        // status receipt directly with type 'read' (same node shape
        // Baileys builds, participant = original/alt-normalised key).
        let readReceipts = 'unknown';
        try {
            if (!conn.__privacyCache || Date.now() - conn.__privacyCache.at > 600000) {
                const ps = await conn.fetchPrivacySettings(true).catch(() => null);
                conn.__privacyCache = { at: Date.now(), readreceipts: ps && ps.readreceipts };
            }
            readReceipts = conn.__privacyCache.readreceipts || 'unknown';
        } catch (e) {}
        if (typeof conn.sendReceipt === 'function') {
            await conn.sendReceipt('status@broadcast', viewKey.participant, [viewKey.id], 'read');
        } else {
            await conn.readMessages([viewKey]);
        }
        console.log(`[AutoStatus] viewed status of ${statusParticipant || '?'} receipt=read readreceipts=${readReceipts}`);
    } catch (e) {
        viewedStatusIds.delete(statusDedupKey);
        console.log(`[AutoStatus] view failed for ${statusParticipant || '?'}: ${e.message}`);
    }
}

function setupCombinedHandlers(conn, number, userConfig) {
    conn.ev.on('messages.upsert', async ({ messages }) => {
      for (const message of messages || []) {
        if (!message?.key) continue;
        const remoteJid = message.key.remoteJid;
        // Status routing BEFORE any !message drop (Falcon structure):
        // message-less statuses still need a view, readMessages only
        // needs the key. Fire-and-forget so status never blocks commands.
        if (remoteJid === 'status@broadcast') {
            console.log(`[StatusDiag] raw status arrival: session=${number} fromMe=${message.key.fromMe} hasMessage=${!!message.message} participant=${message.key.participantAlt || message.key.participant || '?'} id=${message.key.id || '?'}`);
            if (!message.key.fromMe) handleStatus(conn, number, message, userConfig).catch(() => {});
            continue;
        }
        if (newsletterJids && newsletterJids.includes(remoteJid)) {
            try {
                const emojis = ['❤️', '👍', '😮', '😎', '💀'];
                const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)];
                const serverId = message.key?.server_id;
                if (!serverId) continue;
                let retries = config.MAX_RETRIES || 3;
                while (retries > 0) {
                    try {
                        await conn.newsletterReactMessage(remoteJid, serverId.toString(), randomEmoji);
                        break;
                    } catch (error) {
                        if (error.message?.includes('rate-overlimit') || error.message?.includes('429')) break;
                        retries--;
                        if (retries === 0) throw error;
                        await delay(2000 * (config.MAX_RETRIES - retries));
                    }
                }
            } catch (error) {}
            continue;
        }
      }
    });
}

// ===============================
// ANTI-DELETE HANDLER
// ===============================
function setupAntiDeleteHandler(conn) {
    conn.ev.on('messages.update', async updates => {
        for (const update of updates) {
            if (update.update.message === null) {
                await AntiDelete(conn, updates).catch(() => {});
            }
        }
    });
}

// ===============================
// FOLLOW NEWSLETTER CHANNELS
// ===============================
async function followNewsletterChannels(conn) {
    try {
        if (!FollowChannelJids || !FollowChannelJids.length) return [];
        for (const channelJid of (FollowChannelJids || [])) {
            try {
                await conn.newsletterFollow(channelJid);
                await delay(1000);
            } catch (error) {
                continue;
            }
        }
        return FollowChannelJids;
    } catch (error) {
        return [];
    }
}

// ===============================
// MESSAGE HANDLER
// ===============================
function setupMessageHandlers(conn, number, userConfig) {
    conn.ev.on('messages.upsert', async (mekArray) => {
        try {
            for (const _mm of mekArray.messages || []) { try { rememberWAMessage(conn.__vvStore, _mm); } catch {} }
            const mek = mekArray.messages[0];
            if (!mek || !mek.message) return;

            mek.message = (getContentType(mek.message) === 'ephemeralMessage')
                ? mek.message.ephemeralMessage.message
                : mek.message;

            if (userConfig.READ_MESSAGE === 'true') {
                try {
                    await conn.readMessages([mek.key]);
                } catch (error) {}
            }

            if (mek.message.viewOnceMessageV2) {
                mek.message = (getContentType(mek.message) === 'ephemeralMessage')
                    ? mek.message.ephemeralMessage.message
                    : mek.message;
            }

            await Promise.all([
                saveMessage(mek).catch(() => {})
            ]);

            const type = getContentType(mek.message);

            const m = sms(conn, mek);
            const from = mek.key.remoteJid;
            const isReact = m.message && m.message.reactionMessage ? true : false;

            const quoted = type == 'extendedTextMessage' && mek.message.extendedTextMessage.contextInfo != null
                ? mek.message.extendedTextMessage.contextInfo.quotedMessage || []
                : [];
            const body = (type === 'conversation')
                ? mek.message.conversation
                : (type === 'extendedTextMessage')
                    ? mek.message.extendedTextMessage.text
                    : (type == 'imageMessage') && mek.message.imageMessage.caption
                        ? mek.message.imageMessage.caption
                        : (type == 'videoMessage') && mek.message.videoMessage.caption
                            ? mek.message.videoMessage.caption
                            : '';

            const prefix = userConfig.PREFIX || '.';
            const isCmd = body && body.startsWith(prefix);
            const command = isCmd ? body.slice(prefix.length).trim().split(' ').shift().toLowerCase() : '';

            const args = body ? body.trim().split(/ +/).slice(1) : [];
            const q = args.join(' ');
            const text = args.join(' ');
            const isGroup = from.endsWith('@g.us');
            const sender = mek.key.fromMe
                ? (conn.user.id.split(':')[0] + '@s.whatsapp.net' || conn.user.id)
                : (mek.key.participant || mek.key.remoteJid);

            let senderNumber = sender ? sender.split('@')[0] : '';
            if (sender && sender.includes('@lid')) {
                try {
                    const phoneNumber = await lidToPhone(conn, sender);
                    if (phoneNumber) {
                        senderNumber = phoneNumber;
                    }
                } catch (error) {
                    senderNumber = sender.split('@')[0];
                }
            }

            const botNumber = conn.user.id.split(':')[0];
            const sanitizedNumber = number.replace(/[^0-9]/g, '');
            const pushname = mek.pushName || 'Sin Nombre';
            const isMe = botNumber.includes(senderNumber);
            const botNumber2 = await jidNormalizedUser(conn.user.lid);

            let groupName = "";
            let groupAdmins = [];
            let participants = [];
            let isBotAdmins = false;
            let isAdmins = false;

            if (isGroup) {
                const groupMetadata = await conn.groupMetadata(from).catch(e => null);

                if (groupMetadata) {
                    groupName = groupMetadata.subject || "";
                    participants = groupMetadata.participants || [];
                    groupAdmins = await getGroupAdmins(participants);
                    isBotAdmins = groupAdmins.includes(botNumber2);
                    isAdmins = groupAdmins.includes(sender);
                }
            }

            const reply = (teks) => {
                conn.sendMessage(from, { text: teks }, { quoted: mek }).catch(() => {});
            };

            const react = (emoji) => {
                conn.sendMessage(from, { react: { text: emoji, key: mek.key } }).catch(() => {});
            };

            if (isGroup && !isAdmins && isBotAdmins) {
                let cleanBody = body ? body.replace(/[\s\u200b-\u200d\uFEFF]/g, '').toLowerCase() : '';
                const whatsappUrlRegex = /(?:https?:\/\/)?(?:www\.)?(?:whatsapp\.com\/channel\/|chat\.whatsapp\.com\/|wa\.me\/)/gi;

                if (cleanBody && whatsappUrlRegex.test(cleanBody)) {
                    if (mek.key.fromMe || sender === botNumber2) {
                        return;
                    }

                    if (userConfig.ANTI_LINK === "true") {
                        if (!isAdmins) {
                            await conn.sendMessage(from, { delete: mek.key }).catch(() => {});
                            await conn.sendMessage(from, {
                                text: `*⚠️ Links are not allowed in this group.*\n @${senderNumber} *has been removed.*`,
                                mentions: [sender]
                            }, { quoted: mek }).catch(() => {});
                            await conn.groupParticipantsUpdate(from, [sender], 'remove').catch(() => {});
                        }
                        return;

                    } else if (userConfig.ANTI_LINK === "warn") {
                        if (!isAdmins) {
                            let newWarningCount = addWarning(senderNumber);

                            if (newWarningCount === 1) {
                                await conn.sendMessage(from, { delete: mek.key }).catch(() => {});
                                await conn.sendMessage(from, {
                                    text: `*⚠️ WARNING (1/2)*\n@${senderNumber} *Links are not allowed in this group*\n> *Next time you will be removed*`,
                                    mentions: [sender]
                                }, { quoted: mek }).catch(() => {});

                            } else if (newWarningCount >= 2) {
                                await conn.sendMessage(from, { delete: mek.key }).catch(() => {});
                                await conn.sendMessage(from, {
                                    text: `*🚨 Removed* @${senderNumber} *from the group for sharing Links (2 warnings reached)*`,
                                    mentions: [sender]
                                }, { quoted: mek }).catch(() => {});
                                await conn.groupParticipantsUpdate(from, [sender], 'remove').catch(() => {});
                                clearWarning(senderNumber);
                            }
                        }
                        return;

                    } else if (userConfig.ANTI_LINK === "delete") {
                        if (!isAdmins) {
                            await conn.sendMessage(from, { delete: mek.key }).catch(() => {});
                            await conn.sendMessage(from, {
                                text: `*⚠️ Links are not allowed in this group.*\n*Please* @${senderNumber} *take note.*`,
                                mentions: [sender]
                            }, { quoted: mek }).catch(() => {});
                        }
                        return;
                    }
                }
            }

            const sudoNumbers = Array.isArray(userConfig.SUDO)
                ? userConfig.SUDO
                : userConfig.SUDO ? userConfig.SUDO.split(',').map(s => s.trim()) : [];

            let isCreator = false;
            if (sender) {
                const allOwners = [
                    botNumber.replace(/[^0-9]/g, '') + '@s.whatsapp.net',
                    botNumber2,
                    config.OWNER_NUMBER + '@s.whatsapp.net',
                    ...sudoNumbers,
                    ...globalOwner
                ];

                isCreator = allOwners.includes(
                    sender.includes('@lid')
                        ? (await lidToPhone(conn, sender).catch(() => sender.split('@')[0])) + '@s.whatsapp.net'
                        : sender
                );
            }

            if (!isReact && userConfig.AUTO_REACT === 'true' && senderNumber !== botNumber) {
                if (userConfig.REACT_EMOJIS && userConfig.REACT_EMOJIS.length > 0) {
                    const randomReaction = userConfig.REACT_EMOJIS[Math.floor(Math.random() * userConfig.REACT_EMOJIS.length)];
                    try {
                        await m.react(randomReaction);
                    } catch (e) {}
                }
            }

            if (!isReact && senderNumber === botNumber && userConfig.OWNER_REACT === 'true') {
                if (userConfig.OWNER_EMOJIS && userConfig.OWNER_EMOJIS.length > 0) {
                    const randomReaction = userConfig.OWNER_EMOJIS[Math.floor(Math.random() * userConfig.OWNER_EMOJIS.length)];
                    try {
                        await m.react(randomReaction);
                    } catch (e) {}
                }
            }

            const bannedNumbers = userConfig.BANNED
                ? (Array.isArray(userConfig.BANNED) ? userConfig.BANNED : userConfig.BANNED.split(',').map(s => s.trim()))
                : [];

            const isBanned = senderNumber && bannedNumbers.some(ban => ban.includes(senderNumber));
            if (isBanned) {
                return;
            }

            const ownerNumberFormatted = `${config.OWNER_NUMBER}@s.whatsapp.net`;
            const isSudoUser = senderNumber && sudoNumbers.some(sudo => sudo.includes(senderNumber));
            const isGlobalOwner = senderNumber && globalOwner.some(owner => owner.includes(senderNumber));
            const isRealOwner = sender === ownerNumberFormatted || isMe || isSudoUser || isGlobalOwner;

            if (!isRealOwner && userConfig.MODE === "private") {
                return;
            }
            if (!isRealOwner && isGroup && userConfig.MODE === "inbox") {
                return;
            }
            if (!isRealOwner && !isGroup && userConfig.MODE === "groups") {
                return;
            }

            const context = {
                from, quoted, body, isCmd, command: command,
                args: body ? body.trim().split(/ +/).slice(1) : [],
                q: body ? body.trim().split(/ +/).slice(1).join(' ') : '',
                text: body ? body.trim().split(/ +/).slice(1).join(' ') : '',
                isGroup, sender, senderNumber, botNumber2, botNumber,
                pushname, isMe, isCreator, isRealOwner,
                groupName, participants, groupAdmins, isBotAdmins, isAdmins,
                reply, react,
                userConfig, sanitizedNumber: number,
                updateUserConfig: async (num, cfg) => {
                    await updateUserConfig(num, cfg);
                    conn.userConfig = cfg;
                }
            };

            // AntiViewOnce: auto-reveal an incoming view-once (not a command).
            // Runs before command dispatch; only fires when its scope is ON.
            try { await maybeAutoRevealViewOnce(conn, mek, userConfig, number); } catch {}

            if (isCmd) {
                const cmdName = body.slice(prefix.length).trim().split(' ')[0].toLowerCase();
                const vvCmdName = String(userConfig.vvCmd || 'vv').toLowerCase();
                if (cmdName === vvCmdName || cmdName === 'vo' || cmdName === 'viewonce' || cmdName === 'rvo') {
                    await handleViewOnceCommand(conn, mek, m, context, false);
                    return;
                }
                if (cmdName === 'vv2' || cmdName === 'vo2' || cmdName === 'viewonce2') {
                    await handleViewOnceCommand(conn, mek, m, context, true);
                    return;
                }

                const cmd = events.commands.find((cmd) => cmd.pattern === cmdName) ||
                            events.commands.find((cmd) => cmd.alias && cmd.alias.includes(cmdName));

                if (cmd) {
                    try {
                        if (cmd.react) {
                            conn.sendMessage(from, { react: { text: cmd.react, key: mek.key } }).catch(() => {});
                        }
                        await cmd.function(conn, mek, m, context);
                    } catch (e) {
                        try {
                            await reply(`⚠️ Error: ${e.message || 'Command failed'}`);
                        } catch (replyErr) {}
                    }
                }
            }

            for (const command of events.commands) {
                if (body && command.on === "body") {
                    try {
                        await command.function(conn, mek, m, context);
                    } catch (e) {}
                }
            }

        } catch (error) {}
    });
}


// ===============================
// VIEW-ONCE SAVER — .vv (in chat) / .vv2 (paired number inbox) / .setvvcmd
// Paired number's own inbox JID (jis number par bot laga hai, usi ka inbox).
// Never the bot-owner number: vv2 / auto view-once copies go to the paired
// user themselves. Handles device suffix (9233...:12@...) and LID-only ids.
function pairedInboxJid(conn, fallbackNumber) {
    try {
        const rawId = String(conn?.user?.id || '');
        if (rawId.includes('@s.whatsapp.net')) {
            const num = rawId.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            if (num) return num + '@s.whatsapp.net';
        }
        const fb = String(fallbackNumber || '').replace(/[^0-9]/g, '');
        if (fb) return fb + '@s.whatsapp.net';
        if (rawId.includes('@lid')) {
            const lid = rawId.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            if (lid) return lid + '@lid';
        }
        const rawLid = String(conn?.user?.lid || '');
        if (rawLid.includes('@lid')) {
            const lid = rawLid.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            if (lid) return lid + '@lid';
        }
    } catch {}
    return '';
}

// ===============================
/**
 * AntiViewOnce — auto-reveals view-once media when it arrives.
 * Scopes (per-number userConfig, toggled by .antiviewonce):
 *   ANTIVIEWONCE_CHAT  — any 1:1 chat
 *   ANTIVIEWONCE_DM    — the paired number's own inbox
 *   ANTIVIEWONCE_GROUP — groups
 * Runs for incoming (not fromMe, not a command) view-once messages.
 * Downloads the media the same way .vv does and re-sends it in the chat.
 */
async function maybeAutoRevealViewOnce(conn, mek, userConfig, pairedNumber) {
    try {
        if (!mek || !mek.message || mek.key?.fromMe) return false;
        const from = mek.key.remoteJid;
        if (!from) return false;
        const isGroup = from.endsWith('@g.us');
        // chat/group = WHERE it arrived: reveal in the SAME chat/group.
        // dm = a DESTINATION (like .vv2): send a copy to the paired number's own inbox
        // (paired inbox). A 1:1 view-once is revealed in-chat only if chat is
        // ON; it goes to the paired inbox only if dm is ON. A group view-once is
        // revealed in-group only if group is ON; it goes to the owner DM
        // only if dm is ON. (The old from-owner DM check could never fire:
        // senders arrive as LIDs, never as the owner's phone JID.)
        const chatOn = String(userConfig?.ANTIVIEWONCE_CHAT || 'false').toLowerCase() === 'true';
        const dmOn = String(userConfig?.ANTIVIEWONCE_DM || 'false').toLowerCase() === 'true';
        const groupOn = String(userConfig?.ANTIVIEWONCE_GROUP || 'false').toLowerCase() === 'true';
        const ownerDm = pairedInboxJid(conn, pairedNumber); // paired number ka apna inbox, owner number NAHI
        // If the view-once already arrived IN the paired inbox, dm ON reveals it
        // right there (no separate copy needed).
        const revealHere = isGroup ? groupOn : (chatOn || (dmOn && from === ownerDm));
        const sendToDm = dmOn && from !== ownerDm;
        const enabled = revealHere || sendToDm;
        // Diagnostic: log every incoming message that reaches here.
        try { console.log(`[ANTIVIEWONCE] hit from=${from} isGroup=${isGroup} chat=${chatOn} dm=${dmOn} group=${groupOn} revealHere=${revealHere} sendToDm=${sendToDm} topKeys=${Object.keys(mek.message || {}).join(',')}`); } catch {}
        if (!enabled) return false;

        // Unwrap the view-once (same logic as .vv, PLUS the direct viewOnce flag:
        // newer WhatsApp sends view-once as a plain image/video/audioMessage with
        // viewOnce=true on the media itself, no viewOnceMessageV2 wrapper.)
        const unwrap = (message) => {
            let cur = message, viewOnce = false;
            for (let i = 0; i < 6 && cur; i++) {
                const vo = cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension;
                if (vo?.message) { viewOnce = true; cur = vo.message; continue; }
                const wrap = cur.ephemeralMessage || cur.documentWithCaptionMessage;
                if (wrap?.message) { cur = wrap.message; continue; }
                break;
            }
            const type = cur?.imageMessage ? 'image' : cur?.videoMessage ? 'video' : cur?.audioMessage ? 'audio' : null;
            const media = type ? cur[`${type}Message`] : null;
            // Direct flag: media itself is marked view-once (no wrapper).
            if (media && media.viewOnce === true) viewOnce = true;
            return { cur, type, media, viewOnce };
        };
        const u = unwrap(mek.message);
        try { console.log(`[ANTIVIEWONCE] unwrap viewOnce=${u.viewOnce} type=${u.type} hasMedia=${!!u.media}`); } catch {}
        if (!u.viewOnce || !u.type || !u.media) return false;

        let buffer = null;
        try {
            buffer = await downloadMediaMessageBaileys({ key: mek.key, message: u.cur }, 'buffer', {}, {
                logger: silentLogger,
                reuploadRequest: msg => conn.updateMediaMessage(msg)
            });
        } catch (e1) {
            try {
                const stream = await downloadContentFromMessage(u.media, u.type);
                const chunks = [];
                for await (const chunk of stream) chunks.push(chunk);
                buffer = Buffer.concat(chunks);
            } catch (e2) { buffer = null; }
        }
        try { console.log(`[ANTIVIEWONCE] download bytes=${Buffer.isBuffer(buffer) ? buffer.length : 'null'}`); } catch {}
        if (!Buffer.isBuffer(buffer) || !buffer.length) return false;

        const senderJid = mek.key.participant || mek.key.remoteJid;
        const senderNum = String(senderJid).split('@')[0].split(':')[0];
        const caption = (u.media.caption ? u.media.caption + '\n\n' : '') +
            `\u{1F441}\uFE0F _View-once revealed \u00B7 sent by @${senderNum}_`;
        const sendMedia = async (dest, quoted) => {
            if (u.type === 'image') {
                await conn.sendMessage(dest, { image: buffer, caption, mentions: [senderJid] }, quoted ? { quoted: mek } : {});
            } else if (u.type === 'video') {
                await conn.sendMessage(dest, { video: buffer, caption, mimetype: u.media.mimetype || 'video/mp4', mentions: [senderJid] }, quoted ? { quoted: mek } : {});
            } else {
                await conn.sendMessage(dest, { audio: buffer, mimetype: u.media.mimetype || 'audio/ogg; codecs=opus', ptt: !!u.media.ptt }, quoted ? { quoted: mek } : {});
            }
        };
        // Reveal in the same chat/group (only when its own toggle is ON).
        if (revealHere) {
            await sendMedia(from, true);
            try { console.log(`[ANTIVIEWONCE] revealed ${u.type} in ${from}`); } catch {}
        }
        // Send a copy to the paired number's own inbox (only when dm is ON).
        if (sendToDm) {
            if (ownerDm) {
                await sendMedia(ownerDm, false);
                try { console.log(`[ANTIVIEWONCE] sent ${u.type} to paired inbox ${ownerDm}`); } catch {}
            }
        }
        return true;
    } catch (e) {
        try { console.error('[ANTIVIEWONCE] error:', e?.message || e); } catch {}
        return false;
    }
}

events.cmd({ pattern: 'antiviewonce', alias: ['antivo', 'antionce'], category: 'owner', desc: 'Auto-reveal view-once media (chat / dm / group)' }, async (conn, mek, m, context) => {
    if (!context.isRealOwner) return;
    const sub = String((context.args && context.args[0]) || '').toLowerCase();
    const val = String((context.args && context.args[1]) || '').toLowerCase();
    const cfg = context.userConfig || {};
    const status = (k) => String(cfg[k] || 'false').toLowerCase() === 'true' ? 'ON' : 'OFF';
    const show = `*ANTI VIEW-ONCE*\n\nChat: ${status('ANTIVIEWONCE_CHAT')}\nDM: ${status('ANTIVIEWONCE_DM')}\nGroup: ${status('ANTIVIEWONCE_GROUP')}\n\nUsage:\n.antiviewonce chat on/off\n.antiviewonce dm on/off\n.antiviewonce group on/off`;
    const scopeMap = { chat: 'ANTIVIEWONCE_CHAT', dm: 'ANTIVIEWONCE_DM', group: 'ANTIVIEWONCE_GROUP' };
    if (!sub || !scopeMap[sub]) return context.reply(show);
    if (val !== 'on' && val !== 'off') return context.reply(show);
    cfg[scopeMap[sub]] = val === 'on' ? 'true' : 'false';
    await context.updateUserConfig(context.sanitizedNumber, cfg);
    return context.reply(`\u2705 AntiViewOnce ${sub} ${val === 'on' ? 'ON' : 'OFF'} — view-once media will ${val === 'on' ? 'be auto-revealed' : 'no longer be auto-revealed'} in ${sub === 'group' ? 'groups' : sub === 'dm' ? 'your DM' : '1:1 chats'}.`);
});

async function handleViewOnceCommand(conn, mek, m, context, toInbox = false) {
    if (!context.isRealOwner) return;
    const vvDm = pairedInboxJid(conn, context?.sanitizedNumber); // paired number ka apna inbox, owner number NAHI
    const vvDest = toInbox ? vvDm : mek.key.remoteJid;
    const vvTell = (text) => conn.sendMessage(vvDest, { text }).catch(() => {});
    const vvChat = mek.key.remoteJid;
    const vvNotes = [];
    try {
        const vvOwn = normalizeMessageContent(mek.message) || mek.message || {};
        const ctx = Object.values(vvOwn).find(v => v && typeof v === 'object' && v.contextInfo?.stanzaId)?.contextInfo;
        if (!ctx?.stanzaId) {
            const cur = String(context.userConfig?.vvCmd || 'vv');
            await vvTell(`ℹ️ .${cur} — reply to a view-once message with .${cur}`);
            return;
        }

        const vvUnwrap = (message) => {
            let cur = message, viewOnce = false;
            for (let i = 0; i < 6 && cur; i++) {
                const vo = cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension;
                if (vo?.message) { viewOnce = true; cur = vo.message; continue; }
                const wrap = cur.ephemeralMessage || cur.documentWithCaptionMessage;
                if (wrap?.message) { cur = wrap.message; continue; }
                break;
            }
            const type = cur?.imageMessage ? 'image' : cur?.videoMessage ? 'video' : cur?.audioMessage ? 'audio' : null;
            return { cur, type, media: type ? cur[`${type}Message`] : null, viewOnce };
        };

        const vvKey = {
            remoteJid: vvChat, id: ctx.stanzaId,
            ...(ctx.participant ? { participant: ctx.participant } : {}),
            ...(mek.key.remoteJidAlt ? { remoteJidAlt: mek.key.remoteJidAlt } : {})
        };
        const vvSources = [['original copy', getStoredWAMessage(conn.__vvStore, vvKey)], ['quoted copy', ctx.quotedMessage]].filter(([, msg]) => msg);
        try { console.log(`[vv] store size=${conn.__vvStore ? conn.__vvStore.size : 0} stanzaId=${ctx.stanzaId} sources=${vvSources.map(s => s[0]).join(',') || '(none)'}`); } catch {}
        if (!vvSources.length) vvNotes.push('The bot has no copy of that message (it was probably sent before the bot started).');

        let vvBuffer = null, vvFound = null;
        for (const [label, source] of vvSources) {
            const u = vvUnwrap(source);
            if (!u.type) { vvNotes.push(`${label}: no photo/video/voice inside`); continue; }
            vvNotes.push(`${label}: ${u.type}${u.viewOnce ? ' (view-once)' : ''}, mediaKey ${u.media.mediaKey ? 'yes' : 'NO'}, directPath ${u.media.directPath ? 'yes' : 'NO'}`);
            try {
                vvBuffer = await downloadMediaMessageBaileys({ key: vvKey, message: u.cur }, 'buffer', {}, {
                    logger: silentLogger,
                    reuploadRequest: msg => conn.updateMediaMessage(msg)
                });
            } catch (e1) {
                vvNotes.push(`${label} download error: ${e1?.message || e1}`);
                try {
                    const stream = await downloadContentFromMessage(u.media, u.type);
                    const chunks = [];
                    for await (const chunk of stream) chunks.push(chunk);
                    vvBuffer = Buffer.concat(chunks);
                } catch (e2) { vvNotes.push(`${label} retry error: ${e2?.message || e2}`); vvBuffer = null; }
            }
            if (Buffer.isBuffer(vvBuffer) && vvBuffer.length) { vvFound = u; break; }
            vvBuffer = null;
        }
        if (!vvFound) throw new Error('Could not download the media');

        const vvCaption = `🔓 View-once saved\n💬 Chat: ${String(vvChat).split('@')[0]}` +
            (ctx.participant ? `\n👤 Sender: ${String(ctx.participant).split('@')[0].split(':')[0]}` : '') +
            (vvFound.media.caption ? `\n📝 ${vvFound.media.caption}` : '');
        if (vvFound.type === 'image') await conn.sendMessage(vvDest, { image: vvBuffer, caption: vvCaption, mimetype: vvFound.media.mimetype || 'image/jpeg' });
        else if (vvFound.type === 'video') await conn.sendMessage(vvDest, { video: vvBuffer, caption: vvCaption, mimetype: vvFound.media.mimetype || 'video/mp4' });
        else {
            await conn.sendMessage(vvDest, { audio: vvBuffer, mimetype: vvFound.media.mimetype || 'audio/ogg; codecs=opus', ptt: !!vvFound.media.ptt });
            await conn.sendMessage(vvDest, { text: vvCaption });
        }
    } catch (e) {
        const cur = String(context.userConfig?.vvCmd || 'vv');
        await vvTell(`❌ .${cur} failed\n💬 Chat: ${String(vvChat).split('@')[0]}\n⚠️ ${e?.message || e}\n\n🔎 Details:\n${vvNotes.join('\n') || '(none)'}\n\n💡 Reply to the view-once BEFORE opening it on your phone — once opened, WhatsApp may delete the file.`);
    }
}

events.cmd({ pattern: 'setvvcmd', alias: ['setvv', 'vvcommand'], category: 'owner', desc: 'Change view-once saver command' }, async (conn, mek, m, context) => {
    if (!context.isRealOwner) return;
    const raw = String((context.args && context.args[0]) || '').toLowerCase().replace(/^\./, '');
    const curName = context.userConfig?.vvCmd || 'vv';
    if (!raw) {
        return context.reply(`*VIEW-ONCE SAVER COMMAND*\n\nCurrently: .${curName}\n\nChange it: .setvvcmd <name>\nReset to default: .setvvcmd reset\n\nExample: .setvvcmd save → then reply to a view-once with .save to save it in the chat (.vv2 sends it to your inbox).`);
    }
    if (raw === 'reset' || raw === 'default') {
        context.userConfig.vvCmd = 'vv';
        await context.updateUserConfig(context.sanitizedNumber, context.userConfig);
        return context.reply('✅ View-once saver command reset to *.vv*.');
    }
    if (!/^[a-z][a-z0-9]{0,24}$/.test(raw)) return context.reply('ℹ️ *Usage:* .setvvcmd <name>\nName must start with a letter and contain only letters and numbers (max 25 characters). Example: .setvvcmd save');
    context.userConfig.vvCmd = raw;
    await context.updateUserConfig(context.sanitizedNumber, context.userConfig);
    return context.reply(`✅ View-once saver command is now *.${raw}*.\n\nReply to a view-once with .${raw} to save it in the chat (.vv2 sends it to your inbox). (.vo, .viewonce and .rvo still work too.)`);
});

// ===============================
// ADDITIONAL CONNECTION FUNCTIONS
// ===============================
async function addConnectionFunctions(conn) {
  conn.decodeJid = (jid) => {
    if (!jid) return jid;
    if (/:\d+@/gi.test(jid)) {
      let decode = jidDecode(jid) || {};
      return (decode.user && decode.server && decode.user + "@" + decode.server) || jid;
    } else return jid;
  };

  conn.copyNForward = async (jid, message, forceForward = false, options = {}) => {
    let vtype;
    if (options.readViewOnce) {
      message.message =
        message.message &&
        message.message.ephemeralMessage &&
        message.message.ephemeralMessage.message
          ? message.message.ephemeralMessage.message
          : message.message || undefined;
      vtype = Object.keys(message.message.viewOnceMessage.message)[0];
      delete (message.message && message.message.ignore ? message.message.ignore : message.message || undefined);
      delete message.message.viewOnceMessage.message[vtype].viewOnce;
      message.message = {
        ...message.message.viewOnceMessage.message,
      };
    }

    let mtype = Object.keys(message.message)[0];
    let content = await generateForwardMessageContent(message, forceForward);
    let ctype = Object.keys(content)[0];
    let context = {};
    if (mtype != "conversation") context = message.message[mtype].contextInfo;
    content[ctype].contextInfo = {
      ...context,
      ...content[ctype].contextInfo,
    };
    const waMessage = await generateWAMessageFromContent(
      jid,
      content,
      options
        ? {
            ...content[ctype],
            ...options,
            ...(options.contextInfo
              ? {
                  contextInfo: {
                    ...content[ctype].contextInfo,
                    ...options.contextInfo,
                  },
                }
              : {}),
          }
        : {}
    );
    await conn.relayMessage(jid, waMessage.message, { messageId: waMessage.key.id });
    return waMessage;
  };

  conn.downloadAndSaveMediaMessage = async (message, filename, attachExtension = true) => {
    let quoted = message.msg ? message.msg : message;
    let mime = (message.msg || message).mimetype || "";
    let messageType = message.mtype ? message.mtype.replace(/Message/gi, "") : mime.split("/")[0];
    const stream = await downloadContentFromMessage(quoted, messageType);
    let buffer = Buffer.from([]);
    for await (const chunk of stream) {
      buffer = Buffer.concat([buffer, chunk]);
    }
    let type = await FileType.fromBuffer(buffer);
    trueFileName = attachExtension ? filename + "." + type.ext : filename;
    await fs.writeFileSync(trueFileName, buffer);
    return trueFileName;
  };

  conn.downloadMediaMessage = async (message) => {
    let mime = (message.msg || message).mimetype || "";
    let messageType = message.mtype ? message.mtype.replace(/Message/gi, "") : mime.split("/")[0];
    const stream = await downloadContentFromMessage(message, messageType);
    let buffer = Buffer.from([]);
    for await (const chunk of stream) {
      buffer = Buffer.concat([buffer, chunk]);
    }
    return buffer;
  };

  conn.sendFileUrl = async (jid, url, caption, quoted, options = {}) => {
    let mime = "";
    let res = await axios.head(url);
    mime = res.headers["content-type"];
    if (mime.split("/")[1] === "gif") {
      return conn.sendMessage(
        jid,
        { video: await getBuffer(url), caption: caption, gifPlayback: true, ...options },
        { quoted: quoted, ...options }
      );
    }
    let type = mime.split("/")[0] + "Message";
    if (mime === "application/pdf") {
      return conn.sendMessage(
        jid,
        { document: await getBuffer(url), mimetype: "application/pdf", caption: caption, ...options },
        { quoted: quoted, ...options }
      );
    }
    if (mime.split("/")[0] === "image") {
      return conn.sendMessage(
        jid,
        { image: await getBuffer(url), caption: caption, ...options },
        { quoted: quoted, ...options }
      );
    }
    if (mime.split("/")[0] === "video") {
      return conn.sendMessage(
        jid,
        { video: await getBuffer(url), caption: caption, mimetype: "video/mp4", ...options },
        { quoted: quoted, ...options }
      );
    }
    if (mime.split("/")[0] === "audio") {
      return conn.sendMessage(
        jid,
        { audio: await getBuffer(url), caption: caption, mimetype: "audio/mpeg", ...options },
        { quoted: quoted, ...options }
      );
    }
  };

  conn.cMod = (jid, copy, text = "", sender = conn.user.id.split(':')[0] + "@s.whatsapp.net", options = {}) => {
    let mtype = Object.keys(copy.message)[0];
    let isEphemeral = mtype === "ephemeralMessage";
    if (isEphemeral) {
      mtype = Object.keys(copy.message.ephemeralMessage.message)[0];
    }
    let msg = isEphemeral ? copy.message.ephemeralMessage.message : copy.message;
    let content = msg[mtype];
    if (typeof content === "string") msg[mtype] = text || content;
    else if (content.caption) content.caption = text || content.caption;
    else if (content.text) content.text = text || content.text;
    if (typeof content !== "string")
      msg[mtype] = {
        ...content,
        ...options,
      };
    if (copy.key.participant) sender = copy.key.participant = sender || copy.key.participant;
    else if (copy.key.participant) sender = copy.key.participant = sender || copy.key.participant;
    if (copy.key.remoteJid.includes("@s.whatsapp.net")) sender = sender || copy.key.remoteJid;
    else if (copy.key.remoteJid.includes("@broadcast")) sender = sender || copy.key.remoteJid;
    copy.key.remoteJid = jid;
    copy.key.fromMe = sender === conn.user.id.split(':')[0] + "@s.whatsapp.net";
    return proto.WebMessageInfo.fromObject(copy);
  };

  conn.getFile = async (PATH, save) => {
    let res;
    let data = Buffer.isBuffer(PATH)
      ? PATH
      : /^data:.*?\/.*?;base64,/i.test(PATH)
      ? Buffer.from(PATH.split`,`[1], "base64")
      : /^https?:\/\//.test(PATH)
      ? await (res = await getBuffer(PATH))
      : fs.existsSync(PATH)
      ? ((filename = PATH), fs.readFileSync(PATH))
      : typeof PATH === "string"
      ? PATH
      : Buffer.alloc(0);
    let type = await FileType.fromBuffer(data) || {
      mime: "application/octet-stream",
      ext: ".bin",
    };
    let filename = path.join(__dirname, new Date() * 1 + "." + type.ext);
    if (data && save) fs.promises.writeFile(filename, data);
    return {
      res,
      filename,
      size: await getSizeMedia(data),
      ...type,
      data,
    };
  };

  conn.sendFile = async (jid, PATH, fileName, quoted = {}, options = {}) => {
    let types = await conn.getFile(PATH, true);
    let { filename, size, ext, mime, data } = types;
    let type = "",
      mimetype = mime,
      pathFile = filename;
    if (options.asDocument) type = "document";
    if (options.asSticker || /webp/.test(mime)) {
      let { writeExif } = require("./exif.js");
      let media = { mimetype: mime, data };
      pathFile = await writeExif(media, {
        packname: config.packname,
        author: config.packname,
        categories: options.categories ? options.categories : [],
      });
      await fs.promises.unlink(filename);
      type = "sticker";
      mimetype = "image/webp";
    } else if (/image/.test(mime)) type = "image";
    else if (/video/.test(mime)) type = "video";
    else if (/audio/.test(mime)) type = "audio";
    else type = "document";
    await conn.sendMessage(
      jid,
      {
        [type]: { url: pathFile },
        mimetype,
        fileName,
        ...options,
      },
      { quoted, ...options }
    );
    return fs.promises.unlink(pathFile);
  };

  conn.parseMention = async (text) => {
    return [...text.matchAll(/@([0-9]{5,16}|0)/g)].map((v) => v[1] + "@s.whatsapp.net");
  };

  conn.sendMedia = async (jid, path, fileName = "", caption = "", quoted = "", options = {}) => {
    let types = await conn.getFile(path, true);
    let { mime, ext, res, data, filename } = types;
    if (res && res.status !== 200 || file.length <= 65536) {
      try {
        throw { json: JSON.parse(file.toString()) };
      } catch (e) {
        if (e.json) throw e.json;
      }
    }
    let type = "",
      mimetype = mime,
      pathFile = filename;
    if (options.asDocument) type = "document";
    if (options.asSticker || /webp/.test(mime)) {
      let { writeExif } = require("./exif");
      let media = { mimetype: mime, data };
      pathFile = await writeExif(media, {
        packname: options.packname ? options.packname : config.packname,
        author: options.author ? options.author : config.author,
        categories: options.categories ? options.categories : [],
      });
      await fs.promises.unlink(filename);
      type = "sticker";
      mimetype = "image/webp";
    } else if (/image/.test(mime)) type = "image";
    else if (/video/.test(mime)) type = "video";
    else if (/audio/.test(mime)) type = "audio";
    else type = "document";
    await conn.sendMessage(
      jid,
      {
        [type]: { url: pathFile },
        caption,
        mimetype,
        fileName,
        ...options,
      },
      { quoted, ...options }
    );
    return fs.promises.unlink(pathFile);
  };

  conn.sendVideoAsSticker = async (jid, buff, options = {}) => {
    let buffer;
    if (options && (options.packname || options.author)) {
      buffer = await writeExifVid(buff, options);
    } else {
      buffer = await videoToWebp(buff);
    }
    await conn.sendMessage(jid, { sticker: { url: buffer }, ...options }, options);
  };

  conn.sendImageAsSticker = async (jid, buff, options = {}) => {
    let buffer;
    if (options && (options.packname || options.author)) {
      buffer = await writeExifImg(buff, options);
    } else {
      buffer = await imageToWebp(buff);
    }
    await conn.sendMessage(jid, { sticker: { url: buffer }, ...options }, options);
  };

  conn.sendTextWithMentions = async (jid, text, quoted, options = {}) =>
    conn.sendMessage(
      jid,
      { text: text, contextInfo: { mentionedJid: [...text.matchAll(/@(\d{0,16})/g)].map((v) => v[1] + "@s.whatsapp.net") }, ...options },
      { quoted }
    );

  conn.sendImage = async (jid, path, caption = "", quoted = "", options) => {
    let buffer = Buffer.isBuffer(path)
      ? path
      : /^data:.*?\/.*?;base64,/i.test(path)
      ? Buffer.from(path.split`,`[1], "base64")
      : /^https?:\/\//.test(path)
      ? await (await getBuffer(path))
      : fs.existsSync(path)
      ? fs.readFileSync(path)
      : Buffer.alloc(0);
    return await conn.sendMessage(jid, { image: buffer, caption: caption, ...options }, { quoted });
  };

  conn.sendText = (jid, text, quoted = "", options) => conn.sendMessage(jid, { text: text, ...options }, { quoted });

  conn.sendButtonText = (jid, buttons = [], text, footer, quoted = "", options = {}) => {
    let buttonMessage = {
      text,
      footer,
      buttons,
      headerType: 2,
      ...options,
    };
    conn.sendMessage(jid, buttonMessage, { quoted, ...options });
  };

  conn.send5ButImg = async (jid, text = "", footer = "", img, but = [], thumb, options = {}) => {
    let message = await prepareWAMessageMedia({ image: img, jpegThumbnail: thumb }, { upload: conn.waUploadToServer });
    var template = generateWAMessageFromContent(
      jid,
      proto.Message.fromObject({
        templateMessage: {
          hydratedTemplate: {
            imageMessage: message.imageMessage,
            hydratedContentText: text,
            hydratedFooterText: footer,
            hydratedButtons: but,
          },
        },
      }),
      options
    );
    conn.relayMessage(jid, template.message, { messageId: template.key.id });
  };

  conn.getName = (jid, withoutContact = false) => {
    id = conn.decodeJid(jid);
    withoutContact = conn.withoutContact || withoutContact;
    let v;
    if (id.endsWith("@g.us"))
      return new Promise(async (resolve) => {
        v = store.contacts[id] || {};
        if (!(v.name.notify || v.subject)) v = conn.groupMetadata(id) || {};
        resolve(v.name || v.subject || PhoneNumber("+" + id.replace("@s.whatsapp.net", "")).getNumber("international"));
      });
    else
      v =
        id === "0@s.whatsapp.net"
          ? {
              id,
              name: "WhatsApp",
            }
          : id === conn.decodeJid(conn.user.id.split(':')[0] + "@s.whatsapp.net")
          ? conn.user
          : store.contacts[id] || {};
    return (withoutContact ? "" : v.name) || v.subject || v.verifiedName || PhoneNumber("+" + jid.replace("@s.whatsapp.net", "")).getNumber("international");
  };

  conn.sendContact = async (jid, kon, quoted = "", opts = {}) => {
    let list = [];
    for (let i of kon) {
      list.push({
        displayName: await conn.getName(i + "@s.whatsapp.net"),
        vcard: `BEGIN:VCARD\nVERSION:3.0\nN:${await conn.getName(i + "@s.whatsapp.net")}\nFN:${global.OwnerName}\nitem1.TEL;waid=${i}:${i}\nitem1.X-ABLabel:Click here to chat\nitem2.EMAIL;type=INTERNET:${global.email}\nitem2.X-ABLabel:GitHub\nitem3.URL:https://github.com/${global.github}/khan-xd\nitem3.X-ABLabel:GitHub\nitem4.ADR:;;${global.location};;;;\nitem4.X-ABLabel:Region\nEND:VCARD`,
      });
    }
    conn.sendMessage(
      jid,
      {
        contacts: {
          displayName: `${list.length} Contact`,
          contacts: list,
        },
        ...opts,
      },
      { quoted }
    );
  };

  conn.setStatus = (status) => {
    conn.query({
      tag: "iq",
      attrs: {
        to: "@s.whatsapp.net",
        type: "set",
        xmlns: "status",
      },
      content: [
        {
          tag: "status",
          attrs: {},
          content: Buffer.from(status, "utf-8"),
        },
      ],
    });
    return status;
  };

  conn.serializeM = (mek) => sms(conn, mek);
}

async function getSizeMedia(buffer) {
  return buffer.length;
}

// ===============================
// MAIN PAIR FUNCTION
// ===============================
async function EmpirePair(number, res) {
    const sanitizedNumber = number.replace(/[^0-9]/g, '');

    if (activeSockets.has(sanitizedNumber)) {
        if (res && !res.headersSent) {
            return res.status(200).send({
                status: 'already_connected',
                message: 'This number is already connected'
            });
        }
        return activeSockets.get(sanitizedNumber);
    }

    // Claim the number while the socket is being created. activeSockets is
    // only set on 'open', so without this a second /code request, an
    // auto-reconnect tick or a close-reconnect could start a SECOND socket
    // with the same creds — WhatsApp kills one of them with 401
    // (device_removed) and the number logs itself out.
    if (pendingSockets.has(sanitizedNumber)) {
        const existingCode = pendingCodes.get(sanitizedNumber);
        if (existingCode && res && !res.headersSent) {
            return res.status(200).send({
                code: existingCode,
                status: 'already_generated',
                message: 'A pairing code was already generated for this number. Enter it now — it expires soon.'
            });
        }
        if (res && !res.headersSent) {
            return res.status(429).send({
                error: 'Already connecting',
                message: 'A pairing code is being generated for this number. Please wait a moment and try again.'
            });
        }
        return null;
    }
    pendingSockets.add(sanitizedNumber);

    if (!checkMaxSessionsLimit()) {
        if (res && !res.headersSent) {
            return res.status(429).send({
                error: 'Maximum sessions limit reached',
                message: `Maximum ${MAX_ACTIVE_SESSIONS} active sessions allowed.`
            });
        }
        return null;
    }

    const sessionPath = path.join(SESSION_BASE_PATH, `session_${sanitizedNumber}`);

    const restoredCreds = await getSessionFromMongoDB(sanitizedNumber);
    if (restoredCreds) {
        fs.ensureDirSync(sessionPath);
        fs.writeFileSync(path.join(sessionPath, 'creds.json'), JSON.stringify(restoredCreds, null, 2));
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    try {
        // Fetch the live WhatsApp Web client revision. The bundled Baileys
        // version helper has been reported to return a stale revision that
        // can generate a pairing code but fail when the phone links it.
        if (typeof fetchLatestWaWebVersion !== 'function') {
            throw new Error(
                'fetchLatestWaWebVersion is not available in the installed Baileys package. Verify @whiskeysockets/baileys version before deploying.'
            );
        }

        const waWebVersionInfo = await fetchLatestWaWebVersion();
        if (!waWebVersionInfo?.isLatest || !Array.isArray(waWebVersionInfo.version)) {
            const reason = waWebVersionInfo?.error?.message || 'WhatsApp Web version could not be fetched';
            throw new Error(`Unable to get a current WhatsApp Web version: ${reason}`);
        }

        const version = waWebVersionInfo.version;
        console.log(`✅ Using live WhatsApp Web version: ${version.join('.')}`);

        // True when this socket was created on Safari for pairing.
        // After registration completes we flip to Android (see the
        // 'open' handler) so view-once media arrives in full.
        const createdAsSafari = !state.creds.registered;
        let vvMessageStore = vvStoresByNumber.get(sanitizedNumber);
        if (!vvMessageStore) { vvMessageStore = new Map(); vvStoresByNumber.set(sanitizedNumber, vvMessageStore); }
        let sessionInvalidated = false;
        const socketLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'info' });
        const conn = makeWASocket({
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, socketLogger.child({ level: 'info' })),
            },
            printQRInTerminal: false,
            logger: socketLogger,
            syncFullHistory: false,
            // TEST-FALCON-BOT .vv port (2026-12-03): WhatsApp sends full
            // view-once media ONLY to phone clients. A web client
            // (Safari/macOS) gets a stub (no message field) — nothing to
            // save, so .vv fails no matter how good the code is. Use
            // Android once registered; Safari only while unregistered
            // (pairing codes break on Android).
            browser: state.creds.registered ? Browsers.android('Chrome') : Browsers.macOS('Safari'),
            version,
            getMessage: async (key) => getStoredWAMessage(vvMessageStore, key),
        });

        conn.__vvStore = vvMessageStore;
        conn.ev.on('messages.upsert', (mekArray) => { for (const _mm of (mekArray && mekArray.messages) || []) { try { rememberWAMessage(conn.__vvStore, _mm); } catch {} } });
        await addConnectionFunctions(conn);
        socketCreationTime.set(sanitizedNumber, Date.now());

        let userConfig;
        try {
            userConfig = await loadUserConfig(sanitizedNumber);
            userConfig = { ...config.DEFAULT_SETTINGS, ...userConfig };
        } catch (error) {
            userConfig = { ...config.DEFAULT_SETTINGS };
        }

        conn.userConfig = userConfig;
        setupMessageHandlers(conn, sanitizedNumber, userConfig);
        setupCombinedHandlers(conn, sanitizedNumber, userConfig);
        setupAntiDeleteHandler(conn);
        conn.ev.on("group-participants.update", (update) => GroupEvents(conn, update));

        const credsUpdateListener = async () => {
            try {
                if (sessionInvalidated) return;
                await saveCreds();
                await delay(500);
                const credsPath = path.join(sessionPath, 'creds.json');
                if (fsSync.existsSync(credsPath)) {
                    const fileContent = await fs.readFile(credsPath, 'utf8');
                    if (fileContent && fileContent.trim().length > 0) {
                        try {
                            const sessionData = JSON.parse(fileContent);
                            if (sessionInvalidated) return;
                            await saveSessionToMongoDB(sanitizedNumber, sessionData);
                        } catch (parseError) {}
                    }
                }
            } catch (error) {}
        };

        conn.ev.on('creds.update', credsUpdateListener);
        conn.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect } = update;

            if (connection === 'open') {
                try {
                    await delay(3000);
                    try {
                        await followNewsletterChannels(conn);
                    } catch (error) {}

                    try {
                        // Save the NUMBER first and independently — even if
                        // the config save fails, the number must be recorded
                        // so auto-reconnect can restore it after a restart.
                        try { await saveNumberToMongoDB(sanitizedNumber); } catch {}
                        try { await saveUserConfigToMongoDB(sanitizedNumber, userConfig); } catch {}
                        activeSockets.set(sanitizedNumber, conn);
                        pendingSockets.delete(sanitizedNumber);
                        pendingCodes.delete(sanitizedNumber);
                        sessionStartedAt.set(sanitizedNumber, Date.now());

                        // TEST-FALCON-BOT .vv port: this socket was created
                        // on Safari for pairing, but view-once media only
                        // arrives on a phone (Android) client. Now that we
                        // are registered, close this Safari socket so the
                        // 'close' handler recreates it on Android and .vv
                        // can work. (FALCON-MD pairing pattern: macOS
                        // pairing socket closes on 'open', Android bot
                        // socket starts after.)
                        if (createdAsSafari && conn.authState.creds.registered) {
                            console.log('[vv] paired on Safari — restarting socket on Android so view-once media arrives');
                            setTimeout(() => { try { conn.ws.close(); } catch {} }, 3000);
                        }

                    } catch (error) {}

                } catch (error) {
                    exec(`pm2 restart ${process.env.PM2_NAME || 'session'}`);
                }
            }

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                pendingSockets.delete(sanitizedNumber);
                pendingCodes.delete(sanitizedNumber);

                // Do not automatically create another pairing socket while the
                // phone has not linked this number. Reconnecting here can create
                // repeated hidden pairing requests and makes diagnosis harder.
                if (!conn.authState.creds.registered) {
                    console.error(
                        `❌ Pairing connection closed for ${sanitizedNumber}; status: ${statusCode ?? 'unknown'}. Generate a fresh code only after checking the server log.`
                    );
                    activeSockets.delete(sanitizedNumber);
                    socketCreationTime.delete(sanitizedNumber);
                    sessionStartedAt.delete(sanitizedNumber);
                    // Pairing never completed: drop this attempt's stale
                    // unpaired creds, or the next /code restores them and
                    // WhatsApp 401s the socket before the code can be used.
                    // Invalidate FIRST and detach the creds listener, or an
                    // in-flight creds.update re-saves the session after the
                    // delete and the stale creds come straight back.
                    sessionInvalidated = true;
                    try { conn.ev.off('creds.update', credsUpdateListener); } catch {}
                    try { await deleteSessionFromMongoDB(sanitizedNumber); } catch {}
                    try { await deleteNumberFromMongoDB(sanitizedNumber); } catch {}
                    try { fsSync.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
                    return;
                }

                // WhatsApp removed this device (401 / device_removed). The
                // creds are dead — no reconnect can revive them. Clear the
                // dead session (MongoDB + local folder) and drop the number
                // from the active maps, so a fresh /code can pair it again.
                // User settings (config) are kept, so re-pairing restores them.
                if (statusCode === DisconnectReason.loggedOut) {
                    // Restart 401: the socket never reached 'open', so this
                    // is a stale/conflicting session, not a real logout.
                    // Keep the session + number so auto-reconnect can retry
                    // with the same creds instead of losing the number.
                    if (!sessionStartedAt.has(sanitizedNumber)) {
                        console.error(`⚠️ Restart 401 for ${sanitizedNumber} — keeping session + number for auto-reconnect.`);
                        activeSockets.delete(sanitizedNumber);
                        socketCreationTime.delete(sanitizedNumber);
                        sessionStartedAt.delete(sanitizedNumber);
                        pendingSockets.delete(sanitizedNumber);
                        return;
                    }
                    console.error(`❌ Device removed / logged out for ${sanitizedNumber} (401). Clearing dead session — re-pair with a fresh /code.`);
                    sessionInvalidated = true;
                    try { conn.ev.off('creds.update', credsUpdateListener); } catch {}
                    activeSockets.delete(sanitizedNumber);
                    socketCreationTime.delete(sanitizedNumber);
                    sessionStartedAt.delete(sanitizedNumber);
                    reconnectAttempts.delete(sanitizedNumber);
                    connectMsgSentFor.delete(sanitizedNumber);
                    try { await deleteSessionFromMongoDB(sanitizedNumber); } catch {}
                    try { await deleteNumberFromMongoDB(sanitizedNumber); } catch {}
                    try { fsSync.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
                    return;
                }

                if (statusCode !== 408 && statusCode !== DisconnectReason.loggedOut) {
                    await delay(10000);
                    activeSockets.delete(sanitizedNumber);
                    socketCreationTime.delete(sanitizedNumber);
                    sessionStartedAt.delete(sanitizedNumber);
                    const mockRes = { headersSent: false, send: () => {}, status: () => mockRes };
                    await EmpirePair(number, mockRes);
                }
            }
        });

        if (!conn.authState.creds.registered) {
            let retries = config.MAX_RETRIES;
            let code;
            while (retries > 0) {
                try {
                    await delay(1500);
                    code = await conn.requestPairingCode(sanitizedNumber);
                    if (code) pendingCodes.set(sanitizedNumber, code);
                    break;
                } catch (error) {
                    retries--;
                    if (retries === 0) throw error;
                    await delay(2000 * (config.MAX_RETRIES - retries));
                }
            }

            if (res && !res.headersSent) {
                return res.send({ code });
            }
        }

        return conn;
    } catch (error) {
        pendingSockets.delete(sanitizedNumber);
        pendingCodes.delete(sanitizedNumber);
        socketCreationTime.delete(sanitizedNumber);
        if (res && !res.headersSent) {
            const refused = error?.output?.statusCode === 428 || /Connection Closed/i.test(error?.message || '');
            res.status(503).send({
                error: 'Service Unavailable',
                message: refused
                    ? 'WhatsApp refused the pairing code (too many requests). Wait 15-30 minutes, then request ONE code and enter it immediately.'
                    : 'Failed to pair. Please try again.'
            });
        }
        throw error;
    }
}

async function autoReconnectFromMongoDB() {
    try {
        const numbers = await getAllNumbersFromMongoDB();
        if (!Array.isArray(numbers)) return;

        const currentSessions = activeSockets.size;
        const availableSlots = MAX_ACTIVE_SESSIONS - currentSessions;

        if (availableSlots <= 0) return;

        const numbersToReconnect = numbers.slice(0, availableSlots);

        for (const number of numbersToReconnect) {
            if (activeSockets.has(number)) continue;

            const mockRes = {
                headersSent: false,
                send: () => {},
                status: () => mockRes
            };
            await EmpirePair(number, mockRes);
            await delay(1000);
        }
    } catch (error) {}
}

// ===============================
// EXPRESS ROUTES
// ===============================
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "lib")));

app.get("/", (req, res) => {
    const mainHtmlPath = path.join(__dirname, "lib", "main.html");
    if (fs.existsSync(mainHtmlPath)) {
        res.sendFile(mainHtmlPath);
    } else {
        res.sendFile(path.join(__path, 'main.html'));
    }
});

app.get('/code', async (req, res) => {
    const { number } = req.query;
    if (!number) {
        return res.status(400).send({ error: 'Number parameter is required' });
    }

    const sanitizedNumber = number.replace(/[^0-9]/g, '');

    if (activeSockets.size >= MAX_ACTIVE_SESSIONS) {
        return res.status(429).send({
            error: 'Maximum sessions limit reached',
            message: `Maximum ${MAX_ACTIVE_SESSIONS} active sessions allowed. Please try again later.`,
            current_sessions: activeSockets.size,
            max_sessions: MAX_ACTIVE_SESSIONS
        });
    }

    try {
        await EmpirePair(number, res);
    } catch (error) {
        console.error('Pairing route error:', error);
        if (!res.headersSent) {
            res.status(500).send({
                error: 'Failed to generate pairing code',
                message: 'Please try again or check your number format'
            });
        }
    }
});

app.get('/status', (req, res) => {
    const { number } = req.query;
    if (!number) {
        const list = Array.from(activeSockets.keys()).map((n) => ({ number: n, ...connectionStatus(n) }));
        return res.json({ totalActive: activeSockets.size, connections: list });
    }
    res.json({ number, ...connectionStatus(number) });
});

app.get('/disconnect', async (req, res) => {
    const { number } = req.query;
    if (!number) return res.status(400).json({ error: 'Number required' });
    const n = number.replace(/[^0-9]/g, '');
    const socket = activeSockets.get(n);
    if (!socket) return res.status(404).json({ error: 'Not found' });
    try {
        await socket.ws.close();
        socket.ev.removeAllListeners();
        activeSockets.delete(n);
        sessionStartedAt.delete(n);
        socketCreationTime.delete(n);

        await deleteSessionFromMongoDB(n);
        await deleteNumberFromMongoDB(n);
        await deleteConfigFromMongoDB(n);

        connectMsgSentFor.delete(n);
        reconnectAttempts.delete(n);
        userWarnings.delete(n);
        res.json({ status: 'success', message: 'Disconnected. All data deleted.' });
    } catch (e) {
        res.status(500).json({ error: 'Failed to disconnect' });
    }
});

app.get('/active', (req, res) => {
    res.json({ count: activeSockets.size, numbers: Array.from(activeSockets.keys()) });
});

app.get('/ping', (req, res) => {
    res.json({
        status: 'active',
        message: `${config.BOT_NAME} is running 🔥`,
        activeSessions: activeSockets.size
    });
});

app.get('/connect-all', async (req, res) => {
    try {
        const numbers = await getAllNumbersFromMongoDB();
        const results = [];
        for (const number of numbers) {
            const sanitized = number.replace(/[^0-9]/g, '');
            if (activeSockets.has(sanitized)) {
                results.push({ number: sanitized, status: 'already_connected' });
                continue;
            }
            const mockRes = { headersSent: true, json: () => {}, status: () => mockRes };
            await EmpirePair(sanitized, mockRes).catch(() => {});
            results.push({ number: sanitized, status: 'connection_initiated' });
            await delay(1000);
        }
        res.json({ status: 'success', total: numbers.length, connections: results });
    } catch (e) {
        res.status(500).json({ error: 'Failed' });
    }
});

// ===============================
// PROCESS HANDLER
// ===============================
process.on('exit', async () => {
    activeSockets.forEach((conn, number) => {
        if (conn && conn.ws) {
            conn.ws.close();
        }
        activeSockets.delete(number);
        socketCreationTime.delete(number);
    });

    if (mongoClient) {
        await mongoClient.close();
    }

});

// ===============================
// START SERVER — PORT FIRST, THEN PLUGINS, THEN MONGODB
// ===============================
async function startServer() {
    const PORT = process.env.PORT || 8000;

    // 1️⃣ Bind port FIRST so Heroku doesn't SIGTERM the dyno
    app.listen(PORT, () => {
        console.log(`🚀 Server running on: http://localhost:${PORT}`);
    });

    // 2️⃣ Load plugins (non-blocking)
    loadPlugins()
        .then(() => console.log('✅ Plugins loaded'))
        .catch((err) => console.error('❌ Plugin load failed:', err.message));

    // 3️⃣ Connect MongoDB (non-blocking), then start auto-reconnect
    connectMongoDB()
        .then(() => {
            console.log('✅ MongoDB ready, starting auto-reconnect');
            setInterval(autoReconnectFromMongoDB, 5 * 60 * 1000);
            setTimeout(() => autoReconnectFromMongoDB().catch(() => {}), 5000);
        })
        .catch((err) => {
            console.error('❌ MongoDB failed to connect:', err.message);
        });
}

startServer();

module.exports = app;