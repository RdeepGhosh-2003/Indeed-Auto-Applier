'use strict';

/**
 * Zero-dependency Node.js unit test suite for Indeed Auto-Applier core modules.
 * Run: node tests/run-tests.js
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// Minimal browser/MV3 stubs so extension scripts can load cleanly in Node
function createChromeStub(initialStore = {}) {
  const store = { ...initialStore };
  const listeners = { onMessage: [], onChanged: [], onCreated: [], onUpdated: [], onRemoved: [], onClicked: [], onInstalled: [] };
  const chrome = {
    runtime: {
      lastError: null,
      getURL: (p) => `chrome-extension://test/${p}`,
      sendMessage: (msg, cb) => {
        if (typeof cb === 'function') cb(null);
        return Promise.resolve(null);
      },
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) }
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          const list = Array.isArray(keys) ? keys : (keys ? [keys] : Object.keys(store));
          for (const k of list) {
            if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = structuredClone(store[k]);
          }
          if (typeof cb === 'function') { cb(out); return; }
          return Promise.resolve(out);
        },
        set: (obj, cb) => {
          for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
          if (typeof cb === 'function') { cb(); return; }
          return Promise.resolve();
        }
      },
      onChanged: { addListener: (fn) => listeners.onChanged.push(fn) }
    },
    tabs: {
      query: async () => [],
      get: async () => { throw new Error('no tab'); },
      create: async (opts) => ({ id: 999, url: opts.url }),
      update: async () => ({}),
      remove: async () => {},
      sendMessage: () => Promise.resolve(null),
      onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) }
    },
    windows: { update: async () => {} },
    notifications: {
      create: (_a, _b, cb) => { if (typeof cb === 'function') cb(); },
      clear: () => {},
      onClicked: { addListener: (fn) => listeners.onClicked.push(fn) }
    },
    scripting: { executeScript: async () => [] }
  };
  return { chrome, store, listeners };
}

function installDomStubs() {
  globalThis.CSS = { escape: (s) => String(s) };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    location: { href: 'https://in.indeed.com/jobs?q=Data+Analyst', origin: 'https://in.indeed.com', search: '?q=Data+Analyst', pathname: '/jobs' },
    top: null
  };
  globalThis.window.top = globalThis.window;
  globalThis.document = {
    title: 'Indeed Job Search',
    body: null,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener: () => {},
    contains: () => true
  };
}

let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
  queue.push({ name, fn });
}

async function run() {
  installDomStubs();
  const { chrome, store, listeners } = createChromeStub({
    userProfile: {
      personal: { fullName: 'Test User', email: 'test@example.com', phone: '9999999999', city: 'Bengaluru', linkedin: 'https://linkedin.com/in/test' },
      work: { currentRole: { jobTitle: 'Data Analyst', currentSalary: '300000', yearsExperience: '1' }, targetRole: { targetLocation: 'India', expectedSalary: '400000', noticePeriod: '15 days' } },
      education: { degree: 'B.Tech', major: 'CS', university: 'Test Uni', graduationYear: '2024' },
      screening: [{ keywords: '.net', answer: 'Yes' }],
      autoApplierSettings: { blacklistKeywords: 'intern, unpaid, bpo, telecaller, faculty, teaching, night shift', stepDelayMs: 1200 }
    }
  });
  globalThis.chrome = chrome;

  const matcher = require(path.join(ROOT, 'scripts', 'matcher.js'));
  globalThis.window.SpeedFillMatcher = matcher;
  const formFiller = require(path.join(ROOT, 'scripts', 'form-filler.js'));
  const applier = require(path.join(ROOT, 'scripts', 'applier.js'));
  const background = require(path.join(ROOT, 'scripts', 'background.js'));

  // Helper: dispatch a runtime message to background listener
  const sendBgMessage = (msg, sender = { tab: { id: 1, url: 'https://in.indeed.com/jobs' }, frameId: 0 }) =>
    new Promise((resolve) => {
      let replied = false;
      for (const fn of listeners.onMessage) {
        fn(msg, sender, (resp) => { replied = true; resolve(resp); });
      }
      if (!replied) setTimeout(() => resolve(undefined), 50);
    });

  // --- matcher.js tests ---
  test('matcher: isApplyWizardUrl rejects spoofed hosts & query strings', () => {
    assert.equal(matcher.isApplyWizardUrl('https://smartapply.indeed.com/beta/indeedapply/form'), true);
    assert.equal(matcher.isApplyWizardUrl('https://in.indeed.com/apply/start'), true);
    assert.equal(matcher.isApplyWizardUrl('https://secure.indeed.com/auth'), true);
    assert.equal(matcher.isApplyWizardUrl('https://evil-indeed.com/apply'), false);
    assert.equal(matcher.isApplyWizardUrl('https://evil.example/?next=smartapply.indeed.com'), false);
    assert.equal(matcher.isApplyWizardUrl('https://in.indeed.com/jobs?from=secure.indeed.com'), false);
  });

  test('matcher: isIndeedPage rejects spoofed domains', () => {
    assert.equal(matcher.isIndeedPage('indeed.com'), true);
    assert.equal(matcher.isIndeedPage('in.indeed.com'), true);
    assert.equal(matcher.isIndeedPage('evil-indeed.com'), false);
  });

  test('matcher: bare "company website" does not fill personal.linkedin', () => {
    const fakeInput = {
      id: 'company_web', name: 'company_web', placeholder: 'Enter company website',
      getAttribute: (a) => (a === 'placeholder' ? 'Enter company website' : null),
      closest: () => null
    };
    const res = matcher.matchField(fakeInput, store.userProfile);
    assert.equal(res, null);
  });

  test('matcher: Pass 2 screening Q&A runs before bare "degree"/"notice" fallback', () => {
    const profile = structuredClone(store.userProfile);
    profile.screening.push({ keywords: 'serving notice', answer: 'No, immediate joiner' });
    const fakeInput = {
      id: 'q1', name: 'q1', placeholder: 'Are you currently serving notice?',
      getAttribute: (a) => (a === 'placeholder' ? 'Are you currently serving notice?' : null),
      closest: () => null
    };
    const res = matcher.matchField(fakeInput, profile);
    assert.equal(res?.value, 'No, immediate joiner');
  });

  test('matcher: .net matches ASP.NET and does not match net salary', () => {
    const makeInput = (label) => ({
      id: 'f', name: 'f', placeholder: label,
      getAttribute: (a) => (a === 'placeholder' ? label : null),
      closest: () => null
    });
    assert.equal(matcher.matchField(makeInput('Do you know ASP.NET?'), store.userProfile)?.value, 'Yes');
    assert.equal(matcher.matchField(makeInput('What is your net salary?'), store.userProfile), null);
  });

  // --- form-filler.js tests ---
  test('form-filler: isDateField ignores candidate/update/validate and bare aria-haspopup="true"', () => {
    const makeEl = (attrs) => ({
      type: attrs.type || 'text',
      id: attrs.id || '',
      name: attrs.name || '',
      placeholder: attrs.placeholder || '',
      className: attrs.className || '',
      getAttribute: (a) => attrs[a] || null,
      closest: () => null,
      parentElement: null
    });
    assert.equal(formFiller.isDateField(makeEl({ id: 'candidate_name', name: 'candidate' })), false);
    assert.equal(formFiller.isDateField(makeEl({ id: 'update-email', 'aria-label': 'Update email' })), false);
    assert.equal(formFiller.isDateField(makeEl({ id: 'location_ac', 'aria-haspopup': 'true' })), false);
    assert.equal(formFiller.isDateField(makeEl({ type: 'date' })), true);
    assert.equal(formFiller.isDateField(makeEl({ id: 'start_date', placeholder: 'DD/MM/YYYY' })), true);
  });

  test('form-filler: getValidDateForInput parses explicit dates and rejects unrelated strings', () => {
    const dateInput = { type: 'date', placeholder: '' };
    assert.equal(formFiller.getValidDateForInput(dateInput, '2026-05-01'), '2026-05-01');
    assert.equal(formFiller.getValidDateForInput(dateInput, '01/05/2026'), '2026-05-01');
    assert.equal(formFiller.getValidDateForInput(dateInput, '15 May 2026'), '2026-05-15');
    assert.equal(formFiller.getValidDateForInput(dateInput, '2022'), null);
    assert.equal(formFiller.getValidDateForInput(dateInput, 'Not applicable'), null);
    assert.match(formFiller.getValidDateForInput(dateInput, '15 days'), /^\d{4}-\d{2}-\d{2}$/);
  });

  test('form-filler: .net dot preserved in normalizeQuestionKeywords and matchesScreeningRule', () => {
    assert.equal(formFiller.normalizeQuestionKeywords('.NET Core experience?'), '.net core experience');
    assert.equal(formFiller.matchesScreeningRule('ASP.NET experience', '.net'), true);
    assert.equal(formFiller.matchesScreeningRule('What is your net salary?', '.net'), false);
    assert.equal(formFiller.matchesScreeningRule('C++ proficiency', 'c++'), true);
  });

  // --- applier.js tests ---
  test('applier: parseMonthlySalary handles k bonus, annual, weekly, decimal hourly, p.m., LPA ranges', () => {
    assert.deepEqual(applier.parseMonthlySalary('₹25,000 - ₹30,000 a month + 5k bonus'), { minMonthly: 25000, maxMonthly: 30000 });
    assert.deepEqual(applier.parseMonthlySalary('₹3,00,000 annual / ₹25,000 per month'), { minMonthly: 25000, maxMonthly: 25000 });
    assert.deepEqual(applier.parseMonthlySalary('₹2.5 - ₹4 LPA'), { minMonthly: 20833, maxMonthly: 33333 });
    assert.deepEqual(applier.parseMonthlySalary('₹2.5L - ₹4L per annum'), { minMonthly: 20833, maxMonthly: 33333 });
    assert.deepEqual(applier.parseMonthlySalary('₹30,000 p.m.'), { minMonthly: 30000, maxMonthly: 30000 });
    assert.deepEqual(applier.parseMonthlySalary('₹150.50 per hour'), { minMonthly: 26488, maxMonthly: 26488 });
    assert.deepEqual(applier.parseMonthlySalary('₹7,000 per week'), { minMonthly: 30310, maxMonthly: 30310 });
    assert.deepEqual(applier.parseMonthlySalary('₹25,000/month with 401k'), { minMonthly: 25000, maxMonthly: 25000 });
  });

  test('applier: matchesTargetLocation blocks foreign remote and partial/hybrid WFH', () => {
    assert.equal(applier.matchesTargetLocation('Remote, United States', 'India', ''), false);
    assert.equal(applier.matchesTargetLocation('Remote (for US)', 'India', ''), false);
    assert.equal(applier.matchesTargetLocation('Bengaluru, Karnataka', 'Bangalore', ''), true);
    assert.equal(applier.matchesTargetLocation('Bengaluru (supporting US clients)', 'India', ''), true);
    assert.equal(applier.matchesTargetLocation('Mumbai', 'Bengaluru', 'Occasional work from home'), false);
    assert.equal(applier.matchesTargetLocation('Mumbai', 'Bengaluru', 'Hybrid - Remote 2 days a week'), false);
    assert.equal(applier.matchesTargetLocation('Mumbai', 'Bengaluru', 'Temporarily remote'), false);
    assert.equal(applier.matchesTargetLocation('Mumbai', 'Bengaluru', 'Not a fully remote role'), false);
    assert.equal(applier.matchesTargetLocation('Partially Remote in Mumbai', 'Bengaluru', ''), false);
  });

  test('applier: findBlacklistMatch respects negations and tech symbols', () => {
    const s = { blacklistKeywords: 'bpo, telecaller, night shift, c++, .net' };
    assert.equal(applier.findBlacklistMatch('Data Analyst', 'Not a BPO or telecalling role', s), null);
    assert.equal(applier.findBlacklistMatch('Backend Dev', 'Requires ASP.NET experience', s), '.net');
    assert.equal(applier.findBlacklistMatch('Dev', 'No ASP.NET required', s), null);
    assert.equal(applier.findBlacklistMatch('Dev', 'Requires C++17', s), 'c++');
  });

  test('applier: extractExperienceInfo picks strictest required minimum and ignores boasts', () => {
    const info1 = applier.extractExperienceInfo('Data Analyst', 'Total work: 3 years (Required)\nSQL: 1 year (Preferred)');
    assert.equal(info1.minYears, 3);
    const info2 = applier.extractExperienceInfo('Data Analyst', 'With 15+ years of combined leadership, Acme is a leading firm. Freshers welcome.');
    assert.equal(info2.minYears, 0);
  });

  // --- background.js tests ---
  test('background: isExternalRedirectUrl("") returns false', () => {
    assert.equal(background.isExternalRedirectUrl(''), false);
    assert.equal(background.isExternalRedirectUrl('https://in.indeed.com/rc/clk?jk=123'), true);
  });

  test('background: handleSaveJob does not save or double-count an already applied job', async () => {
    store.savedJobs = [];
    store.autoApplySession = { isRunning: true, startTime: Date.now(), stats: { scanned: 1, applied: 1, saved: 0, skipped: 0 }, skipReasons: background.createEmptySkipReasons() };
    store.pendingApply = { id: 'app_1', job: { jk: 'abc123' }, status: 'applied', scannedRecorded: true };
    const res = await background.handleSaveJob({ jk: 'abc123', title: 'Analyst', company: 'Acme', reason: '⚠️ Incomplete' }, true, 'app_1');
    assert.equal(res.alreadyApplied, true);
    assert.equal(store.savedJobs.length, 0);
    assert.equal(store.autoApplySession.stats.saved, 0);
  });

  test('background: handleSessionCompletedInternal is idempotent after stop', async () => {
    store.sessionHistory = [{ id: 'sess_1', status: 'stopped' }];
    store.autoApplySession = { sessionId: 'sess_1', isRunning: false, startTime: Date.now() - 5000, stats: { scanned: 3, applied: 1, saved: 1, skipped: 1 } };
    const res = await background.handleSessionCompletedInternal({ scanned: 3, applied: 1, saved: 2, skipped: 1 });
    assert.equal(res.alreadyStopped, true);
    assert.equal(store.sessionHistory.length, 1);
    assert.equal(store.autoApplySession.stats.saved, 1);
  });

  test('background: UPSERT_QA_RULES_BATCH updates source:auto rules but preserves manual rules', async () => {
    store.userProfile.screening = [
      { keywords: 'manual rule', answer: 'KeepMe' },
      { keywords: 'auto rule', answer: 'Old', source: 'auto' }
    ];
    const res = await sendBgMessage({
      action: 'UPSERT_QA_RULES_BATCH',
      skipIfExists: true,
      rules: [
        { keywords: 'manual rule', answer: 'OverwriteAttempt' },
        { keywords: 'auto rule', answer: 'UpdatedAuto' },
        { keywords: 'new auto rule', answer: 'Fresh' }
      ]
    });
    assert.equal(res.success, true);
    assert.equal(store.userProfile.screening.find(r => r.keywords === 'manual rule').answer, 'KeepMe');
    assert.equal(store.userProfile.screening.find(r => r.keywords === 'auto rule').answer, 'UpdatedAuto');
    assert.equal(store.userProfile.screening.find(r => r.keywords === 'new auto rule').source, 'auto');
  });

  test('background: SAVE_PROFILE preserves fresh screening Q&A rules', async () => {
    store.userProfile.screening = [{ keywords: 'learned live', answer: 'Yes', source: 'auto' }];
    const staleIncoming = { ...structuredClone(store.userProfile), screening: [] };
    staleIncoming.personal.fullName = 'Updated Name';
    const res = await sendBgMessage({ action: 'SAVE_PROFILE', profile: staleIncoming });
    assert.equal(res.success, true);
    assert.equal(store.userProfile.personal.fullName, 'Updated Name');
    assert.equal(store.userProfile.screening.length, 1);
    assert.equal(store.userProfile.screening[0].keywords, 'learned live');
  });

  for (const t of queue) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${t.name}\n  ${err.stack || err.message}`);
      failed++;
    }
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
