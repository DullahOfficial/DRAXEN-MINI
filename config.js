// okay

require('dotenv').config();

const config = {
    // MongoDB Configuration (only this is from process.env)
    MONGODB_URL: process.env.MONGODB_URL || '',
    
    // Fixed Database Name
    DB_NAME: process.env.DB_NAME || 'jawadmd-x0',
    
    // Collections Configuration
    COLLECTIONS: {
        SESSIONS: 'whatsapp_sessions',
        NUMBERS: 'active_numbers',
        CONFIGS: 'bot_configs'
    },
    
    // Bot Configuration
    AUTO_VIEW_STATUS: 'true',
    AUTO_RECORDING: 'true',
    AUTO_REACT: 'false',
    AUTO_TYPING: 'false',
    ALWAYS_ONLINE: 'false',
    VERSION: '3.0.0 Bᴇᴛᴀ',
    DESCRIPTION: '*© POWERED BY ᴅʀᴀxᴇɴ-ᴍɪɴɪ*',
    ANTI_DELETE_PATH: 'inbox',
    ANTI_DELETE: 'false',
    ANTI_EDIT_PATH: 'inbox',
    ANTI_EDIT: 'false',
    STICKER_NAME: 'ᴅʀᴀxᴇɴ-ᴍɪɴɪ',
    ANTI_LINK: 'true',
    WELCOME: 'false',
    GOODBYE: 'false',
    WELCOME_MESSAGE: '*_@user joined the group, welcome! 🎉_*',
    GOODBYE_MESSAGE: '*_@user has left the group, we will miss them! 👋_*',
    ADMIN_ACTION: 'false',
    MODE: 'public',
    PREFIX: '.',
    ANTI_CALL: 'false',
    REJECT_MSG: '*Call Rejected Automatically 📵*',
    READ_MESSAGE: 'false',
    AUTO_STATUS_SEEN: 'true',
    OWNER_REACT: 'false',
    OWNER_EMOJIS: ['❤️', '🔥', '👑', '⭐', '💎'],
    REACT_EMOJIS: ['😂', '❤️', '🔥', '👏', '😮', '😢', '🤣', '👍', '🎉', '🤔', '🙏', '😍', '😊', '🥰', '💕', '🤩', '✨', '😎', '🥳', '🙌'],
    
    // Bot Identity
    BOT_NAME: 'ᴅʀᴀxᴇɴ-ᴍɪɴɪ',
    OWNER_NAME: 'ᴅᴜʟʟᴀʜ xᴍᴅ',
    OWNER_NUMBER: '255716945971',
    DEV: '255716945971',
    IK_IMAGE_PATH: './lib/bot.png',
    BOT_IMAGE: 'https://i.ibb.co/Wv7Wdpdq/dc952b9e29cb.jpg',
    
    
    // System Configuration
    MAX_RETRIES: 3,
    OTP_EXPIRY: 300000,
    BANNED: [],
    MENTION_REPLY: 'false',  // Added MENTION_REPLY config
    
    // Updated SUDO with new numbers (removed all old ones)
    SUDO: [
    "255716945971@s.whatsapp.net",
    "923300005253@s.whatsapp.net"
],
    
    // Default Settings Template
    DEFAULT_SETTINGS: {
        // Status & View Settings
        AUTO_VIEW_STATUS: 'true',
        AUTO_STATUS_SEEN: 'true',
        READ_MESSAGE: 'false',
        
        // Auto Actions
        AUTO_RECORDING: 'false',
        AUTO_REACT: 'false',
        AUTO_TYPING: 'false',
        ALWAYS_ONLINE: 'false',
        OWNER_REACT: 'false',
        
        // Anti Features
        ANTIVIEWONCE_CHAT: 'false',
        ANTIVIEWONCE_DM: 'false',
        ANTIVIEWONCE_GROUP: 'false',
        ANTI_DELETE: 'false',
        ANTI_DELETE_PATH: 'inbox',
        ANTI_EDIT: 'false',
        ANTI_EDIT_PATH: 'inbox',
        ANTI_CALL: 'false',
        ANTI_LINK: 'true',
        
        // Group Events
        WELCOME: 'false',
        GOODBYE: 'false',
        ADMIN_ACTION: 'false',
        
        // Message Templates
        WELCOME_MESSAGE: '*_@user joined the group, welcome! 🎉_*',
        GOODBYE_MESSAGE: '*_@user has left the group, we will miss them! 👋_*',
        REJECT_MSG: '*Call Rejected Automatically 📵*',
        
        // Bot Identity
        VERSION: '2.0.0 Bᴇᴛᴀ',
        OWNER_NAME: 'ᴅᴜʟʟᴀʜ xᴍᴅ',
        OWNER_NUMBER: '255716945971',
        DEV: '255716945971',
        DESCRIPTION: '*© POWERED BY ᴅʀᴀxᴇɴ-ᴍɪɴɪ*',
        STICKER_NAME: 'ᴅʀᴀxᴇɴ-ᴍɪɴɪ',
        MODE: 'public',
        PREFIX: '.',
        BOT_NAME: 'ᴅʀᴀxᴇɴ-ᴍɪɴɪ',
        BOT_IMAGE: 'https://i.ibb.co/Wv7Wdpdq/dc952b9e29cb.jpg',
        
        REACT_EMOJIS: ['😂', '❤️', '🔥', '👏', '😮', '😢', '🤣', '👍', '🎉', '🤔', '🙏', '😍', '😊', '🥰', '💕', '🤩', '✨', '😎', '🥳', '🙌'],
        OWNER_EMOJIS: ['❤️', '🔥', '👑', '⭐', '💎'],
        
        // MENTION_REPLY in default settings
        MENTION_REPLY: 'false',
        
        // Lists (only new sudo numbers)
        BANNED: [],
        SUDO: [
    "255716945971@s.whatsapp.net",
    "923300005253@s.whatsapp.net"
]
    }
};

module.exports = config;
