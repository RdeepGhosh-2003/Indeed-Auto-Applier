# 📜 Indeed Auto-Applier — Official Changelog & Release Ledger

This document serves as the permanent chronological reference for all updates, features, architectural decisions, and bug fixes implemented in the **Indeed Auto-Applier** browser extension.

---

## 📌 Release Summary Table

| Version | Date & Timestamp | Type | Key Highlights |
|---|---|---|---|
| **`v1.3.6`** | 2026-12-31 16:30 IST | **Critical & Major Bug Fixes + Node Test Suite** | Added zero-dependency Node test suite (`tests/run-tests.js`, 17 passing tests); fixed `fallbackLocalSave()` settings merge and `storage.onChanged` deleted-key retention; prevented inline-modal `sessionStorage` flag from suppressing later `/jobs` submissions; fixed `isDateField()` false positives (`candidate`/`update`/`validate`, `aria-haspopup="true"`) and `getValidDateForInput()` explicit date parsing; added `pending.status === 'applied'` guard in `handleSaveJob()`; made `CHECK_CRAWLER_TAB` fail-closed and blocked adopting active tabs while `pendingExternalCheck` is pending; fixed `data-speedfill-owner` cross-scope leaks, optimistic `Saved!` button flips, unnamed 2-option `groupKey === "|"`, portaled calendar tracking, `.net` leading-dot stripping, radio/checkbox negation guards, `isRequired`, `isApplyWizardUrl()` host anchoring, `div[class*="ia-"]` iframe leakage, pipe-title state resets, detached post-submit containers, and `about:blank` child-frame races; increased `FORWARD_TO_ACTIVE_TAB` timeout and capped `submit_pending`; fixed `parseMonthlySalary()` (`k` bonus/`401k`, `annual`, `weekly`, mixed-period fallback, LPA currency ranges, float rounding), `hasNonNegatedRemoteMention()` (`WFH`/hybrid/trailing/`not a fully remote`), `locForUsCheck` (`"for US"`), and `pickSalaryText()` Similar Jobs exclusion; serialized `handleQueryResultsFinished`, `handleStartAutoApply` analytics, and `SAVE_PROFILE` (preserving `screening`), made `handleSessionCompletedInternal` idempotent, and updated popup period targets & log/name clearing. |
| **`v1.3.5`** | 2026-12-31 14:55 IST | **Full Bug Audit & Auto-Learning Fixes** | Fixed `form-filler.js` ignoring/reverting popup `autoApplierSettings`; fixed per-question `Save to SpeedFill` button injection, scoped `Saved!` marking, nested choice-group collisions, calendar/datepicker edit tracking, and `source: 'auto'` Q&A updates; synced `STOP_WORDS` & `.net` boundary matching in `matcher.js`, moved bare `'website'` to Pass 3, tightened `getAppContainer()`, removed hardcoded `'hyderabad'`, and put Screening Q&A before default commute/relocate answers; guarded errored & standalone checkboxes against opt-outs/blacklisted shifts, added `input[type="url"]`/`input[type="date"]` support, fixed radio/checkbox typing-guard focus trap, and stopped `handleStepFillAndAdvance()` from falsely reporting `submitted` before confirmation; fixed `applier.js` salary snippet selection, `p.m.`/`p.a.`/decimal-hourly/mixed-period parsing, `"JOIN US"` scoping, hybrid/partial-remote exclusion, and `external_check_tab` retry stop; fixed `background.js` `isExternalRedirectUrl('')`, dynamic `dateFilter` log, and `handleQueryResultsFinished`; added `--bg-tertiary` CSS variable, editable salary/LinkedIn/GitHub/education profile fields, stale `state` clearing, consistent blank `targetLocation`, and session-based daily progress targets. |
| **`v1.3.4`** | 2026-12-29 20:25 IST | **Job Pane Diagnostics, Iframe Fallback & Retry Fix** | Added structured pane/fetch failure-reason logging to `waitForJobDetails()` and `fetchJobDetailsFallback()` (e.g. `jk_mismatch`, `title_mismatch`, `no_desc_el`, `http_403`, `captcha_challenge`, `timeout`); updated `findJobViewPane()` to descend into same-origin `iframe#vjs-container-iframe` when an outer wrapper lacks `#jobDescriptionText`; excluded unrelated recommendation/card containers in `getPaneJobKey()`; stopped permanently calling `persistProcessedJk(jk)` when a job description fails to load (now skips in-memory via `unverifiedJksThisRun` so future scans retry). |
| **`v1.3.3`** | 2026-12-29 18:55 IST | **Full Codebase Bug Audit & Hardening Fixes** | Scoped `matcher.js` `getAppContainer()` & `form-filler.js` (`fillCurrentForm`, `handleResumeStep`, `clickContinueButton`, `clickSubmitButton`, `checkCaptcha`, `monitorCaptchaAndSubmit`) strictly to apply contexts and enforced `autoSubmit`/`pauseOnUnmatchedFields`; switched `matcher.js` to boundary-safe matching with screening Q&A precedence over generic keys and fixed `isIndeedPage()` spoofing; synced `firstName`/`lastName`/`state`/`country` on Profile save and preserved `autoApplierSettings` across `userProfile` updates; hardened radio/checkbox handling (city aliases, empty labels, blacklisted night shifts, opt-out guards), datepicker week/month units, required-only unmatched checks, modal state resets, checkbox Q&A save, and throttled `APPLICATION_PROGRESS`/CAPTCHA scans; guarded `handleStartAutoApply` against hijacking `smartapply`/`secure` tabs and wired `dateFilter`; fixed salary (`p.m.`, mixed period, job ID/year scrubbing, `L per annum`), location (foreign remote under Indian cities, `"JOIN US"`, removed colliding Indian state codes `AR/GA/LA/MN/OR/TN`), pill XSS, empty-page loop exit, and `"combined leadership"` boast; serialized popup deletes/Q&A edits via `background.js`, fixed Today drop-off leak, session-based period progress targets, CSV formula neutralization + `ExternalVerified`/`IndeedURL` columns, numeric clamping, and removed duplicate Analytics render. |
| **`v1.3.2`** | 2026-12-24 14:46 IST | **External Tab Cleanup, URL Guard & Location Audit Fixes** | Closed `pendingExternalCheck.tabId` (outside `storageQueue`) on `SESSION_COMPLETED` / `handleSessionCompleted`; immediately cancelled `awaitingTab` external checks when `applyInfo.element` is missing; blocked `/rc/clk`, `/pagead/aclk`, `smartapply`, and non-`http(s)` fallback URLs via host-anchored `URL` parsing (`pickSafeExternalUrl`); blocked `javascript:`/`smartapply` on `verifyExternalJobs: false`; fixed `/viewjob` fallback `inspectApplyButtonFromDoc` external `/rc/clk` misclassification; matched standalone `US`/`U.S.` location labels for `India` targets; hardened `handleStopAutoApply` (`session.tabId` guard), `closeExternalCheckTab` (existence check before refocusing), `handleStartExternalJobCheck` (pre-`tabs.create` stop guard), `isVisibleEl` (`visibility:hidden`/`aria-hidden` ancestors), post-verification & mid-page `maxScannedJobs` halts, `activeRunId` loop isolation, and `popup.js` analytics HTML escaping. |
| **`v1.3.1`** | 2026-12-24 14:45 IST | **External Verification & Filter Audit Fixes** | Fixed salary parsing for explicit monthly amounts > ₹80,000, `L.P.A.`, and hourly INR rates; preserved Indeed salary fallback when external salary text is unparseable; blocked foreign `"Remote, United States"` for `India` targets and incidental JD `"remote"` phrases; fixed blacklist variants (`nightshift`, `call centre`) and negations (`not a BPO or telecalling`, `non-BPO/telecalling`, `exempt from night shifts`, `no outbound telecalling`, `not hiring interns`, `isn't required`, `unpaid personal leave`, `No ASP.NET`); fixed external `"Apply now (opens in a new tab)"` misclassification; refreshed live settings after external check; fixed mid-session `maxJobsPerSession` completion hang; fixed `extractExternalJobPage` hidden-ancestor visibility, `<script>`-bloated `lowerBody` detection, Workday/Greenhouse expired phrases, entity-escaped JSON-LD HTML, multi-`JobPosting` selection, and nav `.location` leaks; added `/pagead/aclk` & `chrome-error://` handling, `awaitingTab` gating, orphan-tab cleanup on Stop/Start, SW-restart recovery, popup HTML escaping + URL scheme validation, and scrollable drop-off bars. |
| **`v1.3.0`** | 2026-12-24 14:30 IST | **External Website JD Verification & Filter/Blacklist Overhaul** | Opens external "Apply on company site" links in a managed verification tab, extracts job descriptions across JSON-LD `JobPosting`, major ATS selectors, and embedded iframes (with expired/CAPTCHA/login/generic-careers detection), runs the unified filter suite against the external JD before saving, adds `verifyExternalJobs` & `unverifiedExternalAction` settings + `external_unverified` drop-off tracking, adds LPA/k salary parsing and negated-remote/foreign-country location guards, fixes all 5 blacklist bugs (empty `""` respected, non-word tokens `c++`/`c#`/`.net`, hyphen/plural/variant matching, negation & incidental JD suppression, and live mid-session rule edits). |
| **`v1.2.4`** | 2026-12-24 10:55 IST | **Job Description Sync & Experience Parser Fix** | Fixed stale right-side pane reads (removed document-wide `data-jk` lookup matching left-side cards, removed 800ms early stale fallback, added pane `jk`/URL `vjk`/title/company verification, iframe support, retry click, and same-origin `/viewjob` fallback without saving unverified jobs); overhauled experience parser to scan all mentions across full structured details + description, pick the strictest required minimum, avoid early `fresher`/`intern`/`trainee` bypasses, support real Indeed phrasings (`Total work: 3 years (Required)`, `3+ yrs exp`, `3+ years of proven/work/hands-on/industry experience`, `year(s)`, `more than 2 years`, `> 2 yrs`, `min 3 yrs`, `Years of experience: 3+`, worded numbers), exclude company history/age/bond/education false positives, and fix `Sr.`/`Jr.` regex word-boundary bug. |
| **`v1.2.3`** | 2026-12-08 20:52 IST | **Atomic Scanned Accounting & Instant Halt Fix** | Eliminated `Scanned != Applied + Saved + Skipped` drift and post-Stop card evaluation: removed premature `scanned: 1` at card start and made `scanned: 1` atomic with each job's final outcome (`applied`, `saved`, or `skipped`) in `background.js` & `applier.js`; added halt checks inside/after `waitForJobDetails` and `executeIndeedApplication` so Stop halts immediately without inspecting extra cards or saving `Incomplete: halted`; prevented concurrent `runCrawlLoop` startup; added `senior` to drop-off analytics and `0`-safe parsing in `popup.js`. |
| **`v1.2.2`** | 2026-12-08 20:40 IST | **Applied Job Counting & SmartApply Cross-Tab Tracking Fix** | Fixed applied jobs not incrementing: tracked `smartapply.indeed.com` `target="_blank"` new-tab flows via `pendingApply` & `chrome.tabs` lifecycle listeners; added submission/confirmation detection & `JOB_APPLIED` reporting in `form-filler.js` (covering auto-apply, manual submits, and `/post-apply` pages); prevented `applier.js` / `CHECK_CRAWLER_TAB` from crawling or stealing `session.tabId` on `smartapply.indeed.com`/`secure.indeed.com`; unmasked child iframe messaging; serialized storage updates with an async queue to eliminate stat overwrites. |
| **`v1.2.1`** | 2026-10-01 23:45 IST | **Crawler Tab Lock Auto-Adoption & Unfreeze Fix** | Resolved crawler freeze on `Resuming active auto-apply session on page load...`: prioritized active Indeed tab in `handleStartAutoApply` to eliminate redundant tab spawning; upgraded `CHECK_CRAWLER_TAB` to automatically adopt active tabs if tab ID changes or previous tab closes; added resilient 5s timeout fallback and 3s retry loop to prevent silent crawler lockup. |
| **`v1.2.0`** | 2026-09-17 12:55 IST | **Unified Multi-Role Search (Exact As Typed, No "OR")** | Updated search query engine to send the user's full target query (e.g. `Data Analyst, MIS Analyst, MIS Executive`) directly to Indeed without splitting or injecting boolean `OR`. Indeed's search bar shows all roles simultaneously exactly as entered, and the crawler searches and processes jobs across all roles in a single unified feed. |
| **`v1.1.9`** | 2026-09-17 12:05 IST | **Sequential Multi-Role Rotation (No "OR")** | Completely removed boolean `OR` from Indeed search queries. Implemented sequential multi-role rotation: Indeed's search box cleanly displays one exact role at a time (`Data Analyst`, then `MIS Analyst`, then `MIS Executive`), dynamically splits the session quota evenly across roles, automatically navigates to the next role when quota or page limit is reached, and finishes cleanly upon total target completion. |
| **`v1.1.8`** | 2026-09-17 11:40 IST | **Multi-Role Boolean OR Search Query Fix** | Fixed search query generation for multi-role targets: comma/semicolon separated job roles (e.g. `Data Analyst, MIS Analyst, MIS Executive`) are now automatically combined with boolean `OR` (`Data Analyst OR MIS Analyst OR MIS Executive`), ensuring Indeed searches and displays all requested roles simultaneously in a single unified search feed. |
| **`v1.1.7`** | 2026-09-16 23:15 IST | **Dynamic Floating Status Pill & Scan Limit Expansion** | Replaced hardcoded `"🎉 Completed 25 jobs!"` in bottom-right corner floating pill with dynamic real-time stats (`Completed X jobs (Y applied, Z saved)`); increased scan safety multiplier from restrictive 3× (150 cards) to 10× (`Math.max(500, maxJobs * 10)`) so sessions with strict filters don't cut off early. |
| **`v1.1.6`** | 2026-09-16 00:05 IST | **Checkbox Engine, Salary Matcher & Interaction Unfreeze** | Added full support for checkbox groups (Shift availability like Rotating Shift, agreement/consent boxes, eligibility); eliminated global interaction freeze (`window._speedfillUserInteracting`) that was paralyzing `fillCurrentForm`; filtered out transient validation error spans (`❗ Answer this question to continue.`) from corrupting label matching; expanded salary mappings for current/expected salary textareas with safe fallback. |
| **`v1.1.5`** | 2026-09-15 23:05 IST | **Anti-Overwrite Guards & Date Picker Fix** | Fixed input re-writing loop on date fields: added non-empty field preservation guard, active user interaction lock (`window._speedfillUserInteracting`), capture-phase listeners on all clicks/focus/datepickers, and automatic date conversion (`DD/MM/YYYY`) for date fields. |
| **`v1.1.4`** | 2026-09-15 22:30 IST | **Autonomous Wizard & Resume Engine** | Ported proven autonomous form-filler from SpeedFill: handles modern embedded PDF resume preview with CV options, auto-advances when questions = 0, injects 1-click `💾 Save to SpeedFill` button, fast-polls submit enablement, adds `content.css`, and deduplicates background job submissions. |
| **`v1.1.3`** | 2026-09-11 16:35 IST | **Location Matcher Upgrade** | Enabled countrywide matching for `targetLocation: "India"` so Indian cities (Bengaluru, Pune, Mumbai, Delhi, etc.) aren't falsely skipped as "Outside Target Location"; added Delhi/NCR/Gurgaon/Noida alias resolution. |
| **`v1.1.2`** | 2026-09-11 15:15 IST | **Core Accounting & Opportunity Protection** | Auto-saves incomplete Indeed applications to Saved Jobs with reason `⚠️ Incomplete: [Reason]`; ensures `Scanned = Applied + Saved + Skipped` is always 100% mathematically balanced; styles manual-review jobs with prominent coral badge in Saved tab. |
| **`v1.1.1`** | 2026-09-11 13:00 IST | **UI & Spacing Optimization** | Eliminated empty height void in Filter Drop-off Breakdown, enabled auto-sizing on logs history table, shortened Saved tab label to prevent tab bar crowding, reconciled drop-off count with historical period skips. |
| **`v1.1.0`** | 2026-09-11 12:45 IST | **Major Feature Suite** | Screening Q&A Bank Manager, Applied Jobs Tracker, Filter Drop-Off Analytics, Easy Apply Only Mode, Company Blacklist, Audio Chimes, Multi-Role Search Queue. |
| **`v1.0.8`** | 2026-09-11 11:56 IST | **UI / Spacing Fix** | Equalized navigation tab spacing across 500px popup body; added weekday names to Today/Yesterday in weekly log tables (`Today, Fri`, `Yesterday, Thu`). |
| **`v1.0.7`** | 2026-09-11 11:45 IST | **Feature Release** | Added dedicated `📊 Logs` tab with Daily, Weekly, Monthly, and Yearly rollups for Scanned, Applied, Saved, and Skipped metrics, plus CSV export. |
| **`v1.0.6`** | 2026-09-10 16:27 IST | **Bug Fix** | Resolved notification icon origin URL via `chrome.runtime.getURL('icons/icon48.png')` and wrapped callbacks to prevent Chromium image fetch warnings. |
| **`v1.0.5`** | 2026-09-10 16:15 IST | **Bug Fix** | Replaced negative keywords `.includes()` matching with exact word-boundary regex (`\b(?:intern|interns|internship)\b`) to prevent false skips on "Internet" / "internal". |
| **`v1.0.4`** | 2026-09-10 11:15 IST | **Stability Fix** | Introduced tab-lock authentication (`CHECK_CRAWLER_TAB`), unmasked child iframe wizard responses, and added stuck-step recovery for unhandled questions. |
| **`v1.0.3`** | 2026-09-10 10:45 IST | **Crawler Fix** | Card-to-details synchronization in `waitForJobDetails`, nested card deduplication, and disabled-state guards on pagination navigation. |
| **`v1.0.2`** | 2026-09-10 10:30 IST | **Bug Fix** | Eliminated self-referential call stack recursion in `persistProcessedJk`, cleared processed JK cache on session start, and updated pagination selectors. |
| **`v1.0.1`** | 2026-09-10 10:20 IST | **Stability Fix** | Top-window crawler isolation (preventing subframes from firing premature halts), background frameId checks, and cross-frame message unmasking. |
| **`v1.0.0`** | 2026-09-10 10:00 IST | **Production Release** | Negative keywords blacklist, strict location matching, floating in-page status pill with `[⏹ Stop]`, human delay jitter, and screening QA auto-learning. |
| **`v0.9.0`** | 2026-09-10 09:30 IST | **Engine Upgrade** | Unicode dash normalization, full job description pane reading for unscrollable tags, and qualification criteria guards before saving company site jobs. |
| **`v0.6.0`** | 2026-09-10 09:00 IST | **Crawler Core** | Job card scanning, salary floor parsing and normalization, experience requirement evaluator, and seniority checks. |
| **`v0.5.0`** | 2026-09-10 08:30 IST | **UI Dashboard** | Interactive popup dashboard, real-time activity log stream, metric counters, and CSV export. |
| **`v0.4.0`** | 2026-09-10 08:00 IST | **Service Worker** | MV3 background service worker with lifecycle control, tab navigation, and `fromage=1` & `sort=date` URL synthesis. |
| **`v0.3.0`** | 2026-09-10 07:30 IST | **Form Filler** | Autonomous multi-step Indeed application form filler, radio button selection, and CAPTCHA observation. |
| **`v0.2.0`** | 2026-09-10 07:00 IST | **Matcher Engine** | Fuzzy label scoring algorithm and synthetic React event dispatchers. |
| **`v0.1.0`** | 2026-09-10 06:30 IST | **Architecture Init** | Initial Manifest V3 manifest, branding icons, default profile, and workspace scaffolding. |

---

## 🔍 Detailed Version Records

### `v1.3.6` — Critical & Major Bug Fixes + Node Test Suite
- **Date**: December 31, 2026 (16:30 IST)
- **Files Modified**: `scripts/matcher.js`, `scripts/form-filler.js`, `scripts/applier.js`, `scripts/background.js`, `popup/popup.js`, `tests/run-tests.js` (new), `manifest.json`, `CHANGELOG.md`, `README.md`.
- **Fixes Applied & Verified (`node --check` + `node tests/run-tests.js`, 17/17 passing):**
  1. **Settings & Profile Race Safety (`form-filler.js`, `background.js`, `popup.js`)**: Merged top-level `autoApplierSettings` inside `fallbackLocalSave()` and tracked `lastTopLevelSettings` across `storage.onChanged`; added queued `SAVE_PROFILE` handler preserving fresh `screening` rules; wrapped `handleQueryResultsFinished` and `handleStartAutoApply` analytics updates inside `enqueueStorageOp`.
  2. **Date, Apply-Context & Reporting Fixes (`form-filler.js`, `matcher.js`)**: Boundary-safe `isDateField()` (no `candidate`/`update`/`validate` or bare `aria-haspopup="true"` false positives); explicit ISO/DMY/MDY/text date parsing in `getValidDateForInput()` (returning `null` for non-date strings); scoped `/jobs` `sessionStorage` flag with job title slug; separate `lastObservedSessionKey`/`lastObservedTitle` (supports titles with `|`); anchored `isApplyWizardUrl()` via `new URL()`; tightened `div[class^="ia-"]`; always stripped `#jobDescriptionText` in `isApplicationSubmitted()`; re-queried live post-submit containers and passed `profileOverride` into `fillCurrentForm()`.
  3. **Auto-Learning & Form-Filler Accuracy (`form-filler.js`, `matcher.js`)**: Fixed `data-speedfill-owner` cross-scope leaks, moved Save button `Saved!` updates inside `.then(resp => ...)` after real persistence, checked `resp?.success` on manual Save clicks, fixed unnamed 2-option `groupKey === "|"`, tracked portaled calendar day cells without `[aria-label*="date" i]`, preserved `.net` leading dots with `asp`/`vb`/`ado` lookbehinds, guarded radio/checkbox negation phrases, fixed `aria-required="false"`/`"not required"` detection, moved bare `'notice'`/`'qualification'`/`'degree'` out of Pass 1, and guarded bare `'website'` against `"company website"`.
  4. **Accounting, Crawler & Filter Hardening (`background.js`, `applier.js`, `popup.js`)**: Returned early from `handleSaveJob()` when `pending.status === 'applied'`; made `handleSessionCompletedInternal()` idempotent trusting authoritative `session.stats`; made `CHECK_CRAWLER_TAB` fail-closed and prevented adopting active tabs while `pendingExternalCheck` is pending; ignored child iframes with no apply container on `IA_FILL_AND_ADVANCE`, increased `FORWARD_TO_ACTIVE_TAB` timeout, and capped `submit_pending`; fixed `parseMonthlySalary()` (`k` bonus/`401k` spans, `annual`/`annually`, `weekly`, mixed-period fallback, LPA currency ranges, float rounding after multiplication), `hasNonNegatedRemoteMention()` (`WFH`/hybrid/temporary/trailing/`not a fully remote`), `locForUsCheck` (`"for US"`), and `pickSalaryText()` Similar Jobs exclusion; included running session `maxJobs` in popup period targets, cleared `firstName`/`lastName` when clearing Full Name, cleared live log UI on `sessionLogs: []`, and added `|| skipped > 0` to Daily summary.
  5. **Automated Test Suite (`tests/run-tests.js`)**: Added zero-dependency Node unit test suite covering `matcher.js`, `form-filler.js`, `applier.js`, and `background.js`.

### `v1.3.5` — Full Bug Audit & Auto-Learning Fixes
- **Date**: December 31, 2026 (14:55 IST)
- **Files Modified**: `scripts/matcher.js`, `scripts/form-filler.js`, `scripts/applier.js`, `scripts/background.js`, `popup/popup.css`, `popup/popup.html`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`.
- **Fixes Applied:**
  1. **Settings Merge & Revert Fix (`form-filler.js`)**: Merged top-level `autoApplierSettings` over `userProfile.autoApplierSettings` in both `loadProfile()` and `storage.onChanged` so popup rules (`targetResumeName`, `stepDelayMs`, `blacklistKeywords`, `autoSubmit`, `autoAdvanceStep`, `pauseOnUnmatchedFields`) aren't ignored on fresh `smartapply` tab loads or reverted whenever Q&A rules save to `userProfile`.
  2. **Auto-Learning Fixes (`form-filler.js`, `background.js`, `matcher.js`)**: Replaced the sibling-blocking `parentElement.querySelector('.speedfill-save-btn')` check with `data-speedfill-owner` ownership tracking so every unanswered question gets its own `Save to SpeedFill` button and only learned scopes flip to `Saved!`; skipped outer wrappers containing multiple nested choice groups in `autoLearnStepAnswers()`; tagged auto-learned rules with `source: 'auto'` so changed answers update auto-learned rules without overwriting manual rules; tracked calendar/datepicker clicks; synced `STOP_WORDS` with `LEARN_STOP_WORDS`.
  3. **Form-Filler Safety & Accuracy (`form-filler.js`, `matcher.js`)**: Returned `submit_pending` instead of `submitted` when confirmation isn't yet visible in `handleStepFillAndAdvance()`; guarded errored checkbox fallbacks and standalone checkboxes against opt-outs, marketing, and blacklisted shifts; moved Screening Q&A ahead of the default commute/relocate `"Yes"` fallback in `handleRadioGroups()`; removed hardcoded `'hyderabad'` from `isOfficeOrCommuteQuestion()`; added `input[type="url"]` and `input[type="date"]` to auto-fill and unmatched checks; excluded radio/checkbox focus from the typing guard; fixed `.net` left-boundary matching, moved bare `'website'` to Pass 3, and tightened `getAppContainer()` URL detection to `isApplyWizardUrl()`.
  4. **Crawler, Salary & Location Fixes (`applier.js`, `background.js`)**: Iterated all salary snippet candidates in `processJobCard()` (avoiding `"Full-time"` bypassing the salary floor); fixed `p.m.`/`l.p.a.`/`p.a.` trailing-dot boundaries, decimal hourly rates, and multi-period `isMixedPeriod` detection in `parseMonthlySalary()`; scoped `"JOIN US"` suppression in `matchesTargetLocation()`; excluded occasional/partial hybrid remote mentions in prose; stopped `runCrawlLoop()` retrying on `external_check_tab`; fixed `isExternalRedirectUrl('')` (with explicit `!tabUrl` check in `runExternalJobVerification()`); logged actual `dateFilter` label in `handleStartAutoApply()` and updated `handleQueryResultsFinished()` to respect `dateFilter` and `targetLocation`.
  5. **Popup UI & Profile Completeness (`popup.css`, `popup.html`, `popup.js`)**: Defined `--bg-tertiary` in dark and light themes; added editable Profile fields for Annual Current/Expected Salary, LinkedIn, GitHub, Degree, Major, University, and Graduation Year; cleared stale `prof.personal.state` when `city` has no comma; removed forced `'India'` fallback in `btnStart` to match `btnSaveRules`; computed Daily progress targets from stored session `maxJobs`.

### `v1.3.3` — Full Codebase Bug Audit & Hardening Fixes
- **Date**: December 29, 2026 (18:55 IST)
- **Files Modified**: `scripts/matcher.js`, `scripts/form-filler.js`, `scripts/background.js`, `scripts/applier.js`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`.
- **What Was Fixed:**
  1. **Apply-Context Isolation & Submit Safety (`matcher.js`, `form-filler.js`)**: Removed `'main'`/`'form'` fallbacks from `CONTAINER_SELECTORS`; guarded `fillCurrentForm`, `handleResumeStep`, `clickContinueButton`, `clickSubmitButton`, `checkCaptcha`, and `monitorCaptchaAndSubmit` with `isApplyPageContext`; fixed dead `pauseOnUnmatchedFields` guard and enforced `autoSubmit: false` across `monitorCaptchaAndSubmit`, `fillCurrentForm`, `handleStepFillAndAdvance`, and `advanceOrSubmit`; checked `document.contains` on monitored containers and throttled DOM text CAPTCHA scans inside the 150ms interval.
  2. **Boundary-Safe Field & Q&A Matching (`matcher.js`)**: Split specific compound keys (before Q&A) from generic single-word keys (after Q&A), added word boundaries and unsafe-context guards (`reference name`, `relocation`, `please state`, `this role`, `privacy notice`, `360-degree`), filtered `<2`-char split keywords (fixes `c/c++` matching `excel`), and fixed `isIndeedPage()` hostname suffix checking.
  3. **Profile, Settings & Form-Filler Accuracy (`popup.js`, `form-filler.js`)**: Derived `firstName`/`lastName`/`state`/`country` on Profile save and cleared default placeholders; preserved `autoApplierSettings` across `storage.onChanged` `userProfile` writes and `Save to SpeedFill`; fixed radio city matching (`Bangalore, Karnataka` vs `Bangalore`), empty radio label guards, blacklisted night-shift & opt-out/marketing checkbox guards, `weeks`/`months` date math, required-only unmatched blocking, inline-modal state resets, checkbox/select answer saving, and mutation-throttled `APPLICATION_PROGRESS`.
  4. **Tab Safety, Salary, Location, Pill XSS & Empty-Page Exit (`background.js`, `applier.js`)**: Stopped `handleStartAutoApply` from hijacking `smartapply`/`secure.indeed.com`/redirect tabs and respected `dateFilter`; fixed `parseMonthlySalary` (`p.m.`, mixed periods, job ID/calendar-year scrubbing, `L per annum`); extended foreign-remote blocking to Indian city targets while avoiding `"JOIN US"` and colliding Indian state codes (`AR`, `GA`, `LA`, `MN`, `OR`, `TN`); set pill text via `textContent`; added explicit no-results & 6-retry empty-page exit; ignored `"combined leadership"` company boasts.
  5. **Popup Storage Serialization, Analytics, CSV & Clamping (`background.js`, `popup.js`)**: Added `DELETE_SAVED_JOB`, `DELETE_APPLIED_JOB`, `DELETE_QA_RULE`, and `UPSERT_QA_RULE` queued handlers; prevented yesterday's `skipReasons` from leaking into Today's drop-off chart; calculated Weekly/Monthly/Yearly targets from actual session `maxJobs`; cleared stale Q&A edit dataset attributes; added CSV formula neutralization and `ExternalVerified`/`IndeedURL` columns; clamped numeric filter inputs; fixed blank location `'City, State'` fallback; removed duplicate Analytics render in `STATS_UPDATED`.

### `v1.3.2` — External Tab Cleanup, URL Guard & Location Audit Fixes
- **Date**: December 24, 2026 (14:46 IST)
- **Files Modified**: `scripts/background.js`, `scripts/applier.js`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`.
- **Fixes Applied:**
  1. **Session-Complete & Stop External Tab Cleanup (`background.js`)**: Updated `handleSessionCompletedInternal` to read `pendingExternalCheck` before clearing it and return `{ extTabToClose, extSourceTabId }` (skipping `sourceTabId` and `session.tabId`); both `handleSessionCompleted` and `SESSION_COMPLETED` close the tab outside `enqueueStorageOp`. Matched the `session.tabId` guard in `handleStopAutoApply` and `prevSourceTabId`/`sessionTabId` guards in `handleStartAutoApply`/`handleStartExternalJobCheck`. Updated `closeExternalCheckTab` to verify the tab still exists via `chrome.tabs.get` before refocusing `sourceTabId` (preventing focus-stealing after already-closed checks while preserving SW-crash orphan cleanup). Updated `handleStartExternalJobCheck` to abort before calling `chrome.tabs.create` if `autoApplySession.isRunning === false`.
  2. **Immediate Cancel When `awaitingTab` Has No Element & Cancelled Start Handling (`applier.js`)**: Fixed `verifyExternalJobFlow` so `startRes.cancelled` returns `{ status: 'cancelled', reason: 'halted' }` and `startRes.awaitingTab && !applyInfo?.element` immediately sends `CANCEL_EXTERNAL_CHECK` and returns `{ status: 'failed', reason: 'no_external_url', detail: 'No external link URL found' }` instead of polling for ~6 seconds.
  3. **Host-Anchored Redirect/Apply URL Guard & `/viewjob` External Link Detection (`applier.js`)**: Replaced the unanchored regex with `URL`-based `parseHttpUrl` / `isIndeedApplyOrAuthUrl` / `isRedirectOrApplyUrl` / `pickSafeExternalUrl` so valid third-party ATS URLs containing query params like `?utm_source=indeed.com/apply` are preserved while `/rc/clk`, `/pagead/aclk`, `smartapply`/`indeedapply`, and non-`http(s)` URLs are rejected (and `verifyExternalJobs: false` blocks non-`http(s)`/`smartapply`/`indeedapply` while preserving `/rc/clk`). Fixed `inspectApplyButtonFromDoc` on `/viewjob` fallback so `/rc/clk` or `"opens in a new tab"` `"Apply now"` links classify as `company_site` with their resolved `href` instead of `indeed_apply` (`saved_pane_fallback`).
  4. **Standalone `US` / `U.S.` Location Filtering (`applier.js`)**: Added case-sensitive standalone `US` and case-insensitive `U.S.` matching (`foreignUsAbbrRe`) to `matchesTargetLocation` for `India` targets (blocking e.g. `"Remote - US"`, `"Remote (US)"`, `"Austin, TX, US"`, `"Remote, U.S."`) while keeping lowercase English `"us"` in location text and descriptions unaffected.
  5. **Hidden-Ancestor Visibility, Live Session Limits, Halt Isolation & Popup Escaping (`background.js`, `applier.js`, `popup/popup.js`)**: Removed the early `offsetWidth > 0 || offsetHeight > 0` return in `extractExternalJobPage`'s `isVisibleEl` so `visibility: hidden` elements and `aria-hidden="true"` ancestors are respected. Added `isRunning` checks immediately after `verifyExternalJobFlow` (verified and failure branches), at the top of `runCrawlLoop`'s `while` loop, and mid-page `maxScannedJobs` checking inside the `for (const card of cards)` loop alongside post-card limit refreshes. Added `activeRunId` loop isolation so `HALT_SESSION` + immediate restart cannot let an unwinding old loop clobber the new session. Escaped `s.query`, `s.location`, and `s.status` in `popup.js`'s `renderAnalytics`.
  6. **Test Exports**: Exported `handleSessionCompletedInternal`, `handleSessionCompleted`, `handleStopAutoApply`, and `handleStartAutoApply` from `scripts/background.js` and `runCrawlLoop` from `scripts/applier.js` under CommonJS `module.exports` (no runtime effect in Chrome MV3).

### `v1.3.1` — External Verification & Filter Audit Fixes
- **Date**: December 24, 2026 (14:45 IST)
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `popup/popup.js`, `popup/popup.css`, `manifest.json`, `CHANGELOG.md`.
- **Fixes Applied:**
  1. **Salary & Location Filtering (`applier.js`)**: Prioritized explicit period keywords before the `> 80000` yearly heuristic in `parseMonthlySalary` (so `₹1,00,000/month` isn't divided by 12), added `L.P.A.` and small hourly INR support, fell back to Indeed salary when `externalSalary` is unparseable, rejected foreign-country remote locations (e.g. `"Remote, United States"`) when targeting `India`, and filtered incidental JD `"remote"` mentions (`remote teams`, `remote desktop`, `remote: no`, `remote applicants will not be considered`).
  2. **Blacklist & Apply-Button Accuracy (`applier.js`)**: Matched `nightshift` and `call centre`, expanded negation suppression (`not a BPO or telecalling`, `non-BPO/telecalling`, `no outbound telecalling`, `exempt from night shifts`, `not hiring interns`, `isn't required`, `unpaid personal leave`, `No ASP.NET`), split clauses on `?`/`!`, prevented `inspectApplyButton` from classifying external `"Apply now (opens in a new tab)"` / `/rc/clk` links as `indeed_apply`, resolved relative URLs, extended redirect/apply URL guards to `/pagead/aclk` and `smartapply`/`indeedapply`, re-read live settings after `verifyExternalJobFlow`, and prevented `runCrawlLoop` from hanging when `maxJobsPerSession` is lowered mid-session.
  3. **External Extractor & Tab Lifecycle (`background.js`)**: Walked ancestors in `isVisibleEl` (ignoring hidden-modal expired/login elements), stripped `<script>`/`<style>`/`<noscript>`/`<svg>`/`<template>` before `lowerBody` length/regex checks, added Workday/Greenhouse expired phrasings, decoded entity-escaped JSON-LD HTML (`&lt;p&gt;`, `&amp;nbsp;`, numeric entities), picked the richest non-expired `JobPosting` when multiple exist, excluded `<header>`/`<nav>`/`<footer>` from `domLocation`/`domCompany`/`domSalary`, recognized `/pagead/aclk`, `/m/clk`, `indeed.co.*`, and `chrome-error://`, gated `tabs.onCreated` with `awaitingTab`, closed orphaned tabs on Stop-during-`tabs.create` and `handleStartAutoApply`, resumed interrupted checks on SW restart, prevented premature blocker stalls / loading-state accepts, and refreshed missing metadata on verified saved-job updates.
  4. **Popup Safety & UI (`popup.js`, `popup.css`)**: Added `escapeHtml()` and `http(s)` URL validation for rendered Saved/Applied jobs and Q&A cards, guarded `sendMessage` `.catch()`, and made `.dropoff-container` scrollable so all 9 skip categories remain visible.

### `v1.3.0` — External Website JD Verification & Filter/Blacklist Overhaul
- **Date**: December 24, 2026 (14:30 IST)
- **Files Modified**: `manifest.json`, `data/default_profile.json`, `scripts/background.js`, `scripts/applier.js`, `popup/popup.html`, `popup/popup.js`, `CHANGELOG.md`.
- **What Was Added / Updated:**
  1. **🌐 External Company Site Verification Before Saving**:
     - Added `"scripting"` permission and `http://*/*` / `https://*/*` host permissions in `manifest.json` so the service worker can inject a self-contained extractor (`extractExternalJobPage`) only into crawler-opened external verification tabs (no persistent content script on normal browsing).
     - Tracks external verification under a dedicated `pendingExternalCheck` storage key (isolated from `pendingApply`), guards `CHECK_CRAWLER_TAB` against adopting external check or `/rc/clk` redirect tabs, supports `allFrames: true` (for embedded Greenhouse/Lever/iCIMS iframes) + JSON-LD `JobPosting` (including `TELECOMMUTE`, `baseSalary`, `monthsOfExperience`, `validThrough`) + major ATS DOM selectors, detects expired/closed jobs, CAPTCHA/Cloudflare walls, login walls, and generic careers listing pages, closes the verification tab automatically on completion/stop/halt, and refocuses the Indeed tab.
     - Saves external jobs only after passing the unified `evaluateJobFilters` check against the external job description, saving the resolved final URL (`indeedUrl` and `externalVerified: true` preserved).
     - Defers `unlistedExpAction: "skip"` until after reading the external JD for company-site jobs, and keeps expired jobs always skipped.
  2. **⚙️ Settings & Rules Updates**:
     - Added `verifyExternalJobs` (default `true`) and `unverifiedExternalAction` (default `'skip'`, or `'save'` for manual review when login/CAPTCHA/timeout blocks reading) to `data/default_profile.json`, `popup/popup.html`, and `popup/popup.js`, with live dimming when `easyApplyOnly` is active.
     - Updated hints/labels in `Rules & Filters` to reflect external JD checks, added `external_unverified` (`🌐 External Site Unverified / Closed`) to drop-off analytics, and styled verified saved jobs with a green badge.
     - Added `UPDATE_SESSION_SETTINGS` in `background.js` and live session/profile refreshing per card in `runCrawlLoop` so mid-session rule edits apply immediately.
  3. **🚫 Negative Keywords / Blacklist, Salary & Location Fixes**:
     - Fixed empty `blacklistKeywords: ""` falling back to hardcoded defaults via `||` in both `applier.js` and `popup.js`.
     - Replaced `\b` boundaries with smart lookbehind/lookahead boundaries supporting non-word tokens (`c++`, `c++17`, `c#`, `.net`, `asp.net`, `vb.net`).
     - Added hyphenated/plural/unicode-dash/variant matching (`night-shift`, `night shifts`, `telecalling`, `tele-caller`, `interns`/`internship`, `faculties`, `cold-calling`, `part-time`).
     - Added clause-scoped negation suppression (`no night shift`, `non-bpo`, `without telecalling`, `no night shifts or weekend work`, `night shift: no`, etc.) with `not only`/`not just` guards, plus description-only suppression for incidental mentions (`mentor interns`, `prior internship experience`, `unpaid leave`, `faculty of engineering`).
     - Enhanced `parseMonthlySalary` for LPA/lakhs and `k` notation; guarded `matchesTargetLocation` against negated remote (`not remote`, `no work from home`) and foreign countries when targeting `India`.

### `v1.2.4` — Job Description Sync & Experience Parser Fix
- **Date**: December 24, 2026 (10:55 IST)
- **Files Modified**: `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`.
- **Root Cause Solved:**
  - `waitForJobDetails` queried `document.querySelector('[data-jk="..."]')` instead of scoping strictly to the right-side pane, which always matched the left-side clicked card immediately at 400ms and returned the previous job's stale description (and apply button), while still saving the new card's `jk`/URL. It also had an 800ms early exit and returned stale `#jobDescriptionText` on timeout.
  - `parseExperienceRequirement` immediately returned `0` whenever words like `fresher`, `entry level`, `intern`, or `trainee` appeared anywhere in the pane, returned on the very first match of the first regex instead of evaluating all requirements, and missed common Indeed formats (`Total work: 3 years (Required)`, `3+ years of proven/work/hands-on/industry experience`, `3+ yrs exp`, `year(s)`, `more than 2 years`, `> 2 yrs`, `min 3 yrs`, `Years of experience: 3+`, worded numbers).
  - `isSeniorRoleTitle` used `\bsr\.\b` / `\bjr\.\b`, which always failed in JS regex after a non-word period character.
- **What Was Added / Updated:**
  1. **🔒 Verified Right-Side Pane Synchronization**: Snapshots the previous pane before clicking, scopes job-key lookup strictly inside the right-side pane (plus same-origin `iframe#vjs-container-iframe` support), checks `jk`, URL `?vjk=`, normalized title/company, and content-change signatures, retries one missed click, and falls back to same-origin `/viewjob?jk=...` fetch. Unverified/unloaded jobs are safely skipped instead of evaluated against stale or empty text, and fetched fallbacks never click stale pane buttons.
  2. **🧠 Strict Multi-Match Experience Parser**: Normalizes unicode spaces/dashes/quotes and structured HTML lines (excluding recommendation/review noise), evaluates all experience mentions across the entire job details and description, separates hard requirements from structured `(Preferred)` vs optional prose (`is a plus`, `bonus`), skips company-history/age/bond/education false positives, handles `more than N years` strictly, supports ranges, abbreviations, worded numbers, and checks fresher indicators only when no explicit required experience exists.
  3. **👔 Seniority Regex Fix & Clear Logs**: Fixed `Sr.`/`Sr`/`Jr.` word-boundary matching, guarded `userYearsExp` numeric coercion, and logged the exact matched requirement phrase when skipping.

### `v1.2.3` — Atomic Scanned Accounting & Instant Halt Fix
- **Date**: December 8, 2026 (20:52 IST)
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`.
- **Root Cause Solved:**
  - `processJobCard` previously incremented `scanned: 1` at card entry before `waitForJobDetails` and `executeIndeedApplication`, and did not check `isHalted` inside/after `waitForJobDetails`. Stopping mid-card could both evaluate an extra card seconds after Stop (`⏹ Session halted by user request` followed by `Inspecting`/`Skipped`) and leave `Scanned > Applied + Saved + Skipped`.
  - Additionally, `runCrawlLoop` set `isRunning = true` only after `CHECK_CRAWLER_TAB` resolved, allowing duplicate startup races, and `renderDropoffAnalytics` lacked the `senior` skip category.
- **What Was Added / Updated:**
  1. **⚖️ Atomic `Scanned` + Outcome Accounting**: `scanned: 1` is now emitted only inside the exact same queued `background.js` transaction as `applied: 1`, `saved: 1`, or `skipped: 1` (preventing `Scanned` from ever diverging from `Applied + Saved + Skipped`).
  2. **⏹ Instant Mid-Card Halt**: Added `isHalted` abort checks inside and right after `waitForJobDetails`, skipped saving `⚠️ Incomplete: halted`, and added `isStartingCrawl` lock in `runCrawlLoop`.
  3. **📊 Popup Accounting & Drop-Off Polish**: Added `senior` skip category to `renderDropoffAnalytics`, preserved `0` for experience/salary inputs, and fixed filtered delete indexing in Saved/Applied lists.

### `v1.2.2` — Applied Job Counting & SmartApply Cross-Tab Tracking Fix
- **Date**: December 8, 2026 (20:40 IST)
- **Files Modified**: `scripts/background.js`, `scripts/matcher.js`, `scripts/form-filler.js`, `scripts/applier.js`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`.
- **Root Cause Solved:**
  - Live Indeed now renders the `"Apply with Indeed"` action as a `<a data-testid="viewjob-indeed-apply" target="_blank" href="https://smartapply.indeed.com/...">` link that opens a new tab instead of an in-page modal or iframe.
  - `applier.js` waited only on local modal/iframe selectors in the search tab and timed out after 18s as `unresolved_fields`, auto-saving applied jobs as `⚠️ Incomplete` instead of counting them as `Applied ✅`.
  - Meanwhile, `form-filler.js` filled and submitted applications on `smartapply.indeed.com` without ever reporting `JOB_APPLIED`, `applier.js` attempted to crawl inside `smartapply.indeed.com` and hijacked `session.tabId`, top-frame `form-filler.js` intercepted `IA_FILL_AND_ADVANCE` ahead of iframes, and concurrent storage writes (`persistProcessedJk` vs `updateSessionStats`) could overwrite `autoApplySession.stats`.
- **What Was Added / Updated:**
  1. **🔗 Cross-Tab SmartApply Coordination**: `applier.js` registers `PREPARE_APPLICATION` before clicking Apply, `background.js` tracks spawned `smartapply.indeed.com` / `secure.indeed.com` tabs via `chrome.tabs` listeners (`onCreated`, `onUpdated`, `onRemoved`), prevents crawler adoption of apply/auth tabs, provides a popup-blocker fallback (`OPEN_APPLY_TAB`), and closes & refocuses the search tab once applied.
  2. **✅ Autonomous & Manual Submission Counting in `form-filler.js`**: Added `isApplyPageContext`, `isAuthOrLoginPage`, strengthened `isApplicationSubmitted`, post-submit polling (`startPostSubmitWatcher`), manual submit click capture, and deduplicated `JOB_APPLIED` reporting with `sessionStorage` metadata persistence across multi-step `smartapply` reloads.
  3. **🔒 Serialized Storage Queue & Clean Incomplete Cleanup**: Added `enqueueStorageOp` in `background.js`, moved `processedJks` updates into `MARK_PROCESSED_JK`, awaited message acknowledgments in `applier.js`, and cleaned up any stale `⚠️ Incomplete` entry when a job completes.
  4. **🪟 Unmasked Iframe Messaging**: Top-frame `form-filler.js` skips `IA_FILL_AND_ADVANCE` / `IA_CHECK_STATUS` when an application iframe is active or no local apply container is mounted.

### `v1.2.1` — Crawler Tab Lock Auto-Adoption & Unfreeze Fix
- **Date**: October 1, 2026 (23:45 IST)
- **Commits**: `fix(crawler): v1.2.1 - resilient crawler tab authentication, auto-adoption, and unfreeze loop`
- **Files Modified**: `scripts/background.js`, `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - The crawler froze immediately after page load on `Resuming active auto-apply session on page load...` without scanning any cards (`Scanned: 0`).
  - Rigid tab-lock validation in `CHECK_CRAWLER_TAB` strictly checked `session.tabId === sender.tab.id`. Because `handleStartAutoApply` previously queried only `/jobs*` URLs, it failed to identify the user's active Indeed tab and spawned a separate tab in the background. The user's active tab was permanently rejected as an unauthorized crawler tab and remained idle forever.
  - Furthermore, `CHECK_CRAWLER_TAB` in `applier.js` used a restrictive 2.5s timeout. If the MV3 service worker was slow to wake up or the page was heavy, the promise resolved with `isAllowed: false` and silently killed the crawler loop without retrying.
- **What Was Added / Updated:**
  1. **🎯 Active Indeed Tab Prioritization**: `handleStartAutoApply` now queries the active tab in the current window first. If the user is already on Indeed, that tab is directly updated and registered as `session.tabId`, eliminating redundant tab creation and ID mismatch.
  2. **🔄 Self-Healing Tab Auto-Adoption**: Upgraded `CHECK_CRAWLER_TAB` in `background.js`: if an active Indeed tab connects to a running session, the background service worker automatically adopts it as the session crawler tab (even if the tab ID changed or the previous tab was closed).
  3. **🛡️ Resilient Authentication Timeout & Retry**: Extended timeout in `applier.js` to 5 seconds with a safe fallback to `isAllowed: true` if the service worker takes longer to wake up. Added a 3-second automatic retry loop if another tab is momentarily active, ensuring the crawler never stalls permanently.

### `v1.2.0` — Unified Multi-Role Search (Exact As Typed, No "OR")
- **Date**: September 17, 2026 (12:55 IST)
- **Commits**: `fix(search): v1.2.0 - search all target roles simultaneously without OR or splitting`
- **Files Modified**: `scripts/background.js`, `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - The extension was previously splitting comma-separated queries into a queue and sending only the first element (`queryQueue[0]`) to Indeed, causing only 1 role (`Data Analyst`) to show in Indeed's search bar.
  - An earlier attempt to format the query injected uppercase boolean `OR` (`Data Analyst OR MIS Analyst OR MIS Executive`), which the user rejected.
  - The user explicitly requested: **"Search all 3 at once without 'OR'"**.
- **What Was Added / Updated:**
  1. **🎯 Exact Search Query Transmission**: The extension now takes the entire "Target Job Title / Keywords" input (e.g. `Data Analyst, MIS Analyst, MIS Executive`) and directly encodes and transmits it to Indeed's search URL without splitting, truncating, or modifying with `OR`.
  2. **🔍 Authentic Multi-Role Search Bar Display**: Indeed's search input `#text-input-what` now displays the user's exact input (`Data Analyst, MIS Analyst, MIS Executive`) cleanly and all at once.
  3. **⚡ Seamless Unified Crawler Loop**: The crawler processes the combined search results feed naturally, evaluating matching jobs and auto-applying up to the target job limit (`maxJobs`) with real-time stats and dynamic floating status pill.

### `v1.1.9` — Sequential Multi-Role Rotation (No "OR" in Search Bar)
- **Date**: September 17, 2026 (12:05 IST)
- **Commits**: `fix(search): v1.1.9 - seamless per-role sequential rotation without boolean OR in search bar`
- **Files Modified**: `scripts/background.js`, `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - Formatting multi-role targets with boolean `OR` (`Data Analyst OR MIS Analyst OR MIS Executive`) physically placed literal `"OR"` words into Indeed's search input box (`[ 🔍 Data Analyst OR MIS Analyst OR MIS Executive ]`). This was visually unnatural, clunky, and not what the user intended.
  - The crawler previously lacked dynamic per-role quota partitioning, meaning it either searched only the first role until quota completion, or forced an artificial `OR` query.
- **What Was Added / Updated:**
  1. **🚫 Removed Boolean OR**: Completely eliminated `formatIndeedSearchQuery` and literal `OR` combinations. Indeed's search box now strictly displays clean, authentic single titles (`Data Analyst`, then `MIS Analyst`, then `MIS Executive`).
  2. **⚖️ Dynamic Sequential Quota Engine**: The session target (`maxJobs`) is dynamically distributed across all entered roles:
     $$\text{perRoleGoal} = \left\lceil \frac{\text{maxJobs} - \text{totalProcessed}}{\text{rolesRemaining}} \right\rceil$$
     If an earlier role has limited postings (or exhausts its pages), remaining roles automatically absorb the needed balance to ensure the user's overall goal is met.
  3. **🔄 Automatic Role Progression**: When a role reaches its quota (`roleProcessed >= perRoleGoal`), runs out of pages (`!hasNext`), or reaches its scan ceiling, the crawler smoothly signals `QUERY_RESULTS_FINISHED` with `fromQueryIndex` protection. The background service worker updates `session.currentQueryIndex` and navigates Indeed to the next clean role URL.
  4. **💬 Real-Time Corner Pill & Log Stream**: Floating pill dynamically displays `🔄 Rotating to: [Next Role]...`, and the live activity log clearly reports per-role start, quota attainment, and queue advancement.
  5. **🎯 Unified Completion**: The entire session completes cleanly (`SESSION_COMPLETED`) once the overall target is reached or all queued roles have been exhaustively searched.

### `v1.1.8` — Multi-Role Boolean OR Search Query Fix
- **Date**: September 17, 2026 (11:40 IST)
- **Commits**: `fix(search): v1.1.8 - format multi-role targets with boolean OR for unified Indeed search`
- **Files Modified**: `scripts/background.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - When users entered multiple comma-separated job roles in "Search Target" (e.g. `Data Analyst, MIS Analyst, MIS Executive`), `handleStartAutoApply` split the string into a queue and sliced off everything after the first comma, passing ONLY `queryQueue[0]` (`"Data Analyst"`) to Indeed in the search URL `?q=Data%20Analyst`.
  - On Indeed, the top search bar only showed the first role (`Data Analyst`), leaving the other roles completely unsearched. Furthermore, because common roles like "Data Analyst" have 50+ pages of results, the queue never advanced to the remaining roles before the session target was hit.
- **What Was Added / Updated:**
  1. **🔍 Boolean OR Query Formatter (`formatIndeedSearchQuery`)**: Comma/semicolon separated role titles (e.g. `Data Analyst, MIS Analyst, MIS Executive`) are now automatically combined with boolean `OR` (`Data Analyst OR MIS Analyst OR MIS Executive`).
  2. **🌐 Unified Simultaneous Search on Indeed**: The generated search URL now passes all roles combined via boolean `OR` to Indeed's search engine (`?q=Data%20Analyst%20OR%20MIS%20Analyst%20OR%20MIS%20Executive`). Indeed's search bar visibly shows all roles, and Indeed's results feed immediately serves jobs matching any of the specified roles in a single unified session.
  3. **📋 Clear Session Logging**: Logs the full search query and role breakdown at session startup: `🚀 Auto-Apply session started for "Data Analyst OR MIS Analyst OR MIS Executive" (3 roles: Data Analyst, MIS Analyst, MIS Executive) in "India"`.

### `v1.1.7` — Dynamic Floating Status Pill & Scan Limit Expansion
- **Date**: September 16, 2026 (23:15 IST)
- **Commits**: `fix(applier): v1.1.7 - dynamic floating pill stats and expand scan limit ceiling`
- **Files Modified**: `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - In `scripts/applier.js` line 745, the completion notification on the floating corner pill was hardcoded as `'🎉 Completed 25 jobs!'` rather than dynamically reading the actual processed job count. Regardless of whether 5, 17, or 50 jobs were processed, it always displayed "Completed 25 jobs!".
  - In `scripts/applier.js` line 742, an internal safety condition `currentStats.scanned >= (maxJobs * 3)` prematurely stopped the crawler when total scanned jobs reached 150 (3 × 50). Because Indeed jobs often require >1 year experience or get skipped by filters, scanning only 150 cards yielded only 17 processed jobs before stopping.
- **What Was Added / Updated:**
  1. **📊 Dynamic Floating Pill Text**: `updateFloatingPill` now displays exact live counts: `🎉 Completed ${totalProcessed} jobs (${currentStats.applied} applied, ${currentStats.saved} saved)!` upon reaching target goals, and `🏁 Finished: ...` if the scan limit or end of pages is reached.
  2. **🚀 Expanded Scan Safety Ceiling**: Upgraded the scan multiplier from restrictive 3× (150 cards) to 10× (`Math.max(500, maxJobs * 10)`) or `settings.maxScannedJobs`, allowing sessions with strict filters to comfortably reach user-defined targets (e.g. 50 jobs) without premature cut-off.
  3. **🎯 Distinct Goal vs. Scan Limit Logging**: Differentiated session completion logs between `🎯 Session goal reached (${totalProcessed}/${maxJobs} jobs processed)` and `🏁 Scan limit reached (${currentStats.scanned} scanned, ${totalProcessed} processed)`.

### `v1.1.6` — Checkbox Engine, Salary Matcher & Interaction Unfreeze
- **Date**: September 16, 2026 (00:05 IST)
- **Commits**: `fix(filler): v1.1.6 - support checkbox groups, fix textarea salary matching, and eliminate interaction freeze`
- **Files Modified**: `scripts/form-filler.js`, `scripts/matcher.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - In `v1.1.5`, a heavy-handed global user interaction freeze (`window._speedfillUserInteracting` with a 3-second lock on document `mousedown`) was introduced. Because Indeed's entire application wizard has `role="dialog"`, ANY click (including clicking "Continue" from the previous step) stamped question groups with `dataset.speedfillUserEdited = 'true'` and set `_speedfillUserInteracting = true`. When the new step loaded, `fillCurrentForm` immediately aborted, leaving all textareas (such as `Please share your current salary *` and `Please share your expected salary *`) completely empty.
  - Furthermore, Indeed error spans (`❗ Answer this question to continue.` / `❗ Choose an option to continue.`) were queried as fallbacks in `getElementLabelText`, polluting field label detection and corrupting matching against the profile and screening Q&A bank.
  - Lastly, `form-filler.js` only supported `input[type="radio"]` and completely lacked support for checkbox groups (`input[type="checkbox"]` like "Shift availability" / "Rotating Shift", agreements, and terms).
- **What Was Added / Updated:**
  1. **🧊 Complete Elimination of Global Interaction Freeze**: Completely removed `window._speedfillUserInteracting` and the document-level `mousedown` listener. Interaction protection is now strictly scoped per input element (`e.target.dataset.speedfillUserEdited = 'true'` on focus/input/change).
  2. **🛡️ Clean Non-Empty Field Preservation**: An input or textarea is strictly protected by `if (currentVal !== '') return;` and `if (document.activeElement === input) return;`. Empty inputs are freely and cleanly auto-filled without interference, while filled fields and user-edited fields are never overwritten.
  3. **☑️ Full Checkbox Group Support (`handleCheckboxGroups`)**: Implemented detection and auto-checking for shift availability questions (`Rotating Shift`, `Day Shift`, `Flexible`, etc.), agreement/consent checkboxes (`agree`, `certify`, `acknowledge`), Q&A bank keyword matching, and required fallback selection.
  4. **⚡ Native Checkbox Setter (`setNativeCheckboxRadio`)**: Added React synthetic event dispatcher for checkboxes and radios in `scripts/matcher.js` (`descriptor.set.call(el, checked)` + `click`, `input`, `change` events).
  5. **🧹 Validation Error Filtering in Label Detection**: Added `isErrorOrAlertElement` in `scripts/matcher.js`. Strips transient error messages (`❗ Answer this question to continue.`, `Choose an option to continue.`, `.ia-Questions-item-error`, `[role="alert"]`) from label extraction so questions are cleanly matched.
  6. **💰 Expanded Salary Phrasing & Safe Fallback**: Added explicit compound phrases for current salary (`"please share your current salary"`, `"what is your current salary"`) and expected salary (`"please share your expected salary"`). Added safe fallback to current salary if expected salary is not separately configured in the profile.
  7. **🚨 Checkbox Group Validation in Advance Checks**: Updated `checkUnmatchedUnfilledFields` to verify required checkbox groups, preventing premature advance before checkboxes are checked.

### `v1.1.5` — Anti-Overwrite Protection & Smart Datepicker Conversion
- **Date**: September 15, 2026 (23:05 IST)
- **Commits**: `fix(filler): v1.1.5 - ironclad anti-overwrite protection for user-edited fields and datepicker date conversion`
- **Files Modified**: `scripts/form-filler.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - When the screening Q&A bank matched "When are you available to start? *" to `"Immediate to 15 Days"`, the text was injected into a date picker field. Because Indeed requires a date, the field failed validation and the user opened the calendar popover to select a valid date.
  - However, every time the user clicked on the calendar dropdown or attempted to edit the field, the DOM mutation re-triggered `fillCurrentForm()`. Since `document.activeElement` shifted to the calendar popover or button, `fillCurrentForm` repeatedly overwrote the user's selection with `"Immediate to 15 Days"`, trapping the user in a continuous rewrite loop.
- **What Was Added / Updated:**
  1. **🛡️ Non-Empty Field Preservation Guard**: `fillCurrentForm` now checks `currentVal !== ''`. If an input already contains a value (whether previously auto-filled, selected from a picker, or typed), it is strictly skipped and NEVER overwritten on subsequent DOM mutations.
  2. **🔒 Instant Capture-Phase User Interaction Locking**: Attached capture-phase listeners (`focusin`, `mousedown`, `pointerdown`, `keydown`) across the application container and document. The instant a user clicks a calendar icon, touches a field, or interacts with a datepicker popover, the input and its question wrapper are stamped with `dataset.speedfillUserEdited = 'true'` and a 3-second global lock (`window._speedfillUserInteracting = true`) prevents any background auto-filling.
  3. **📅 Smart Date Picker Detection & Conversion**: Added `isDateField` detecting `input[type="date"]`, `[aria-haspopup="dialog"]`, calendar icons/buttons, and date placeholders. When a date field is matched, text answers like "Immediate to 15 Days" are automatically converted into valid date strings (e.g. `15/09/2026` or `YYYY-MM-DD`) matching the field format, preventing invalid input states.
  4. **🎯 Question Group Activity Guard**: If `document.activeElement` is located anywhere inside the question wrapper (such as a calendar popover, time/date grid, or month dropdown), the field is protected from auto-fill updates.

### `v1.1.4` — Autonomous Multi-Step Form Filler & Modern Resume Auto-Advance
- **Date**: September 15, 2026 (22:30 IST)
- **Commits**: `feat(filler): v1.1.4 - autonomous multi-step form filler, modern resume/CV preview auto-advance, interactive QA learner, and submit monitor`
- **Files Modified**: `scripts/form-filler.js`, `scripts/applier.js`, `scripts/background.js`, `scripts/content.css`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **Root Cause Solved:**
  - In earlier versions, `scripts/form-filler.js` was passive and lacked self-advancing mutation observation.
  - On Indeed's newer embedded PDF document preview (showing "⚙️ CV options" and a "Continue" button with 0 input fields), the extension failed to recognize the viewer and sat idle until the crawler timed out after 8 seconds and aborted the application.
  - Furthermore, MV3 `chrome.tabs.sendMessage` without frame options delivered messages only to `frameId: 0`, leaving subframe wizards without advance instructions.
- **What Was Added / Updated:**
  1. **📄 Modern CV / Resume Preview Detection**: Updated `handleResumeStep` to recognize both legacy resume radio cards and Indeed's modern embedded PDF document preview with "⚙️ CV options" (`button[aria-label*="cv" i]`, `[class*="cv-options"]`, `[class*="document-viewer"]`). With 0 screening questions present, it automatically triggers `clickContinueButton(appContainer)` after a human-like delay (600ms).
  2. **⚡ Autonomous MutationObserver Engine**: `scripts/form-filler.js` now runs with active DOM mutation observation in both top window and application iframes (`all_frames: true`). Every step transition automatically triggers field filling, radio answering, select options matching, and intermediate advancement.
  3. **💾 Interactive 1-Click "Save to SpeedFill" Button**: Ported from `Indeed/Extension`. When a user manually answers or adjusts an unrecognised question in an active application, the extension injects a styled `💾 Save to SpeedFill` button (`.speedfill-save-btn`) that instantly saves the question keywords and answer into `userProfile.screening` in persistent storage and immediately resumes auto-advance.
  4. **🎯 Enabled-State Submit Monitor**: Added `monitorCaptchaAndSubmit(container)` polling at 150ms intervals. As soon as Indeed enables the final "Submit your application" button, it triggers synthetic click and records the application.
  5. **🛡️ Job Submission Deduplication**: Added deduplication guard in `handleJobApplied` (`scripts/background.js`) to prevent duplicate counts or logs if both the iframe filler and the parent crawler confirm completion.
  6. **🎨 Injected Stylesheet**: Added `scripts/content.css` to `manifest.json` content scripts for field warning outlines (`.speedfill-warning`), green field highlights (`.speedfill-highlight`), and save buttons (`.speedfill-save-btn`).
  7. **⏱️ Enhanced Crawler Coordination**: Expanded `executeIndeedApplication` in `scripts/applier.js` to allow up to 18 steps and 20+ seconds per question to accommodate interactive user answers or slow-loading subframes without prematurely aborting.

### `v1.1.3` — Countrywide India & City Alias Location Matching
- **Date**: September 11, 2026 (16:35 IST)
- **Commits**: `fix(matcher): enable countrywide India matching and Delhi/NCR city aliases in strict location filter`
- **Files Modified**: `scripts/applier.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. **🇮🇳 Countrywide India Search Matching**: Resolved an issue where searching with `targetLocation: "India"` caused on-site jobs in Bengaluru, Pune, Mumbai, etc., to be skipped as "Outside Target Location" (accounting for 45% of total skips in earlier runs) because Indeed India cards omit the explicit country name "India". Setting location to "India" or "All India" now treats all valid Indian cities on `in.indeed.com` as matches.
  2. **🏙️ Delhi NCR Regional Aliases**: Added bidirectional alias resolution between `Delhi`, `NCR`, `Gurgaon`, `Gurugram`, and `Noida` so jobs in the National Capital Region match regardless of the exact suburb named on the job posting.

### `v1.1.2` — Math Balancing & Incomplete Application Auto-Save
- **Date**: September 11, 2026 (15:15 IST)
- **Commits**: `fix(accounting): auto-save incomplete applications to prevent lost opportunities and ensure mathematical balance`
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. **📋 Auto-Save Incomplete Applications**: When an "Apply with Indeed" multi-step wizard cannot auto-complete (e.g. unhandled employer question or step limit), the job is now automatically saved into `Saved Jobs` with the exact diagnostic reason (e.g. `⚠️ Incomplete: Unresolved Questions`). This ensures matched jobs that passed all user filters are never lost and can be manually submitted in 30 seconds.
  2. **⚖️ 100% Mathematical Accounting Balance**: Resolved the discrepancy where failed applications were scanned but never credited to applied, saved, or skipped. With incomplete jobs recorded in `Saved Jobs`, the relationship $\mathbf{\text{Scanned} = \text{Applied} + \text{Saved} + \text{Skipped}}$ holds with complete mathematical precision.
  3. **🛡️ Crawler Loop Exception Guard**: Added safety catch in `runCrawlLoop` so any unexpected card inspection errors immediately record `skipped: 1 (reason: unrecognized)` instead of leaving dangling scanned counts.
  4. **🔄 Reliable Session Counter Updates**: Updated `handleSaveJob` in the service worker to consistently trigger `saved: 1` session stat increments even when updating existing saved jobs.
  5. **🎨 High-Visibility Incomplete Badge**: Styled saved jobs requiring manual attention with a distinctive coral/red warning badge (`rgba(239, 68, 68, 0.15)`) in the Saved Jobs tab.

### `v1.1.1` — Layout Spacing & Drop-off Reconciliation
- **Date**: September 11, 2026 (13:00 IST)
- **Commits**: `fix(ui): eliminate drop-off height void, auto-size history table, refine nav tab spacing, and reconcile drop-off analytics`
- **Files Modified**: `popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. **🎯 Eliminated Empty Void in Filter Drop-off Card**: Separated `.logs-dropoff-card` from `.logs-details-card` with dynamic `height: auto; max-height: 165px;`. When empty or showing few categories, it now takes only ~45–70px instead of forcing a fixed 235px void.
  2. **📐 Auto-Sizing Historical Activity Breakdown Card**: Changed `.logs-details-card` from fixed `height: 235px` to responsive `min-height: 110px; max-height: 215px; height: auto;`, preventing empty dark blocks beneath monthly tables while keeping long tables scrollable.
  3. **📋 Condensed Saved Tab Header & Equal Nav Margins**: Changed Tab 3 header from `📋 Saved & Applied [40 / 0]` to `📋 Saved [40]` (with subview tabs handling granular counts), preventing the tab bar from overflowing or pushing other tabs against screen edges.
  4. **🔄 Skip Metric Reconciliation**: Updated `renderDropoffAnalytics(reasons, totalPeriodSkipped)` across Daily, Weekly, Monthly, and Yearly views. Any skips from legacy sessions prior to fine-grained categorization are cleanly captured as `⏳ Prior / General Filters`, ensuring the drop-off count matches the summary table.
  5. **🎨 Compact Padding & Breathing Room**: Reduced vertical paddings on `.tab-content-area` (10px 12px), `.tab-pane` gap (8px), `.metric-card` (8px 6px), and `.period-selector-card` (8px 10px) so the entire Logs dashboard (selector, progress, 4 metric cards, drop-off breakdown, and table) fits gracefully with minimal scroll.

### `v1.1.0` — Major Productivity & Intelligence Suite
- **Date**: September 11, 2026 (12:45 IST)
- **Commits**: `feat(suite): screening QA bank, applied jobs tracker, drop-off analytics, easy-apply mode, company blacklist, audio chimes, search queue`
- **Files Modified**: `popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `scripts/applier.js`, `scripts/form-filler.js`, `scripts/background.js`, `manifest.json`, `CHANGELOG.md`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. **🧠 Screening Q&A Bank Manager**: Interactive UI under the Profile tab to view, add, edit, or delete question & answer pairs stored in `userProfile.screening`. Includes quick templates for Notice Period, Relocation, and Excel/SQL proficiency.
  2. **📋 Applied Jobs Tracker**: Added a segmented view inside Tab 3 (`[ 📋 Saved Jobs ]` | `[ ✅ Applied Jobs ]`) to review all submitted jobs, application dates, company names, direct links, and a dedicated CSV export.
  3. **🎯 Filter Drop-off Analytics**: Detailed breakdown card in the Logs tab showing exact counts and percentages for why jobs were skipped (`Experience > 1 yr`, `Salary < ₹27k`, `Negative Keywords`, `Location Mismatch`, `Blocked Company`, `Easy Apply Mode`).
  4. **⚡ Easy Apply Only Mode**: Added a toggle in Rules & Filters to skip Company Website jobs automatically without saving them.
  5. **🏢 Blocked Companies Blacklist**: Added a customizable company name blacklist (e.g. `TeamLease, Quess Corp`) to automatically skip third-party staffing agencies and consultancies.
  6. **🔔 Synthesized Audio Chimes**: Web Audio API two-tone synthesizer (587Hz -> 880Hz) alerting users when CAPTCHA or manual verification is required.
  7. **🔄 Multi-Role Search Queue**: Supports comma-separated job titles in target search (e.g. `MIS Analyst, Data Analyst, Operations Analyst`), automatically advancing to the next role when search results finish.
  8. **📜 CHANGELOG.md**: Permanent chronological documentation ledger for tracking updates.

---

### `v1.0.8` — Navigation Tab Equal Spacing & Weekday Names
- **Date**: September 11, 2026 (11:56 IST)
- **Commit**: `a25214a`
- **Files Modified**: `popup/popup.css`, `popup/popup.js`, `manifest.json`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. Expanded popup body width to **500px × 600px** and updated `.nav-tabs` to `justify-content: space-between` with natural button sizing (`flex: 0 0 auto`). This eliminated uneven spacing where the first three tabs were congested while the right two tabs had large empty voids.
  2. Updated the Weekly breakdown table in the Logs tab to include the 3-letter weekday name alongside relative labels: **`Today, Fri (Sep 11)`** and **`Yesterday, Thu (Sep 10)`**.
  3. Updated Daily period header to display the day of the week: **`Today, Fri (Sep 11, 2026)`**.
  4. Optimized `.logs-details-card` height to 235px so all 7 weekly days and total footer fit without clipping.

---

### `v1.0.7` — Logs & Historical Analytics
- **Date**: September 11, 2026 (11:45 IST)
- **Commit**: `3f03d36`
- **Files Modified**: `popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `scripts/background.js`, `manifest.json`, `walkthrough.md`.
- **What Was Added / Updated:**
  1. Inserted a new dedicated **`📊 Logs`** tab to the right of `📋 Saved Jobs` (between Saved Jobs and Profile).
  2. Implemented time-bucketed analytics across **Daily**, **Weekly**, **Monthly**, and **Yearly** intervals for all core metrics: Scanned, Applied ✅, Saved 📋, Skipped ⏭️, and Session Progress.
  3. Persisted metrics in `chrome.storage.local` under `analyticsHistory` (keyed by `YYYY-MM-DD`) and `sessionHistory`.
  4. Added **Auto-Seed Protection**: automatically imports existing session stats into today's bucket so prior runs are preserved upon update.
  5. Added **Export CSV** and **Clear History** functions.

---

### `v1.0.6` — Notification Icon URL Resolution
- **Date**: September 10, 2026 (16:27 IST)
- **Commit**: `40b8411`
- **Files Modified**: `scripts/background.js`, `manifest.json`.
- **What Was Fixed:**
  - Replaced relative icon paths with canonical `chrome.runtime.getURL('icons/icon48.png')` and wrapped notification calls with `chrome.runtime.lastError` error callbacks to eliminate Chromium's `Unable to download all specified images` error on the extensions management page.

---

### `v1.0.5` — Negative Keywords Word-Boundary Blacklist
- **Date**: September 10, 2026 (16:15 IST)
- **Commit**: `6360802`
- **Files Modified**: `scripts/matcher.js`, `manifest.json`.
- **What Was Fixed:**
  - Replaced raw `.includes()` substring negative keywords checks with exact word-boundary regular expressions (`\b(?:intern|interns|internship)\b`). This fixed false skips where Amazon job descriptions containing "Internet" or "internal datasets" were mistakenly classified as internships.

---

### `v1.0.4` — Tab Lock Isolation & Stuck-Step Recovery
- **Date**: September 10, 2026 (11:15 IST)
- **Commit**: `e54c54c`
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `scripts/form-filler.js`, `manifest.json`.
- **What Was Fixed:**
  - Implemented `CHECK_CRAWLER_TAB` authentication to prevent secondary Indeed tabs from interfering with active crawlers.
  - Unmasked child iframe form-filler responses by suppressing top-frame interception of `IA_FILL_AND_ADVANCE`.
  - Added intelligent stuck-step detection that gracefully closes modals to continue with other jobs if complex manual questions are encountered.

---

### `v1.0.3` — Card Synchronization & Robust Navigation
- **Date**: September 10, 2026 (10:45 IST)
- **Commit**: `b302843`
- **Files Modified**: `scripts/applier.js`, `manifest.json`.
- **What Was Fixed:**
  - Synchronized right-side detail pane reading with clicked card in `waitForJobDetails` to prevent evaluating cards against stale text from previous cards.
  - Added deduplication of nested card DOM elements and disabled-state checks on pagination buttons.

---

### `v1.0.2` — Recursion & Stack Overflow Fix
- **Date**: September 10, 2026 (10:30 IST)
- **Commit**: `b7a549c`
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `manifest.json`.
- **What Was Fixed:**
  - Eliminated infinite self-referential call stack recursion in `persistProcessedJk`.
  - Cleaned up session initialization to properly reset processed JK arrays on each run.

---

### `v1.0.1` — Cross-Frame Stability Fix
- **Date**: September 10, 2026 (10:20 IST)
- **Commit**: `764f2a9`
- **Files Modified**: `scripts/applier.js`, `scripts/background.js`, `manifest.json`.
- **What Was Fixed:**
  - Prevented non-top frames (iframes) from sending spurious `SESSION_COMPLETED` or session halt messages to background service worker.

---

### `v1.0.0` — Production Release
- **Date**: September 10, 2026 (10:00 IST)
- **Commit**: `64a52c2`
- **What Was Added:**
  - Negative keywords blacklist, strict location matching, floating in-page status pill with `[⏹ Stop]`, human delay jitter (1200ms–2100ms), and autonomous screening QA learning.

---

### `v0.1.0` – `v0.9.0` — Foundation & Engine Milestones
- Initial Manifest V3 architecture, field matcher engine, multi-step application form wizard, background orchestrator, popup dashboard, salary parsing, and experience evaluator.
