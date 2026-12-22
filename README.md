# Twitch Continuity

A browser userscript designed to improve continuity of Twitch live playback through verified backup stream selection, adaptive quality recovery, and local playback diagnostics.

Twitch Continuity works alongside Twitch's existing player rather than replacing it with a separate video player. It aims to keep the stream progressing, preserve compatible playback quality where possible, and recover from interruptions without unnecessary player resets.

**[Install Twitch Continuity](https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js)** — opens the latest userscript for installation in a compatible user script manager.

> [!NOTE]
> Twitch Continuity is an independent project, not affiliated with Twitch. Results depend on stream availability, network conditions, browser behavior, and changes to Twitch's player. Uninterrupted playback is a goal, not a guarantee.

## Features

- Automatic detection of continuity events and playback stalls.
- Verified same-quality and lower-resolution backup selection.
- Player-managed quality selection on compatible multi-rendition routes.
- Recovery from stalled playback, stale playlists, and unavailable backups.
- Support for foreground and background playback, with and without Picture-in-Picture (PiP).
- Configurable quiet fallback when a suitable backup is unavailable.
- Adaptive protection against unnecessary requests after access denials or rate limits.
- Movable, resizable, minimizable overlay with live playback information and diagnostic counters.
- RAM-only diagnostic recording, adjustable logging detail, and JSON export.

## Resource footprint

Twitch Continuity is designed to reuse Twitch's existing player, avoid redundant work, and keep diagnostics bounded. The following examples come from two previous live-playback diagnostic exports with default settings (Adaptive logging). Both sessions included two detected continuity events and a successful worker-counter flush.

| Metric | 64-minute session (v1.0.0) | 10-minute session (v1.0.1) |
| --- | ---: | ---: |
| Estimated average script CPU (single-core equivalent) | 0.06% | 0.12% |
| Total sampled script processing time | 2.27 s | 0.73 s |
| RAM-only retained diagnostic log (approx. serialized size) | 2.57 MB | 1.04 MB |
| Tracked additional network payload (session total) | 30.08 MB | 9.97 MB |
| Tracked additional network payload (normalized per hour) | 28.17 MB/h | 58.57 MB/h |
| Additional response-size coverage (by response count) | 100% | 98.21% |

**How these figures were calculated:** CPU is the script's instrumented synchronous work divided by total session time (3,843 s and 613 s), not browser-process CPU usage. The log figures estimate the serialized size of retained diagnostic entries at export, not the total in-memory JavaScript heap or browser RAM. Additional network payload combines tracked continuity request-body and response sizes; most of these response sizes were estimates (392 of 410 and 161 of 168 responses, respectively). Three additional response sizes were unavailable in the shorter session. Network totals exclude unknown sizes, protocol overhead, normal video traffic, and other traffic not captured by the counters. Hourly figures are the observed session totals normalized by session length, not guaranteed future usage. MB means 1,000,000 bytes.

These are illustrative historical samples, not controlled measurements of v1.0.4 or guaranteed limits. Actual CPU, RAM, and network usage vary with browser, logging mode, playback duration, stream conditions, and recovery activity. A full browser-memory and network comparison against native playback has not yet been measured.

## Installation

### Requirements

- A desktop browser with support for user scripts, such as a current Chromium-based browser or Firefox.
- A compatible user script manager capable of injecting scripts into the page context at `document-start`.

Compatibility can vary by browser and user script manager. Picture-in-Picture support depends on the browser.

### Install the userscript

1. Install a user script manager from your browser's official extension store.
2. Open the [userscript on the main branch](https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js) or download it directly from the repository. If you have a ZIP archive, extract it first.
3. Locate the Twitch Continuity `.user.js` file.
4. Import the `.user.js` file into your user script manager. If the manager does not support importing local files, create a new user script, replace its default contents with the complete contents of the downloaded file, and save it.
5. Ensure the script is enabled and that the manager is permitted to run on Twitch. The script is configured to match:
   - `https://www.twitch.tv/*`
   - `https://player.twitch.tv/*`
6. Open or reload a Twitch live stream. The **Twitch Continuity** overlay should appear automatically on the first run.

If a `.user.js` file is available directly in the repository, opening its **Raw** view may also trigger the user script manager's installation prompt.

Do not enable multiple versions of Twitch Continuity at the same time.

### Update or uninstall

To update, let your user script manager check the configured update URL, or replace the installed script with the newer file from the main branch, then reload the Twitch tab. Verify the new version in the overlay. Your saved options and overlay preferences normally persist between updates on the same Twitch origin.

To temporarily disable the script, turn it off in your user script manager and reload Twitch. To uninstall, remove it from the manager. Saved preferences in Twitch's local site storage may remain after uninstallation.

## Getting started

The overlay is visible by default and remembers your visibility preference. On first use, it shows a shortcut hint until you hide the overlay for the first time.

| Action | Control |
| --- | --- |
| Show or hide the overlay | `Alt + Shift + B` |
| Restore audio manually | `Alt + Shift + U` |
| Export the diagnostic log | `Alt + Shift + L` or **Export** |
| Mark a playback issue in the log | **Mark issue** |
| Move the overlay | Drag the header |
| Resize the overlay | Drag either bottom corner |
| Minimize or expand the overlay | Header minimize/expand button |
| Restore overlay size and position | Header **Reset** button |

Hiding or minimizing the overlay does not disable the continuity engine. Overlay layout and visibility are remembered where browser site storage is available.

The overlay contains six independently collapsible sections:

| Section | Information |
| --- | --- |
| **Currently playing** | Playback status, active resolution, audio state, backup routing, and playback confirmations. |
| **Continuity information** | Detected events, quiet fallback duration, endpoint activity, marked segments, and recovery information. Event counts are estimates. |
| **Codec information** | Source codec, available backup codec catalog, and token metadata counters. |
| **Search priority** | Preferred and rotating backup sources, search order, and recent verification results. |
| **Performance counters** | Estimated script processing time, observed network usage, request counts, and efficiency counters. |
| **Configurable options** | Playback preferences, logging detail, settings reset, and event-log clearing. |

## Configurable options

Expand **Configurable options** in the overlay to change settings using dropdown menus. The default configuration is the recommended starting point.

| Option | Default | Available values | Description |
| --- | --- | --- | --- |
| Minimum fallback resolution | 144p | Original quality only, 144p, 160p, 360p, 480p, 720p | The minimum permitted height for lower-resolution fallback candidates. Higher values preserve a stronger quality floor but may reduce the number of usable backups. Original quality only disables lower-resolution fallback. This does not force Twitch's native player to a fixed resolution. |
| Independent backup | On | On / Off | Allows the script to route Twitch's existing player to an independently verified backup source when appropriate. Turning it off disables independent player routing, not every continuity feature. |
| Quiet fallback | On | On / Off | Temporarily mutes playback and hides the inline video during a recognized continuity event when replacement is unavailable. In PiP, the video remains visible and only audio is muted. The script restores inline visibility when the event ends and attempts to restore the original audio when audible playback is permitted. Clean playback can continue muted while waiting for permission. |
| Endpoint protection | On | On / Off | Intercepts fetch requests to one specific continuity-related Twitch endpoint, returning an empty successful response locally instead of sending the matching request. It does not indiscriminately block Twitch API traffic. Disable it and reload if endpoint-related functionality is affected. |
| Strict marked segments | Off | On / Off | Experimental mode that marks explicitly identified media segments as HLS gaps and rejects requests for those segments. Enable only if needed for testing; it can cause buffering, stalls, or skipped playback. |
| Automatic recovery | On | On / Off | Enables automatic recovery actions for eligible playback problems, including stalled playback, startup issues, and certain stagnant routes. |
| Adaptive request protection | On | On / Off | Applies scoped cooldowns to script-generated requests after rate limits or authorization/access denials. Respects available retry timing and reduces repeated requests. It may delay backup searches while a cooldown is active. |
| Logging detail | Adaptive | Minimal, Adaptive, Verbose | Controls the amount of playback diagnostic information retained. See the logging modes below. |

### Applying settings

- Playback option changes are saved locally but take effect after reloading the Twitch page. Use **Apply & reload**.
- **Logging detail** takes effect immediately without requiring a reload.
- **Reset options to defaults** restores all configurable options to their default values. Reload to apply any changed playback settings.
- The **Reset** button in the overlay header restores size and position only; it does not reset playback options.

Request rejection diagnostics remain enabled in every logging mode, even when adaptive request protection is disabled. Repeated identical diagnostic events may be summarized or deduplicated.

## How it works

Twitch delivers live video using HTTP Live Streaming (HLS). HLS uses playlists to describe available stream qualities and the media segments required for playback. Twitch Continuity observes relevant playlist requests in the page and eligible player workers.

The basic playback flow is:

1. **Monitor the native stream.** The script inspects relevant HLS playlists, detects continuity markers, and checks whether the current media timeline is progressing.
2. **Search for compatible backups.** When an interruption is detected or anticipated, it checks alternative stream sources and prioritizes candidates that are compatible with the current codec and quality.
3. **Verify before switching.** Candidates are checked for freshness, continuity markers, timeline compatibility, and supported media formats. Where possible, the script prefers retaining the existing player and stream path rather than triggering an unnecessary reset.
4. **Maintain playback.** A verified backup can be used through playlist substitution or independent routing. When multiple compatible renditions are available, the script preserves a usable rendition catalog so Twitch's player can manage quality. If needed, it can temporarily use a lower-resolution verified candidate.
5. **Recover and return.** The script monitors the playback clock, buffering, and other playback evidence. As conditions allow, it rechecks available sources, upgrades quality, or returns to the native stream. If no suitable backup is available, quiet fallback can reduce the disruption while recovery continues.

In addition to routing, the script can intercept the specific endpoint described in **Endpoint protection**, or skip explicitly marked media segments if **Strict marked segments** is enabled. These are separate configurable behaviors.

The script uses caching, bounded search activity, request sharing, cancellation of obsolete work, and adaptive diagnostic sampling to limit unnecessary overhead. It sends additional playback-token and HLS requests when it needs to verify alternative sources; it is not a passive playback monitor.

## Background playback and Picture-in-Picture

Twitch Continuity distinguishes all four playback contexts:

| Context | Behavior |
| --- | --- |
| Foreground, without PiP | Normal playback monitoring, recovery, and optional quiet fallback. |
| Foreground, with PiP | Playback remains visible in the PiP window; quiet fallback is audio-only. |
| Background, without PiP | Monitoring and recovery continue when the browser permits; unnecessary resets and visual checks may be deferred. |
| Background, with PiP | The script attempts to maintain progressing PiP playback and recover when needed, while using context-aware playback confirmation and recovery policies. |

Quality selection and recovery are not guaranteed to behave identically in every context. Browsers can throttle or freeze background tabs, and Twitch's own adaptive quality behavior may select lower resolutions. Some optional route transitions may be delayed until playback is healthy or the tab becomes active. The script cannot override all browser-imposed scheduling or media restrictions. If an interruption starts during preserved background playback, returning to a progressing foreground player without PiP allows bounded optional verification of the current rendition catalog. If no clean native rendition is verified, independent sources can be checked in rotating, rate-limited rounds. A fresh compatible candidate must pass the existing reset-time verification; otherwise the current player keeps progressing. Optional searches stop when playback is paused, the context changes, or the clean tail has been verified.

## Diagnostics and performance

### Logging modes

| Mode | Description |
| --- | --- |
| Minimal | Collects essential playback and recovery events and request rejection diagnostics, while reducing routine detail. |
| Adaptive (default) | Reduces repetitive steady-playback logging and increases diagnostic detail when continuity events, searches, or recovery occur. |
| Verbose | Retains the most detailed available diagnostic information for troubleshooting and development. |

The overlay shows the current retained event count and approximate log size in KB. The event log is bounded to limit memory growth, with separate retention for important events. Diagnostic recording pauses during intentional playback pauses and resumes when playback resumes; the engine may perform necessary playback bookkeeping while recording is paused.

Audio restoration diagnostics include `audio-restore-deferred`, `audio-restore-completed`, `audio-restore-cancelled`, and `audio-restore-blocked`. These distinguish clean visible playback waiting for browser audio permission from an active quiet shield. If an apparently permitted unmute synchronously pauses a previously playing video, the script makes one muted resume attempt and waits for an explicit audio restoration request rather than retrying the unmute.

Rejected auxiliary and GraphQL fetches are recorded as `request` diagnostics by broad endpoint category and failure class. Repeated identical categories are rate-limited; raw error messages, request bodies, headers, and signed URLs are not included. Original fetch rejection behavior is preserved without retries, simulated successes, or suppression of Twitch's own promise errors.

Logs are held in RAM and are not automatically uploaded. Export before refreshing or closing the tab if you want to retain the session. **Clear event log** clears retained events while keeping session summaries.

The performance section reports instrumented, estimated script processing time rather than actual browser process CPU utilization. Network totals represent observed or estimated response payload sizes, not exact total network-interface traffic. The performance section identifies the percentage of responses with available sizes, including estimates; these percentages describe response counts, not byte volume. Unknown sizes are excluded from byte totals, so the totals cannot establish actual bandwidth overhead.

Playback diagnostics distinguish a player restart that resumes clock/frame progression (even during quiet fallback) from verified viewing recovery, which requires verified, unsuppressed playback. Both outcomes have separate observation timeouts. Continuity event summaries separately count optional pass-recovery rounds, catalog verification outcomes and independent check outcomes under `passRecovery`. A verified clean-tail release is recorded as restored viewing while the event remains active until the native playlist itself clears; later reengagement of quiet fallback is also recorded.

### Report a playback issue

1. Reproduce the issue, ideally with **Adaptive** or **Verbose** logging.
2. Click **Mark issue** when you notice the problem, if possible.
3. Click **Export** or press `Alt + Shift + L` before reloading the page.
4. Review the exported JSON file and attach it to a GitHub issue if you are comfortable sharing it.

Please include:

- Twitch Continuity version.
- Browser and user script manager.
- Whether playback was in the foreground or background, and whether PiP was active.
- Selected Twitch quality (Auto or a fixed resolution).
- Relevant changes from the default configurable options.
- What happened and what restored playback, if anything.
- Whether the issue also occurs with the script disabled.

Diagnostic exports are designed to omit raw access tokens, signatures, credentials, full request URLs, and channel names, using filtered information and anonymous channel aliases instead. Always review the file before sharing it publicly. Do not attach unredacted browser network captures or authorization headers.

## Troubleshooting

**The overlay does not appear.** Check that the script and user script manager are enabled, that the manager has permission to run on Twitch, and that the page was reloaded after installation. Press `Alt + Shift + B` in case the overlay was previously hidden.

**Playback buffers or freezes.** Keep strict marked segments disabled. Try a lower minimum fallback resolution, leave automatic recovery enabled, and export a diagnostic log if the problem persists. Compare behavior with the script disabled to help separate stream or network conditions from script-related issues.

**Quality is lower than expected.** Twitch's player may select a lower rendition based on available bandwidth, background-tab policy, or the verified backup catalog. Review the active resolution and codec information. Raising the minimum fallback resolution limits lower-resolution backup selection but does not guarantee higher native playback quality.

**Playback freezes in background PiP.** Return to the Twitch tab if needed to resume playback, then export a diagnostic log before refreshing. Include the playback context and whether activating the tab resolved the issue.

**Audio remains muted.** If the browser has not yet permitted audible autoplay, Twitch Continuity releases the visual shield without forcing an unmute that could pause the player. Interact with the Twitch page or press `Alt + Shift + U` to request audio restoration explicitly. The script does not automatically resume a deliberately paused video. If necessary, disable Quiet fallback and apply the change by reloading.

**The player reports access or rate-limit errors.** Keep adaptive request protection enabled, allow its cooldowns to complete, and avoid repeated refreshes. If necessary, test with endpoint protection disabled and reload.

## Acknowledgments

Automated regression tests cover playback routing, recovery, options, diagnostics, and related functionality.

The source contains references and attribution to prior technical work by pixeltris and Brave; the continuity selection, recovery, and diagnostics are independently implemented. See the userscript's source comments for the original references.

This project is not endorsed by or affiliated with Twitch. Review Twitch's applicable terms and your browser's user script permissions before use.
