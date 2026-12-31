# 🎯 Indeed Auto-Applier

**An autonomous, local-first Chrome & Brave extension (Manifest V3) that filters Indeed postings, verifies external company job descriptions before saving, drives multi-step SmartApply wizards across tabs, and auto-learns screening Q&A rules as you apply.**

![Manifest V3](https://img.shields.io/badge/Manifest-V3-2557a7?style=flat-square)
![Version](https://img.shields.io/badge/Version-v1.3.6-10b981?style=flat-square)
![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla%20ES6%2B-f7df1e?style=flat-square&logo=javascript&logoColor=111)
![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Brave-4285f4?style=flat-square&logo=googlechrome&logoColor=fff)
![Build Step](https://img.shields.io/badge/Build%20Step-None-6b7280?style=flat-square)
![Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-16a34a?style=flat-square)

---

[Snapshot](#-executive-snapshot) • [Preview](#-preview) • [Capabilities](#-key-capabilities) • [Architecture](#-architecture) • [Engineering Highlights](#-engineering--hardening-highlights) • [Code Deep-Dives](#-technical-highlights) • [Guardrails](#-guardrails--limitations) • [Setup](#-repository-structure--local-setup)

---

## ⚡ Executive Snapshot

Automating job applications sounds like a 50-line script that clicks "Apply" and moves on. In practice, live Indeed breaks naive bots within minutes: React renders hidden ghost containers from previous wizard steps, clicking a card can leave the right-hand details pane showing the *previous* job's description, "Apply with Indeed" opens a separate `smartapply.indeed.com` tab, and blunt substring blacklists skip legitimate roles that say *"not a BPO or telecalling position."*

> **The Headline Twist:** The hardest engineering problem in Indeed Auto-Applier wasn't filling form inputs—it was **preventing false positives and accounting drift**. Every job passes through pane-key verification, external ATS extraction, negation-aware filtering, and a serialized MV3 storage queue so `Scanned = Applied + Saved + Skipped` stays exact even when you hit Stop mid-card.

| Metric | Value | Source |
| :--- | :--- | :--- |
| **Extension Version** | `v1.3.6` (Manifest V3) | `manifest.json` |
| **Recorded Releases** | 38 releases (`v0.1.0` → `v1.3.6`) | `CHANGELOG.md` |
| **Core JS Footprint** | 9,430 lines across 5 modules | `scripts/*.js`, `popup/popup.js` |
| **Automated Unit Tests** | 17 zero-dependency Node tests (`node tests/run-tests.js`) | `tests/run-tests.js` |
| **Popup Dashboard** | 5 tabs (`Auto-Apply`, `Rules & Filters`, `Saved`, `Logs`, `Profile`) | `popup/popup.html` |
| **Default Seed Q&A Rules** | 7 screening templates (extensible via auto-learning) | `data/default_profile.json` |
| **External Dependencies** | 0 (pure HTML, CSS, Vanilla JS, Chrome MV3 APIs) | `manifest.json` |

---

## 🖼 Preview

> Add screenshots to `assets/` using the filenames below to populate the GitHub preview gallery.

<img width="100%" alt="Indeed Auto-Applier — Auto-Apply Dashboard and live log stream" src="assets/popup-dashboard.png" />

<img width="100%" alt="Indeed Auto-Applier — Rules, Filters, and External JD Verification settings" src="assets/popup-rules.png" />

<img width="100%" alt="Indeed Auto-Applier — In-page floating status pill and Save to SpeedFill Q&A button" src="assets/in-page-overlay.png" />

---

## 🔍 Key Capabilities

### 1. External Company Site Verification Before Saving

*Why save a "company site" link blindly when half of them are expired, login-walled, or fail your experience filter once you read the real JD?*

| Feature | How It Works | Outcome |
| :--- | :--- | :--- |
| **Managed Verification Tab** | Opens external links in an isolated verification tab tracked under `pendingExternalCheck` | Automatically closes the tab and refocuses Indeed when done or stopped |
| **Multi-Source Extraction** | Reads JSON-LD `JobPosting` schema, major ATS selectors, and embedded iframes (Greenhouse, Lever, iCIMS) | Extracts full JDs even on client-rendered career pages |
| **Blocker Detection** | Flags expired/closed postings, Cloudflare/CAPTCHA walls, login gates, and generic careers pages | Configurable `unverifiedExternalAction`: `skip` or `save` for manual review |
| **URL Safety Guards** | Host-anchored `URL` parsing via `pickSafeExternalUrl` rejects `/rc/clk`, `/pagead/aclk`, `smartapply`, and non-`http(s)` links | Preserves valid third-party ATS URLs and saves `externalVerified: true` |

### 2. Multi-Stage Filtering & Experience Parsing

*A single missed negation—like skipping `"not hiring interns"` or `"exempt from night shifts"`—silently kills good matches.*

| Filter Stage | Behavior | Edge Cases Handled |
| :--- | :--- | :--- |
| **Experience Evaluator** | Scans all requirements across full structured details and descriptions, picking the strictest required minimum | Handles `3+ yrs exp`, `Total work: 3 years (Required)`, `more than 2 years`, worded numbers, and ignores company-history/age/education false positives |
| **Salary Floor** | Normalizes monthly, annual, `LPA`/`L.P.A.`, `k`, and hourly INR figures | Respects explicit monthly periods above ₹80,000, scrubs job IDs/calendar years, falls back to Indeed salary if external text is unparseable |
| **Negative Keywords** | Boundary-safe lookbehind/lookahead matching with clause-scoped negation suppression | Supports `C++`, `C#`, `.NET`, `ASP.NET`, hyphen/plural variants (`night-shift`, `call centre`), and suppresses incidental JD mentions |
| **Strict Location** | Supports countrywide `India` matching, city aliases (e.g., Delhi/NCR/Gurugram/Noida, Bengaluru/Bangalore), and remote checks | Blocks foreign remote listings (`Remote, United States`, `Remote - US`, `Remote, U.S.`) for `India` targets without falsely matching `"JOIN US"` |

### 3. Cross-Tab SmartApply & True Q&A Auto-Learning

*Manual answers shouldn't be re-typed on the next application—and they shouldn't disappear if you hit Continue without clicking Save.*

| Component | Behavior |
| :--- | :--- |
| **Cross-Tab Wizard Tracking** | Tracks `smartapply.indeed.com` and `secure.indeed.com` tabs via `PREPARE_APPLICATION` and `chrome.tabs` listeners (`onCreated`, `onUpdated`, `onRemoved`) |
| **Autonomous Form Filler** | Fills text, number, email, tel, url, date (`DD/MM/YYYY` conversion), `<select>`, radio groups, and checkbox groups while blocking opt-outs, marketing, and blacklisted night shifts |
| **Fixed `💾 Save to SpeedFill`** | Per-question ownership (`data-speedfill-owner`) works on `<input>`, `<textarea>`, `<select>`, radio/checkbox groups (using the group question header, not option labels), and custom React dropdowns while preserving `C++`, `C#`, `.NET`, and `Node.js` |
| **True Auto-Learning** | Automatically saves user-answered screening fields (including calendar/datepicker clicks) on auto-advance, auto-submit, manual `Continue`/`Next`/`Review`/`Submit` clicks, and confirmation sweeps via `UPSERT_QA_RULES_BATCH`; updates existing `source: 'auto'` rules without overwriting manual ones |
| **Boundary-Safe Reuse** | Both `matcher.js` and `form-filler.js` share aligned stop-words and match learned rules via word-boundary phrase checks (including `.NET`/`ASP.NET`) plus multi-word token overlap |

### 4. Atomic Accounting, Dashboard & Export

*If a crawler counts `Scanned` when it opens a card instead of when it records a final outcome, stopping mid-run breaks your numbers.*

- **Atomic Outcome Accounting:** `scanned: 1` is committed inside the exact same queued transaction as `applied: 1`, `saved: 1`, or `skipped: 1`.
- **5-Tab Popup Dashboard:** Live session controls, rules/filters editor, Saved/Applied jobs manager, Daily/Weekly/Monthly/Yearly logs with drop-off analytics, and Profile + Screening Q&A Bank manager.
- **CSV Export Hardening:** Exports saved/applied history with formula-injection neutralization plus `ExternalVerified` and `IndeedURL` columns.
- **In-Page Controls:** Floating status pill displays live stats and an instant `[⏹ Stop]` button with `textContent`-safe rendering.

---

## 🏗 Architecture

The extension runs entirely client-side inside Chrome/Brave Manifest V3 with a single serialized storage queue (`enqueueStorageOp`) in the background service worker preventing race conditions across concurrent tabs and popup edits.

```mermaid
flowchart LR
    Popup["Popup Dashboard (popup/popup.js)"] <-->|"Messages & storage.onChanged"| SW["Background Service Worker (scripts/background.js)"]

    subgraph Storage["Local Storage (Serialized Queue)"]
        Profile["userProfile & screening Q&A"]
        Session["autoApplySession & stats"]
        Lists["savedJobs, appliedJobs, analyticsHistory"]
    end

    SW <--> Storage

    SW -->|"Tab lock & lifecycle"| Search["Indeed Search Tab (scripts/applier.js)"]
    Search -->|"Pane sync + /viewjob fallback"| Filter["Unified Filter Suite (Exp / Salary / Location / Blacklist)"]
    Filter -->|"Company site link"| ExtTab["External Verification Tab (extractExternalJobPage)"]
    ExtTab -->|"Extracted JD JSON"| Filter
    Filter -->|"Apply with Indeed"| ApplyTab["SmartApply Tab / Iframe (matcher.js + form-filler.js)"]
    ApplyTab -->|"UPSERT_QA_RULE / UPSERT_QA_RULES_BATCH"| SW
    ApplyTab -->|"JOB_APPLIED / APPLICATION_STUCK"| SW
```

---

## 🛠 Engineering & Hardening Highlights

- **Verified Right-Side Pane Sync (`v1.2.4` → `v1.3.4`):** Eliminated stale-description reads by scoping `getPaneJobKey()` strictly inside the right-side pane (excluding similar/related job cards), adding same-origin `iframe#vjs-container-iframe` descent, snapshotting pre-click state, retrying missed clicks, and falling back to `/viewjob?jk=...` with structured failure diagnostics (`jk_mismatch`, `title_mismatch`, `captcha_challenge`, `http_403`, `timeout`).
- **Retryable Load Failures (`v1.3.4`):** Transient description-load failures are tracked in-memory via `unverifiedJksThisRun` instead of permanently persisted with `persistProcessedJk(jk)`, so future scans can retry them.
- **Full Audit & Auto-Learning Hardening (`v1.3.5`):** Merged top-level `autoApplierSettings` over `userProfile.autoApplierSettings` in `form-filler.js` so popup rules aren't ignored or reverted in `smartapply` tabs; added `data-speedfill-owner` tracking, nested choice-group guards, `source: 'auto'` updates, calendar click tracking, and synced `STOP_WORDS`; iterated all salary snippet candidates via `pickSalaryText()` and fixed `p.m.`/`p.a.`/decimal-hourly/mixed-period parsing; returned `submit_pending` until submission confirmation is visible; added `--bg-tertiary` and editable salary/LinkedIn/GitHub/education profile fields in the popup.
- **Serialized MV3 Storage Queue (`v1.2.2` → `v1.3.3`):** Routed `JOB_APPLIED`, `SAVE_JOB`, `MARK_PROCESSED_JK`, `DELETE_*`, `UPSERT_QA_RULE`, and `UPSERT_QA_RULES_BATCH` through `enqueueStorageOp` to prevent concurrent writes from clobbering session counters or Q&A rules.
- **Apply-Context Isolation & Submit Safety (`v1.3.3` → `v1.3.5`):** Stripped generic `'main'`/`'form'` container fallbacks, tightened `getAppContainer()` URL checks to `isApplyWizardUrl()`, gated form-filler actions behind `isApplyPageContext()`, put Screening Q&A ahead of default commute/relocate answers, guarded errored/standalone checkboxes against opt-outs and blacklisted shifts, enforced `autoSubmit: false` and `pauseOnUnmatchedFields`, and throttled DOM text CAPTCHA scans inside the 150ms monitor loop.
- **Auto-Learning & `Save to SpeedFill` Overhaul:** Fixed `<textarea>`/`<select>` empty-save bugs, checkbox header extraction, custom React dropdown tracking, `+#.` keyword stripping, and added deduplicated auto-learning on step advance and submit while protecting sensitive fields (`password`, OTP, Aadhaar/PAN/SSN, card/bank details, cover letters).

---

## 🔬 Technical Highlights

<details>
<summary><strong>1. Keyword Normalization & Boundary-Safe Q&A Reuse (<code>scripts/form-filler.js</code>)</strong></summary>

```js
// Preserve +, #, . for tech keywords like C++, C#, .NET, ASP.NET, Node.js
function normalizeQuestionKeywords(rawText) {
  if (!rawText) return '';
  let q = String(rawText)
    .replace(/choose an option to continue\.?/gi, ' ')
    .replace(/answer this question to continue\.?/gi, ' ')
    .replace(/\(\s*(?:required|optional)\s*\)/gi, ' ')
    .replace(/how would you rate your/gi, ' ')
    .replace(/what is your/gi, ' ')
    .replace(/do you have/gi, ' ')
    .replace(/[^a-zA-Z0-9+#. ]/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|\s)\.(?=\s|$)/g, '$1')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  return q.length > 100 ? q.slice(0, 100).replace(/\s+\S*$/, '').trim() : q;
}
```

</details>

<details>
<summary><strong>2. Atomic Batch Q&A Upsert in the Service Worker (<code>scripts/background.js</code>)</strong></summary>

```js
if (request.action === 'UPSERT_QA_RULES_BATCH' && Array.isArray(request.rules)) {
  enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['userProfile']);
    const prof = data.userProfile || {};
    const screening = Array.isArray(prof.screening) ? [...prof.screening] : [];
    const normKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const skipIfExists = request.skipIfExists !== false;
    const added = [];
    const updated = [];
    let changed = false;

    for (const rule of request.rules) {
      const keywords = String(rule?.keywords || '').replace(/\s+/g, ' ').trim();
      const answer = String(rule?.answer || '').replace(/\s+/g, ' ').trim();
      if (!keywords || !answer) continue;
      if (screening.some(i => normKey(i.keywords) === normKey(keywords) && normKey(i.answer) === normKey(answer))) continue;
      const kwIdx = screening.findIndex(i => normKey(i.keywords) === normKey(keywords));
      if (kwIdx !== -1) {
        if (skipIfExists && screening[kwIdx].source !== 'auto') continue;
        const entry = { keywords, answer };
        if (skipIfExists) entry.source = 'auto';
        screening[kwIdx] = entry;
        updated.push(entry);
      } else {
        const entry = { keywords, answer };
        if (skipIfExists) entry.source = 'auto';
        screening.push(entry);
        added.push(entry);
      }
      changed = true;
    }

    if (changed) {
      prof.screening = screening;
      await chrome.storage.local.set({ userProfile: prof });
    }
    return { success: true, screening, added, updated, changed };
  })
    .then(res => sendResponse(res))
    .catch(err => sendResponse({ success: false, error: err.message }));
  return true;
}
```

</details>

<details>
<summary><strong>3. Right-Side Pane Key Isolation (<code>scripts/applier.js</code>)</strong></summary>

```js
// Strictly inspect job key inside the right-side pane (never document-wide)
function getPaneJobKey(container, doc = document) {
  if (!container) return null;
  const directJk = container.getAttribute?.('data-jk');
  if (directJk) return directJk;

  const scopedSelectors = [
    '#indeedApplyButton',
    '[data-testid="viewjob-indeed-apply"]',
    '[data-testid="save-job-button"][data-jk]',
    'h2[data-testid="simpler-jobTitle"] a[href]',
    '[data-jk]'
  ];

  for (const sel of scopedSelectors) {
    for (const el of container.querySelectorAll(sel)) {
      if (el.closest?.('[data-testid*="similar" i], [class*="SimilarJobs" i], [class*="RelatedJobs" i], [class*="job_seen_beacon" i], .tapItem')) continue;
      const attrJk = el.getAttribute?.('data-jk');
      if (attrJk) return attrJk;
      const jkFromHref = extractJkFromUrl(el.getAttribute?.('href') || '');
      if (jkFromHref) return jkFromHref;
    }
  }
  return null;
}
```

</details>

---

## 🛡 Guardrails & Limitations

**Recommended operating habits**

- Start with a modest `maxJobsPerSession` (e.g., 15–25) and keep `pauseOnCaptcha` and `pauseOnUnmatchedFields` enabled while tuning your blacklist and Q&A bank.
- Review your **Profile → Screening Q&A Bank** periodically to refine or prune auto-learned rules so they stay broadly reusable across job titles.
- Use `verifyExternalJobs: true` when you want clean Saved Jobs lists free of expired or under-paying external postings; flip `easyApplyOnly: true` for fast Indeed-only runs.

**Known scope boundaries**

- **DOM selector dependency:** Indeed and third-party ATS platforms periodically change their markup or iframe structure, which may require updating selectors in `scripts/applier.js`, `scripts/form-filler.js`, or `scripts/background.js`.
- **No CAPTCHA bypassing:** When Cloudflare, reCAPTCHA, or login walls appear, the extension intentionally pauses and notifies you to resolve them manually.
- **Local-only storage:** All profiles, learned rules, logs, and job lists live inside `chrome.storage.local` in your browser profile—no backend server, cloud sync, or telemetry is used.
- **Manual browser testing + Node unit tests:** Run `node tests/run-tests.js` for fast regression checks on core parsers, matchers, and background storage handlers (zero dependencies); DOM/live-tab behavior is validated by reloading the unpacked extension in Chrome/Brave.

---

## 📂 Repository Structure & Local Setup

```text
Indeed-Auto-Applier/
├── manifest.json              # MV3 manifest (v1.3.6), permissions & content script wiring
├── CHANGELOG.md               # Chronological ledger of 38 releases (v0.1.0 → v1.3.6)
├── README.md                  # Project overview & setup guide
├── tests/
│   └── run-tests.js           # Zero-dependency Node unit test suite (17 checks)
├── data/
│   └── default_profile.json   # Starter profile, default settings & 7 screening Q&A rules
├── icons/                     # Extension icons (16px, 48px, 128px)
├── popup/
│   ├── popup.html             # 5-tab dashboard UI
│   ├── popup.css              # Popup styling
│   └── popup.js               # Dashboard controller, analytics, Q&A CRUD & CSV export
└── scripts/
    ├── background.js          # MV3 service worker, storage queue, tab tracking & external JD extractor
    ├── applier.js             # Search crawler, pane sync, experience/salary/location/blacklist filters
    ├── matcher.js             # Field & dictionary matcher, React native value setters
    ├── form-filler.js         # SmartApply wizard engine, Save to SpeedFill & auto-learning Q&A
    └── content.css            # Styles for injected buttons & floating status pill
```

### Load Locally in 3 Steps

1. Open **`chrome://extensions`** (Chrome) or **`brave://extensions`** (Brave) and enable **Developer mode** (top-right toggle).
2. Click **Load unpacked** and select this repository's root folder (the directory containing `manifest.json`).
3. Pin **Indeed Auto-Applier** to your toolbar, configure your **Profile** and **Rules & Filters**, and click **▶ Start Auto-Apply** from the **Auto-Apply** tab.

> Whenever you pull or edit code locally, click **Reload (↻)** on the extension card and refresh any open Indeed / `smartapply.indeed.com` tabs so updated content scripts attach cleanly.
