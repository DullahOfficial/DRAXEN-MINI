// lib/newsletters.js
// ᴅʀᴀxᴇɴ-ᴍɪɴɪ — newsletter channel JIDs

const newsletterJids = [
    "120363402252728845@newsletter",
    "120363418906972955@newsletter"
];

const FollowChannelJids = [
    "120363402252728845@newsletter",
    "120363418906972955@newsletter"
];

const channelLink = "https://whatsapp.com/channel/0029VbBFf4nEgGfS6bViYQ1O";

let settings = {
    newsletterJids: [...newsletterJids],
    FollowChannelJids: [...FollowChannelJids],
    channelLink
};

function loadSettings() {
    return settings;
}

function saveSettings(newSettings) {
    if (!newSettings || typeof newSettings !== 'object') return false;
    settings = { ...settings, ...newSettings };
    return true;
}

module.exports = {
    newsletterJids,
    FollowChannelJids,
    channelLink,
    loadSettings,
    saveSettings
};
