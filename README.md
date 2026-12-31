<p align="center">
  <img src="./icon.png" alt="Twitch Continuity project icon" width="128" height="128">
</p>

<h1 align="center">Twitch Continuity</h1>

<p align="center">
  A lightweight userscript for more resilient Twitch live playback.
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js"><strong>Install userscript</strong></a>
</p>

<p align="center">
  <a href="#installation">Installation</a>
  · <a href="#getting-started">Getting started</a>
  · <a href="#configurable-options">Settings</a>
  · <a href="#how-it-works">How it works</a>
  · <a href="#diagnostics-and-performance">Diagnostics</a>
  · <a href="#resource-footprint">Performance</a>
  · <a href="#troubleshooting">Troubleshooting</a>
  · <a href="#development-and-validation">Development</a>
</p>

---

Twitch Continuity works alongside Twitch's existing player rather than replacing it with a separate video player. It aims to keep the stream progressing through verified backup selection, adaptive quality recovery, and playback diagnostics, while limiting unnecessary player resets and resource usage.

> [!NOTE]
> Twitch Continuity is an independent project, not affiliated with Twitch. Results depend on stream availability, network conditions, browser behavior, and changes to Twitch's player.

## Features

| Capability | What it does |
| --- | --- |
| **Verified playback recovery** | Detects continuity events, stalls, stale playlists, and unavailable backups. Checks compatible same-quality and lower-resolution alternatives before switching. |
| **Quality awareness** | Preserves a usable rendition catalog where supported, allowing Twitch's player to manage quality. |
| **Context-aware playback** | Supports foreground and background playback, with and without Picture-in-Picture (PiP). Configurable quiet fallback reduces disruption when a suitable alternative is unavailable. |
| **Conservative request handling** | Uses bounded searches and adaptive request protection to reduce redundant requests after access denials or rate limits. |
| **Customizable diagnostics** | Movable, resizable, minimizable overlay with configurable background, border color, opacity, project URL visibility, and working LEDs; local, RAM-only event recording; adjustable logging detail; JSON export. |

The script uses the native Twitch player and does not require a separate playback service.

## Installation

### Requirements

- A desktop browser, such as a current Chromium-based browser or Firefox.
- A compatible user script manager capable of injecting scripts into the page context at `document-start`.

Compatibility can vary by browser and user script manager. Picture-in-Picture support depends on the browser.

### Quick install

1. Install a user script manager from your browser's official extension store.
2. Open the **[latest published userscript](https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js)** and confirm installation in your manager.
3. Enable the script, allow it to run on Twitch, and open or reload a live stream.
4. The **Twitch Continuity** overlay should appear automatically on first use. If it is hidden, press <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd>.

> [!TIP]
> Enable only one version of Twitch Continuity at a time. The version displayed in the overlay identifies the script you are actually running.

<details>
<summary>Manual installation and supported page addresses</summary>

If the installation link does not trigger your manager's installation prompt, download the `.user.js` file directly from the repository. If you downloaded a ZIP archive, extract it first. Import the complete file into your manager, or create a new user script and replace its default contents with the complete downloaded script.

The userscript is configured to match:

- `https://www.twitch.tv/*`
- `https://player.twitch.tv/*`

Make sure your script manager permits it to run on these addresses.

</details>

### Update or uninstall

To update, let your user script manager check its configured update URL, or replace the installed script with the newer published file from the main branch, then reload Twitch. Verify the new version in the overlay. When a newer published userscript is available, an **Update available** link appears below the project URL and opens the installable userscript directly. The check requests only the distribution header where supported, no more than once every four hours per Twitch origin across tabs and reloads. The update link is independent of the Show project URL setting. Checks run while the overlay is visible in a foreground tab. If storage or cross-tab locking is unavailable, network checks are skipped; failed requests also observe the four-hour interval. Saved options and overlay preferences normally persist between updates on the same Twitch origin.

To temporarily disable the script, turn it off in your user script manager and reload Twitch. To uninstall, remove it from the manager. Saved preferences in Twitch's local site storage may remain after uninstallation.

## Getting started

The overlay is visible by default and remembers your visibility preference. On first use, it shows a shortcut hint until you hide the overlay for the first time.

Fetch interception is limited to HTTP(S) destinations under `twitch.tv` and `ttvnw.net`. Other destinations go directly to native fetch without continuity processing, counters, or logging; their redirects are not inspected.

### Keyboard shortcuts and overlay controls

| Action | Control |
| --- | --- |
| Show or hide the overlay | <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd> |
| Restore audio manually | <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> |
| Export the diagnostic log | <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd> or **Export** |
| Mark a playback issue in the log | **Mark issue** |
| Clear the retained event log | **Clear event log** (next to **Mark issue**) |
| Move the overlay | Drag the header |
| Resize the overlay | Drag either bottom corner (invisible resize targets) |
| Minimize or expand the overlay | Header minimize/expand button |
| Restore overlay size and position | Header **Reset Position** button |
| Exclude or re-enable the current channel | Heart button beside **Reset Position** |

Hiding or minimizing the overlay does not disable the continuity engine. The heart is gray when continuity is enabled and filled with the configured border color when the channel is excluded. Channel exceptions are saved locally per Twitch origin and take effect after an automatic page reload. Excluded channels run only the lightweight exception controls, without foreground emulation, with no continuity fetch or worker interception, playback monitors, or diagnostic recording. Navigating between excluded and enabled channels also reloads the page. Overlay layout, visibility, and appearance preferences are remembered where browser site storage is available.

### What the overlay shows

The overlay contains six independently collapsible sections:

| Section | Information |
| --- | --- |
| **Currently playing** | Playback status, active resolution, audio state, backup routing, and playback confirmations. |
| **Continuity information** | Detected events, quiet fallback duration, endpoint activity, marked segments, and recovery information. Event counts are estimates. |
| **Codec information** | Source codec, available backup codec catalog, and token metadata counters. |
| **Search priority** | Preferred and rotating backup sources, search order, and recent verification results. |
| **Performance counters** | Estimated script processing time, observed network usage, request counts, and efficiency counters. |
| **Configurable options** | Playback preferences, logging detail, and overlay appearance. |

## Configurable options

Expand **Configurable options** in the overlay to change playback, logging, and appearance settings. The defaults are the recommended starting point.

> [!IMPORTANT]
> Keep **Strict marked segments** disabled for ordinary playback. This experimental mode can cause buffering, stalls, or skipped playback.

| Option | Default | Available values | Description |
| --- | --- | --- | --- |
| Minimum fallback resolution | 144p | Original quality only, 144p, 160p, 360p, 480p, 720p | The minimum permitted height for lower-resolution fallback candidates. Higher values preserve a stronger quality floor but may reduce the number of usable backups. Original quality only disables lower-resolution fallback. This does not force Twitch's native player to a fixed resolution. |
| Independent backup | On | On / Off | Allows the script to route Twitch's existing player to an independently verified backup source when appropriate. Turning it off skips independent source discovery and warming as well as routing; native playlist inspection and other enabled continuity settings remain active. |
| Persistent reserve sessions | On | On / Off | Keeps independent anonymous playlist sessions ready for compatible timeline transitions. Requires independent backup and is not used with strict marked segments. Reload to apply. |
| Reserve sessions | Two | One / Two | Number of independently maintained reserve contexts. |
| Reserve refresh interval | 30 seconds | 30 / 60 seconds | Eligible native playlist activity triggers periodic reserve checks; no independent polling timer. |
| Quiet fallback | On | On / Off | Temporarily mutes playback and hides the inline video during a recognized continuity event when replacement is unavailable. In PiP, the video remains visible and only audio is muted. The script restores inline visibility when the event ends and attempts to restore the original audio when audible playback is permitted. Clean playback can continue muted while waiting for permission. |
| Endpoint protection | On | On / Off | Intercepts fetch requests to one specific continuity-related Twitch endpoint, returning an empty successful response locally instead of sending the matching request. It does not indiscriminately block Twitch API traffic. Disable it and reload if endpoint-related functionality is affected. |
| Strict marked segments | Off | On / Off | Experimental mode that marks explicitly identified media segments as HLS gaps and rejects requests for those segments. Enable only if needed for testing; it can cause buffering, stalls, or skipped playback. |
| Foreground emulation | On | On / Off | Presents foreground visibility to Twitch while retaining genuine visibility for continuity recovery. Reload to apply. Does not override browser scheduling or freezing. |
| Automatic recovery | On | On / Off | Enables automatic recovery actions for eligible playback problems, including stalled playback, startup issues, and certain stagnant routes. |
| Adaptive request protection | On | On / Off | Applies scoped cooldowns to script-generated requests after rate limits or authorization/access denials. Respects available retry timing and reduces repeated requests. It may delay backup searches while a cooldown is active. |
| Logging detail | Adaptive | Minimal, Adaptive, Verbose | Controls the amount of playback diagnostic information retained. See the logging modes below. |
| Background color | `#18181b` | Color picker | Sets the overlay background; text colors adapt to the selected color. |
| Background opacity | 76% | 0–100% | Changes only the background transparency, not the text or interactive controls. |
| Border color | `#9147ff` | Color picker | Sets the overlay border and the base color used by working LEDs. |
| Show project URL | On | On / Off | Shows or hides the left-aligned project URL without affecting resizing. |
| Working LEDs | On | On / Off | Small brighter dots travel around the border during quiet fallback or active backup searches; stationary dots are used when reduced motion is requested or the motion path is unsupported. |

### Applying settings

- Playback option changes are saved locally but take effect after reloading the Twitch page. Use **Apply & reload**.
- **Logging detail** and all overlay appearance settings take effect immediately without requiring a reload. Appearance is previewed while adjusting the controls and saved locally on change.
- **Reset playback & logging** restores playback and logging defaults. Reload to apply any changed playback settings.
- **Reset appearance** restores the original background and border colors, 76% opacity, project URL visibility, and working LEDs without changing playback options or the overlay layout.
- **Reset Position** restores the default size and position and expands the overlay; it does not reset playback options or appearance.

Request rejection diagnostics remain enabled in every logging mode, even when adaptive request protection is disabled. Repeated identical diagnostic events may be summarized or deduplicated.

## How it works

Twitch delivers live video using HTTP Live Streaming (HLS). HLS uses playlists to describe available stream qualities and the media segments required for playback. Twitch Continuity observes relevant playlist requests in the page and eligible player workers.

### Playback flow

1. **Monitor the native stream.** The script inspects relevant HLS playlists, detects continuity markers, and checks whether the current media timeline is progressing.
2. **Search for compatible backups.** When an interruption is detected or anticipated, it checks alternative stream sources and prioritizes candidates that are compatible with the current codec and quality.
3. **Verify before switching.** Candidates are checked for freshness, continuity markers, timeline compatibility, and supported media formats. Where possible, the script prefers retaining the existing player and stream path rather than triggering an unnecessary reset.
4. **Maintain playback.** A verified backup can be used through independent routing. When multiple compatible renditions are available, the script preserves a usable rendition catalog so Twitch's player can manage quality. If needed, it can temporarily use a lower-resolution verified candidate.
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

Quality selection and recovery are not guaranteed to behave identically in every context. Browsers can throttle or freeze background tabs, and Twitch's own adaptive quality behavior may select lower resolutions. Some optional route transitions may be delayed until playback is healthy or the tab becomes active. The script cannot override all browser-imposed scheduling or media restrictions.

If an interruption starts during preserved background playback, returning to a progressing foreground player without PiP allows bounded optional verification of the current rendition catalog. If no clean native rendition is verified, independent sources can be checked in rotating, rate-limited rounds.

A fresh compatible candidate must pass the existing reset-time verification; otherwise the current player keeps progressing. Optional searches stop when playback is paused, the context changes, or the clean tail has been verified.

## Diagnostics and performance

### Logging modes

| Mode | Description |
| --- | --- |
| Minimal | Collects essential playback and recovery events and request rejection diagnostics, while reducing routine detail. |
| Adaptive (default) | Reduces repetitive steady-playback logging and increases diagnostic detail when continuity events, searches, or recovery occur. |
| Verbose | Retains the most detailed available diagnostic information for troubleshooting and development. |

The overlay shows the current retained event count and approximate log size in KB. The event log is bounded to limit memory growth, with separate retention for important events. Diagnostic recording pauses during intentional playback pauses and resumes when playback resumes; the engine may perform necessary playback bookkeeping while recording is paused.

> [!IMPORTANT]
> Logs are held in RAM and are not automatically uploaded. Export before refreshing or closing the tab if you want to retain the session. **Clear event log** clears retained events while keeping session summaries.

The performance section reports instrumented, estimated script processing time rather than actual browser process CPU utilization. Network totals represent observed or estimated response payload sizes, not exact total network-interface traffic. The performance section identifies the percentage of responses with available sizes, including estimates; these percentages describe response counts, not byte volume. Unknown sizes are excluded from byte totals, so the totals cannot establish actual bandwidth overhead.

<details>
<summary>Detailed diagnostic event reference</summary>

Audio restoration diagnostics include `audio-restore-deferred`, `audio-restore-completed`, `audio-restore-cancelled`, and `audio-restore-blocked`. These distinguish clean visible playback waiting for browser audio permission from an active quiet shield. If an apparently permitted unmute synchronously pauses a previously playing video, the script makes one muted resume attempt and waits for an explicit audio restoration request rather than retrying the unmute.

Rejected auxiliary and GraphQL fetches are recorded as `request` diagnostics by broad endpoint category and failure class. Repeated identical categories are rate-limited; raw error messages, request bodies, headers, and signed URLs are not included. Original fetch rejection behavior is preserved without retries, simulated successes, or suppression of Twitch's own promise errors.

Playback diagnostics distinguish a player restart that resumes clock/frame progression (even during quiet fallback) from verified viewing recovery, which requires verified, unsuppressed playback. Both outcomes have separate observation timeouts. Continuity event summaries separately count optional pass-recovery rounds, catalog verification outcomes and independent check outcomes under `passRecovery`. A verified clean-tail release is recorded as restored viewing while the event remains active until the native playlist itself clears; later reengagement of quiet fallback is also recorded.

</details>

### Report a playback issue

1. Reproduce the issue, ideally with **Adaptive** or **Verbose** logging.
2. Click **Mark issue** when you notice the problem, if possible.
3. Click **Export** or press <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd> before reloading the page.
4. Review the exported JSON file and attach it to a [GitHub issue](https://github.com/reikatze/twitch-continuity/issues) if you are comfortable sharing it.

Please include:

- Twitch Continuity version.
- Browser and user script manager.
- Whether playback was in the foreground or background, and whether PiP was active.
- Selected Twitch quality (Auto or a fixed resolution).
- Relevant changes from the default configurable options.
- What happened and what restored playback, if anything.
- Whether the issue also occurs with the script disabled.

Diagnostic exports are designed to omit raw access tokens, signatures, credentials, full request URLs, and channel names, using filtered information and anonymous channel aliases instead. Always review the file before sharing it publicly. Do not attach unredacted browser network captures or authorization headers.

## Resource footprint

Twitch Continuity is designed to reuse Twitch's existing player, avoid redundant work, and keep diagnostics bounded. These historical measurements are from two live-playback diagnostic exports using default settings (Adaptive logging). Both sessions included two detected continuity events and a successful worker-counter flush.

| Metric | 64-minute session (v1.0.0) | 10-minute session (v1.0.1) |
| --- | ---: | ---: |
| Estimated average script CPU (single-core equivalent) | 0.06% | 0.12% |
| Total sampled script processing time | 2.27 s | 0.73 s |
| RAM-only retained diagnostic log (approx. serialized size) | 2.57 MB | 1.04 MB |
| Tracked additional network payload (session total) | 30.08 MB | 9.97 MB |
| Tracked additional network payload (normalized per hour) | 28.17 MB/h | 58.57 MB/h |
| Additional response-size coverage (by response count) | 100% | 98.21% |

These are illustrative historical samples, not controlled measurements of the current release or guaranteed limits. Actual CPU, RAM, and network usage vary with browser, logging mode, playback duration, stream conditions, and recovery activity. A full browser-memory and network comparison against native playback has not yet been measured.

CPU is estimated script processing, log size is approximate serialized diagnostic data (not total RAM), and network figures represent tracked additional payloads rather than total connection traffic.

<details>
<summary>Measurement methodology and limitations</summary>

**How these figures were calculated:** CPU is the script's instrumented synchronous work divided by total session time (3,843 s and 613 s), not browser-process CPU usage. The log figures estimate the serialized size of retained diagnostic entries at export, not the total in-memory JavaScript heap or browser RAM. Additional network payload combines tracked continuity request-body and response sizes; most of these response sizes were estimates (392 of 410 and 161 of 168 responses, respectively). Three additional response sizes were unavailable in the shorter session. Network totals exclude unknown sizes, protocol overhead, normal video traffic, and other traffic not captured by the counters. Hourly figures are the observed session totals normalized by session length, not guaranteed future usage. MB means 1,000,000 bytes.

</details>

## Troubleshooting

Try the relevant steps below before exporting a diagnostic log.

<details>
<summary><strong>The overlay does not appear</strong></summary>

Check that the script and user script manager are enabled, that the manager has permission to run on Twitch, and that the page was reloaded after installation. Press <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd> in case the overlay was previously hidden.

</details>

<details>
<summary><strong>Playback buffers or freezes</strong></summary>

Keep strict marked segments disabled. Try a lower minimum fallback resolution, leave automatic recovery enabled, and export a diagnostic log if the problem persists. Compare behavior with the script disabled to help separate stream or network conditions from script-related issues.

</details>

<details>
<summary><strong>Quality is lower than expected</strong></summary>

Twitch's player may select a lower rendition based on available bandwidth, background-tab policy, or the verified backup catalog. Review the active resolution and codec information. Raising the minimum fallback resolution limits lower-resolution backup selection but does not guarantee higher native playback quality.

</details>

<details>
<summary><strong>Playback freezes in background PiP</strong></summary>

Return to the Twitch tab if needed to resume playback, then export a diagnostic log before refreshing. Include the playback context and whether activating the tab resolved the issue.

</details>

<details>
<summary><strong>Audio remains muted</strong></summary>

If the browser has not yet permitted audible autoplay, Twitch Continuity releases the visual shield without forcing an unmute that could pause the player. Interact with the Twitch page or press <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> to request audio restoration explicitly. The script does not automatically resume a deliberately paused video. If necessary, disable Quiet fallback and apply the change by reloading.

</details>

<details>
<summary><strong>The player reports access or rate-limit errors</strong></summary>

Keep adaptive request protection enabled, allow its cooldowns to complete, and avoid repeated refreshes. If necessary, test with endpoint protection disabled and reload.

</details>

### Search efficiency

Initial discovery and urgent recovery begin concurrent source probes as soon as their catalogs are available, with a bounded two media requests per source. After repeated full searches where every tested candidate contains continuity markers, reduced rounds sample up to two renditions from each primary source rather than exhaust every rendition. A full sweep is still performed periodically, and changes in native marker coverage or unexpected candidate results restore full search priority. During sustained searches, backup masters refresh selectively within an age and expiration bound; every candidate still requires fresh media verification.

Rapid loss of a backup, including during startup, triggers additional standby verification within the existing recovery deadline. After a failed backup returns successfully to the native player, a different freshly verified source can shorten the normal 12-second recovery cooldown to three seconds when foreground playback remains suppressed and restart safeguards permit it. This accelerated attempt is limited to once per channel within 30 seconds. While a candidate is retained, repeated discovery sweeps pause until verification succeeds, fails, or expires. Adaptive logging retains definitive candidate results and sweep summaries instead of repeating transient probe progress. Debug exports distinguish initial background wait, discovery, cooldown, routing, rendering, verified viewing, individual backup attempts, and startup losses.

### Foreground recovery from an interrupted route

If a retained source becomes marked while the player is preserved in the background, foreground playback rechecks existing catalog renditions and standbys first. If those are exhausted, independent backup discovery and native verification run concurrently. Only one eligible result may request a player reset. The original native reference is retained across independent backup changes.

The first independent recovery of an existing backup opens all four primary source pools, with at most two media checks per pool and a shared 1250 ms verification budget. Subsequent independent acquisitions are limited to one round per 12 seconds; they rotate two sources and return to all primary sources at least every 24 seconds when eligible. Existing catalog and standby checks reduce after three fully marked completed rounds, with rotating coverage and a normal-sized round approximately every 12 seconds. Definitive source results update retry ordering once per completed search round; incomplete or deferred checks do not penalize a source. Confirmed source loss is attributed once per loss episode. Direct independent recovery prefers the learned reliability of candidates with equivalent quality and media edges within two seconds of the freshest candidate.

While the preserved route is suppressed, an advancing clean native playlist may be up to eight seconds behind its live edge, provided the candidate remains within 12 seconds of the current clock. Healthy playback keeps the stricter two-second comparison. Foreground, fresh-timeline, codec, marker, and reset-time verification requirements remain in effect; background, PiP, paused playback and a verified clean tail do not authorize these recovery resets.

Stable, confirmed native and independent playback use a 500 ms monitoring cadence, returning to the fast cadence during critical transitions. Adaptive diagnostics coalesce routine, unchanged confirmed playback heartbeats to three-second intervals while preserving full periodic diagnostics and immediate transitions. When quiet fallback is disabled, unused timeline and media-history tracking is skipped.

### Early preparation and session reuse

Enabled independent recovery starts two preferred source acquisitions alongside an eligible channel master request, or on a recognized channel navigation when a recently observed player and previous master provide a safe template. Each prepared source can check one supported media rendition. The remaining sources use normal warming; the native response is not intentionally held for speculative preparation. Obsolete navigation preparation is cancelled, and this path does not run when independent backup is disabled. A known background, PiP or paused context does not initiate early preparation.

Clean media observations may satisfy one matching search probe within 2.5 seconds, with a four-entry in-memory cache. Native players in the same document can also exchange a bounded, recent, codec-compatible media observation. These observations never directly replace a native media playlist; a selected route must still pass the existing fresh reset-time verification. The data is not persisted or included in debug exports. A newly created worker can receive an eligible observation retained in the page for the same channel.

Console platform contexts are secondary candidates, evaluated through the existing bounded foreground search and request-protection policy. Comparable broadcast sequence values provide additional candidate ranking evidence without relaxing the existing codec and timeline rules. Native worker quality commands are measured without issuing new commands or changing Auto mode.

The performance section and diagnostic export include early preparation starts, reuses and cancellations, warm media checks and reuses, peer observation counts and native quality command counts. The additional media requests may increase startup network activity; live validation is required to determine the net effect.

## Development and validation

### Source and build

The readable development source lives in [`src/`](./src/), with the version and source assembly order defined in [`src/manifest.json`](./src/manifest.json). The published [`twitch-continuity.user.js`](./twitch-continuity.user.js) is generated and minified by the build, while the original source formatting and comments remain intact.

Use the Node.js 24 version pinned in [`.node-version`](./.node-version). The userscript build does not require npm dependencies:

```sh
node tools/build-userscript.cjs
node tools/build-userscript.cjs --check
node tests/ci/checks.cjs
node --test --test-concurrency=1 tests/ci/test-*.cjs
```

The build also supports `--readable` to assemble readable output without replacing the published file. Edit the source sections instead of manually editing the generated userscript.

Automated validation uses Node.js synthetic fixtures and static checks only. No npm dependencies, browser installation, or live Twitch session are needed. Browser-specific visual behavior is not covered by these tests.

Focused component tests load named declarations or selected runtime source files directly through `tests/ci/component-loader.cjs`, with explicit synthetic dependencies and isolated execution contexts. Shared clocks and playlist fixtures live in `tests/ci/component-fixtures.cjs`. Prefer these helpers for isolated behavior; retain assembled or compiled-script tests for interactions between components, source assembly and distribution validation.

Foreground emulation is restricted to supported Twitch documents and does not modify browser prototypes, focus, or other sites. The script retains genuine visibility for Picture-in-Picture, background recovery, and update checks. The monitoring scheduler uses media and worker events alongside its timer, records observation gaps over three seconds or lifecycle resumption, and requires fresh playback evidence before monitor-driven recovery. Genuine browser visibility, background restart allowances, and deliberate viewer pauses remain authoritative. A buffered rendition switch also requires current monitoring evidence. A frozen or discarded tab cannot be kept running by this userscript. 

### Persistent reserve sessions

Persistent reserve sessions are enabled by default (two sessions, refreshed every 30 seconds during eligible playback). Set the count to one or the interval to 60 seconds, or disable the option and reload. Reserves use credential-omitting playlist requests, kept only in memory; they do not download media or create secondary video elements. The same reserve owner is retained during native, verified native and independent routed playback, with maintenance driven by actual playlist activity. An active player session is excluded from independent reserve selection. Recovery prefers compatible retained catalogs, but still acquires fresh alternatives when verification fails.

The continuous timeline path requires exact codec and rendition compatibility, consecutive shared segment identities, matching timing and simple HLS structure. Where the current original playlist lacks a live index, two exact previously served original URIs at matching positions and timestamps can establish continuity; a new sequence or unverified overlap cannot. Already presented playlist identities are retained, and source transitions use explicit discontinuities. Unknown or stateful tags, including prefetch, are not rewritten. A route can restore its original rendition without changing the player-visible rendition URI; returning from an independent original rendition to native playback still uses the usual verified native return.

Eligible progressing background and PiP playback can use verified reserve windows without spending a restart allowance. Paused, unobserved, held and incompatible playback retains the existing safeguards. If a rewritten routed timeline becomes invalid, the script briefly retains the last verified window and then withholds incompatible responses while existing recovery re-establishes playback. This may cause waiting if a restart is deferred. Stable playback with two reserves at the default cadence can generate up to four routine playlist checks per minute per playback engine, plus initial and expiry-driven catalog acquisition and active transition checks. Reserve diagnostics distinguish missing baselines, incompatible renditions, sequence uncertainty, unsupported tags and playback eligibility. The path requires a previously observed clean window and does not promise uninterrupted playback.

### Recovery refinements

After a routed backup loss, up to three bounded foreground priority sweeps may continue while a same-source candidate waits for rechecks. A distinct source and token with a comparable media edge can take precedence; acceleration still requires fresh verification and existing playback safeguards. Concurrent discovery for the same channel is limited within each engine. Confirmed transport failure on a verified native route can accelerate foreground recovery only during a sustained low-buffer episode with fresh no-progress evidence. Failed unmapped media requests no longer invalidate a timeline; an exact clean startup request can be associated when its playlist arrives before delivery and no other media has been anchored. All other successful unmapped deliveries still invalidate the timeline. Diagnostic stall closure is distinguished from verified playback progression. Disable Foreground emulation and reload if Twitch behavior is affected.

### GitHub Actions

| Workflow responsibility | Purpose |
| --- | --- |
| Routine CI | Validates current source and synthetic regressions on a lightweight runner, reusing exact verified builds and successful regression results when available. |
| **CodeQL** | Scans JavaScript and TypeScript on pushes to the main branch, excluding the publication bot and pushes that change only the compiled userscript. |
| **Publish userscript** | Manually triggered from the main branch. Reuses current validated source and regression results when available. Transfers the exact verified userscript to a separate publication job, checks its checksum and version, and commits only the compiled userscript. |
| **Release validation** | Reuses verified source and successful regressions when available, requires the exact tagged or selected userscript to match that source, and always verifies the archive and checksum. |
| **Check playback compatibility** | Manually checks endpoint and playlist shapes for a supplied live public channel; it never publishes or changes repository files. Its results do not establish verified playback. |

The shared Node.js setup action first checks for the exact pinned installation on the runner, then restores its installation and completion marker from an independent GitHub Actions cache keyed by operating system, architecture and version. On a miss or incomplete installation, setup-node installs a fresh copy. Only main-branch runs save the installation; pull requests may restore it. The first run for a new version may download Node.js, while subsequent runs can reuse it. Cache entries may expire or be evicted. The pinned Node.js 24 version can be upgraded in `.node-version`; the optional Renovate configuration proposes updates within Node.js 24 when Renovate is enabled for the repository.

The build and regression caches are separate and identified by exact input fingerprints, including file paths and contents, Node.js version, platform, compiler and validation tooling. Changes to tests or their fixtures invalidate the regression result without requiring a new production build unless build-validation inputs have also changed. Only successful validations on the main branch save reusable results. Missing or corrupt cache records fall back to fresh validation. The manual workflows provide a **Run fresh validation without using cached results** option, which bypasses the build and regression caches but still permits reuse of the Node.js installation.

CodeQL uses a repository-managed workflow rather than GitHub's default setup. In repository **Settings → Advanced Security → CodeQL analysis**, select **Switch to advanced** if default setup is enabled, then use the supplied custom workflow on the main branch. Do not retain a second CodeQL workflow. CodeQL has no pull request, scheduled, or manual trigger; jobs also skip pushes whose triggering actor is `github-actions[bot]`. The compiled-userscript-only path exclusion applies regardless of the triggering actor. The publication workflow is unchanged.

Open the repository's [Actions tab](https://github.com/reikatze/twitch-continuity/actions) to view available workflows and their results. Live compatibility checks remain separate from routine deterministic validation.

## Acknowledgments

The continuity selection, recovery, and diagnostics are independently implemented.

This project is not endorsed by or affiliated with Twitch. Review Twitch's applicable terms and your browser's user script permissions before use.
