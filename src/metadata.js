// ==UserScript==
// @name            Twitch Continuity
// @namespace       local.twitch.continuity
// @description     Improves Twitch live playback continuity with verified backup selection, adaptive quality recovery, and local diagnostics.
// @version         __TC_VERSION__
// @author          reikatze
// @homepageURL     https://github.com/reikatze/twitch-continuity
// @supportURL      https://github.com/reikatze/twitch-continuity/discussions
// @icon            https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/icon.png
// @match           https://www.twitch.tv/*
// @match           https://player.twitch.tv/*
// @license         Custom
// @updateURL       https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js
// @downloadURL     https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js
// @run-at          document-start
// @inject-into     page
// @sandbox         raw
// @grant           none
// @noframes
// @attribution     Original project (https://github.com/reikatze/twitch-continuity)
// ==/UserScript==
// All stream selection, recovery and diagnostics implemented independently.
