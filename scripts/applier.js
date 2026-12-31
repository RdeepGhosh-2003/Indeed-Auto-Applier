/**
 * Indeed Auto-Applier - Core Crawl & Apply Engine
 * Scans Indeed job cards, parses experience, evaluates salary range,
 * triggers 'Apply with Indeed', saves company site jobs, and handles pagination.
 */

(function() {
  // CRITICAL GUARD: Only run the crawler engine in the TOP browser window on search/job pages.
  // Child iframes and standalone application/auth pages (smartapply.indeed.com, secure.indeed.com) must NEVER crawl.
  if (window !== window.top) {
    console.log('[Indeed Auto-Applier] Child frame detected; skipping crawler engine.');
    return;
  }

  const currentHref = (window.location.href || '').toLowerCase();
  if (
    window.SpeedFillMatcher?.isApplyWizardUrl?.(currentHref) ||
    currentHref.includes('smartapply.indeed.com') ||
    currentHref.includes('indeedapply.com') ||
    currentHref.includes('secure.indeed.com') ||
    currentHref.includes('/beta/indeedapply') ||
    currentHref.includes('/post-apply')
  ) {
    console.log('[Indeed Auto-Applier] Application/auth page detected; skipping crawler engine.');
    return;
  }

  let isRunning = false;
  let isStartingCrawl = false;
  let isHalted = false;
  let activeRunId = 0;
  let processedJks = new Set();
  let unverifiedJksThisRun = new Set();

  function sendMessageAsync(payload, timeoutMs = 4000) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, timeoutMs);
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp || null);
        });
      } catch (_) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  // Load and persist processed job keys across pagination / page reloads
  async function loadProcessedJks() {
    try {
      const data = await chrome.storage.local.get(['autoApplySession']);
      const list = data?.autoApplySession?.processedJks || [];
      processedJks.clear();
      list.forEach(jk => processedJks.add(jk));
    } catch (_) {}
  }

  async function persistProcessedJk(jk) {
    processedJks.add(jk);
    await sendMessageAsync({ action: 'MARK_PROCESSED_JK', jk });
  }


  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Human-like timing jitter (base delay +/- random milliseconds)
  function humanDelay(baseMs = 1500) {
    const jitter = Math.floor(Math.random() * 600) - 200;
    return sleep(Math.max(800, baseMs + jitter));
  }

  // Synthesize pleasant two-tone chime via Web Audio API (offline, zero assets)
  function playAudioChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15); // A5
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.4);
    } catch (_) {}
  }

  // Floating in-page status pill
  function updateFloatingPill(text, isDone = false) {
    let pill = document.getElementById('indeed-auto-applier-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'indeed-auto-applier-pill';
      pill.innerHTML = `
        <div style="position: fixed; bottom: 20px; right: 20px; z-index: 2147483647; background: #0f172a; color: #f8fafc; border: 1px solid #3b82f6; box-shadow: 0 10px 25px rgba(0,0,0,0.5); border-radius: 30px; padding: 8px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 10px; cursor: default;">
          <span id="pill-dot" style="width: 8px; height: 8px; border-radius: 50%; background: #10b981; box-shadow: 0 0 8px #10b981; display: inline-block;"></span>
          <span id="pill-text"></span>
          <button id="pill-stop-btn" style="background: #ef4444; color: white; border: none; border-radius: 12px; padding: 4px 10px; font-size: 11px; font-weight: 700; cursor: pointer;">⏹ Stop</button>
        </div>
      `;
      document.body.appendChild(pill);
      pill.querySelector('#pill-stop-btn').addEventListener('click', () => {
        chrome.runtime.sendMessage({ action: 'STOP_AUTO_APPLY' });
        pill.remove();
      });
    }

    const pillText = pill.querySelector('#pill-text');
    if (pillText) pillText.textContent = text;

    if (isDone) {
      const dot = pill.querySelector('#pill-dot');
      if (dot) { dot.style.background = '#3b82f6'; dot.style.boxShadow = 'none'; }
      const btn = pill.querySelector('#pill-stop-btn');
      if (btn) {
        btn.textContent = '✕ Close';
        btn.style.background = '#475569';
        btn.onclick = () => pill.remove();
      }
    }
  }

  function removeFloatingPill() {
    const pill = document.getElementById('indeed-auto-applier-pill');
    if (pill) pill.remove();
  }

  function log(message, type = 'info') {
    console.log(`[Auto-Applier] ${message}`);
    chrome.runtime.sendMessage({ action: 'APPEND_LOG', message, logType: type }).catch(() => {});
    if (isRunning) updateFloatingPill(message.slice(0, 50));
  }

  // Helper to trigger realistic click on React elements
  function triggerClick(el) {
    if (!el) return;
    try {
      el.focus();
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      el.click();
    } catch (e) {
      el.click();
    }
  }

  // Parse salary string to { minMonthly, maxMonthly } INR (supports monthly, yearly, LPA/lakhs, and k notation)
  function parseMonthlySalary(salaryStr) {
    if (!salaryStr) return null;
    const lower = normalizeJobText(salaryStr).toLowerCase().replace(/,/g, '');

    if (lower.includes('₹') || lower.includes('inr') || /\brs\.?\b/.test(lower) || /\bl\.?p\.?a\.?\b/.test(lower) || /\blakhs?\b/.test(lower) || /\blacs?\b/.test(lower) || /\b\d+(?:\.\d+)?\s*l\s*(?:per\s*(?:annum|year)|\/\s*(?:yr|year|annum)|p\.?a\.?)\b/.test(lower)) {
      const lpaVals = [];
      const lpaRe = /(?:₹|inr|rs\.?)?\s*(\d+(?:\.\d+)?)\s*(?:l\s*)?(?:(?:-|to|~)\s*(?:₹|inr|rs\.?)?\s*(\d+(?:\.\d+)?))?\s*(?:l\.?p\.?a\.?|lakhs?(?:\s*p\.?a\.?|\s*per\s*(?:annum|year))?|lacs?(?:\s*p\.?a\.?|\s*per\s*(?:annum|year))?|l\s*(?:per\s*(?:annum|year)|\/\s*(?:yr|year|annum)|p\.?a\.?))(?![a-z0-9_])/gi;
      let lm;
      while ((lm = lpaRe.exec(lower)) !== null) {
        const a = parseFloat(lm[1]);
        if (Number.isFinite(a) && a > 0 && a < 500) lpaVals.push(Math.round((a * 100000) / 12));
        if (lm[2]) {
          const b = parseFloat(lm[2]);
          if (Number.isFinite(b) && b > 0 && b < 500) lpaVals.push(Math.round((b * 100000) / 12));
        }
      }
      if (lpaVals.length > 0) {
        return { minMonthly: Math.min(...lpaVals), maxMonthly: Math.max(...lpaVals) };
      }

      // Strip obvious non-salary IDs/codes/calendar years before numeric token extraction
      const scrubbed = lower
        .replace(/\b(?:job|req(?:uisition)?|ref(?:erence)?|posting|vacancy|role|position)\s*(?:id|no\.?|code|#)\s*[:#\-]?\s*\d+\b/gi, ' ')
        .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');

      const monthlyRe = /\b(?:month|monthly|pm|mo)(?![a-z0-9_])|(?<![a-z0-9_])p\.m\.?(?![a-z0-9_])|per\s+month|\/\s*mo(?![a-z0-9_])|\/\s*month(?![a-z0-9_])/;
      const yearlyRe = /\b(?:year|yearly|yr|annum|annual(?:ly)?)(?![a-z0-9_])|(?<![a-z0-9_])(?:l\.?p\.?a\.?|p\.?a\.?)(?![a-z0-9_])|\/\s*yr(?![a-z0-9_])|\/\s*year(?![a-z0-9_])/;
      const weeklyRe = /\b(?:week|weekly|wk)(?![a-z0-9_])|per\s+week|\/\s*wk(?![a-z0-9_])|\/\s*week(?![a-z0-9_])/;
      const dailyRe = /\b(?:day|daily)(?![a-z0-9_])|per\s+day|\/\s*day(?![a-z0-9_])/;
      const hourlyRe = /\b(?:hour|hourly|hr)(?![a-z0-9_])|per\s+hour|\/\s*hr(?![a-z0-9_])|\/\s*hour(?![a-z0-9_])/;

      const isExplicitYearly = yearlyRe.test(scrubbed);
      const isExplicitMonthly = monthlyRe.test(scrubbed);
      const isExplicitWeekly = weeklyRe.test(scrubbed);
      const isExplicitDaily = dailyRe.test(scrubbed);
      const isExplicitHourly = hourlyRe.test(scrubbed);

      const unitForContext = (afterText, isMixed) => {
        if (isMixed) {
          if (monthlyRe.test(afterText)) return 'monthly';
          if (yearlyRe.test(afterText)) return 'yearly';
          if (weeklyRe.test(afterText)) return 'weekly';
          if (dailyRe.test(afterText)) return 'daily';
          if (hourlyRe.test(afterText)) return 'hourly';
          return 'auto';
        }
        if (isExplicitYearly) return 'yearly';
        if (isExplicitMonthly) return 'monthly';
        if (isExplicitWeekly) return 'weekly';
        if (isExplicitDaily) return 'daily';
        if (isExplicitHourly) return 'hourly';
        return 'auto';
      };

      const toMonthly = (val, unit = 'auto') => {
        if (unit === 'yearly') return Math.round(val / 12);
        if (unit === 'monthly') return Math.round(val);
        if (unit === 'weekly') return Math.round(val * 4.33);
        if (unit === 'daily') return Math.round(val * 22);
        if (unit === 'hourly') return Math.round(val * 176);
        if (val >= 10000 && val <= 80000) return Math.round(val);
        if (val > 80000) return Math.round(val / 12);
        return Math.round(val);
      };

      const periodCount = [isExplicitMonthly, isExplicitYearly, isExplicitWeekly, isExplicitDaily, isExplicitHourly].filter(Boolean).length;
      const isMixedPeriod = periodCount >= 2;
      const kVals = [];
      const kRe = /(\d+(?:\.\d+)?)\s*k\b/gi;
      const kRanges = [];
      let km;
      while ((km = kRe.exec(scrubbed)) !== null) {
        // Always record span so numRe never parses digits inside "401k" or "5k"
        kRanges.push([km.index, km.index + km[0].length]);
        if (km[0].toLowerCase().replace(/\s+/g, '') === '401k') continue;
        const val = parseFloat(km[1]) * 1000;
        const nearAfter = scrubbed.slice(km.index + km[0].length, km.index + km[0].length + 22);
        if (Number.isFinite(val) && val > 100) kVals.push(toMonthly(val, unitForContext(nearAfter, isMixedPeriod)));
      }

      const numRe = /\d+(?:\.\d+)?/g;
      const monthlyVals = [];
      const minTokenVal = isExplicitHourly ? 10 : 100;
      let nm;
      while ((nm = numRe.exec(scrubbed)) !== null) {
        // Skip numbers already captured as part of a "k" token (e.g., "5" in "5k")
        if (kRanges.some(([s, e]) => nm.index >= s && nm.index < e)) continue;
        const n = parseFloat(nm[0]);
        if (!Number.isFinite(n) || n < minTokenVal) continue;
        // Skip standalone 4-digit calendar years (e.g. 2025/2026) when not directly prefixed by currency
        const beforeNum = scrubbed.slice(Math.max(0, nm.index - 6), nm.index);
        if (!/[₹]|inr|rs/i.test(beforeNum) && /^20[2-3]\d$/.test(nm[0]) && scrubbed.length > 12) {
          continue;
        }
        const nearAfter = scrubbed.slice(nm.index + nm[0].length, nm.index + nm[0].length + 24);
        monthlyVals.push(toMonthly(n, unitForContext(nearAfter, isMixedPeriod)));
      }

      // Prefer non-k currency numbers if present (avoid "+ 5k bonus" dropping ₹25,000-₹30,000 salary)
      const chosenVals = monthlyVals.length > 0 ? monthlyVals : kVals;
      if (chosenVals.length === 0) return null;

      return { minMonthly: Math.min(...chosenVals), maxMonthly: Math.max(...chosenVals) };
    }

    return null;
  }

  const DEFAULT_BLACKLIST_KEYWORDS = 'intern, unpaid, bpo, telecaller, faculty, teaching, night shift';

  function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildBlacklistRegex(rawToken) {
    const token = normalizeJobText(rawToken).toLowerCase().trim();
    if (!token) return null;

    let corePattern = '';
    if (token === 'intern' || token === 'interns' || token === 'internship' || token === 'internships') {
      corePattern = 'intern(?:s|ships?)?';
    } else if (/^tele[\s-]?call(?:er|ers|ing)$/.test(token)) {
      corePattern = 'tele[\\s-]?call(?:er|ers|ing)';
    } else if (token === 'faculty' || token === 'faculties') {
      corePattern = 'facult(?:y|ies)';
    } else if (/^cold[\s-]+call(?:er|ers|ing|s)?$/.test(token)) {
      corePattern = 'cold[\\s-]+call(?:er|ers|ing|s)?';
    } else if (/^night[\s-]*shifts?$/.test(token)) {
      corePattern = 'night[\\s-]*shifts?';
    } else if (/^(?:rotational|rotating)[\s-]+shifts?$/.test(token)) {
      corePattern = '(?:rotational|rotating)[\\s-]+shifts?';
    } else if (/^call[\s-]*cent(?:er|re)s?$/.test(token)) {
      corePattern = 'call[\\s-]*cent(?:er|re)s?';
    } else if (token === 'bpo' || token === 'bpos') {
      corePattern = 'bpos?';
    } else {
      const parts = token.split(/[\s-]+/).filter(Boolean);
      const expandedParts = parts.map((part, idx) => {
        if (idx === parts.length - 1 && /^[a-z]{4,}$/.test(part)) {
          if (/[^aeiou]y$/.test(part)) return `${escapeRegex(part.slice(0, -1))}(?:y|ies)`;
          if (/(?:ch|sh|x|z)$/.test(part)) return `${escapeRegex(part)}(?:es)?`;
          if (!part.endsWith('s')) return `${escapeRegex(part)}s?`;
        }
        return escapeRegex(part);
      });
      corePattern = expandedParts.join('[\\s-]+');
    }

    const startsWithDot = token.startsWith('.');
    const endsWithPlusOrHash = /[+#]$/.test(token);
    const leftBoundary = startsWithDot
      ? '(?:(?<![a-z0-9_])|(?<=\\basp)|(?<=\\bvb)|(?<=\\bado))'
      : '(?<![a-z0-9_])';
    const rightBoundary = endsWithPlusOrHash ? '(?![a-z_+#])' : '(?![a-z0-9_])';

    return new RegExp(`${leftBoundary}${corePattern}${rightBoundary}`, 'gi');
  }

  function isSuppressedBlacklistOccurrence(text, start, end, token, isTitle) {
    const { clauseStart, clauseEnd } = getClauseBounds(text, start, end);
    const before = text.slice(Math.max(clauseStart, start - 65), start);
    const after = text.slice(end, Math.min(clauseEnd, end + 50));

    // Guard against "not only / not just / not merely" which is affirmative
    const isNotOnly = /\bnot\s+(?:only|just|merely)\s+(?:(?:a|an|the)\s+)?$/i.test(before);
    const effectiveBefore = token.startsWith('.')
      ? before.replace(/(?:asp|vb|ado)$/i, '')
      : before;
    if (!isNotOnly) {
      // Explicit prefix negation ("non-bpo", "non bpo", "no night shift", "not an internship", "without telecalling", "exempt from night shifts")
      if (/(?:^|[\s,(/])non[\s-]+$/i.test(effectiveBefore)) return true;
      if (/\b(?:no|not|without|never|zero|excluding|excludes?|exempt\s+from|free\s+(?:of|from))\s+(?:(?:a|an|any|involvement\s+in|involving|hiring|recruiting|seeking|accepting|mandatory|compulsory|strict|fixed|regular|rotational|rotating|late|overnight|outbound|inbound|cold|direct|manual|daily|weekend|evening|prior|previous|past)\s+)*$/i.test(effectiveBefore)) {
        return true;
      }
      // Tight negated coordination ("no night shift or weekend", "not a BPO or telecalling", "non-bpo/telecalling")
      if (/\b(?:no|not|non|without|never)[\s-]+(?:(?:a|an|any)\s+)?[a-z-]+(?:\s+(?:shift|shifts|work|role|roles|calling|sales))?\s*(?:\/|,|\bor\b|\bnor\b)\s*(?:[a-z-]+\s*\/\s*)?$/i.test(effectiveBefore)) {
        return true;
      }
      // Suffix negation ("night shift: no", "night shift not required", "night shift isn't required", "night shift: N/A")
      if (/^\s*(?:[:\-]\s*(?:no|none|n\/a|not\s+applicable|not\s+required|false)\b|(?:is|are|will\s+be)?\s*(?:not|isn'?t|aren'?t|won'?t\s+be)\s+(?:required|needed|mandatory|applicable|available|offered|involved|expected|allowed|permitted|eligible)\b)/i.test(after)) {
        return true;
      }
    }

    // Incidental / mentoring / HR-benefits mentions apply ONLY to description, never title
    if (!isTitle) {
      if (token === 'intern' || token === 'interns' || token === 'internship' || token === 'internships') {
        if (/\b(?:mentor|mentoring|mentors|supervise|supervising|supervises|manage|managing|manages|train|training|trains|guide|guiding|guides|coach|coaching|lead|leading|oversee|overseeing|work(?:ing)?\s+with|collaborat(?:e|ing)\s+with|coordinate\s+with|onboarding|review(?:ing)?|evaluate|evaluating|prior|previous|past|former|completed)\b(?:\s+(?:a|an|the|our|your|junior|new|summer|winter|team\s+of|group\s+of|\d+))*\s*$/i.test(before)) {
          return true;
        }
        if (/^\s*experience\s+(?:is\s+a\s+plus|preferred|counts?|considered|accepted|valued|bonus)\b/i.test(after)) {
          return true;
        }
      }
      if (token === 'unpaid') {
        if (/^\s*(?:(?:personal|annual|casual|earned|emergency|family|special|medical|sick|parental|maternity|paternity)\s+)*(?:leave|leaves|time\s+off|vacation|holidays?|pto|sabbatical|absence|breaks?)\b/i.test(after)) {
          return true;
        }
      }
      if (token === 'faculty' || token === 'faculties') {
        if (/^\s*of\s+(?:engineering|science|arts|commerce|management|computer|technology|medicine|law|education|studies)\b/i.test(after)) {
          return true;
        }
      }
    }

    return false;
  }

  function findBlacklistMatch(title, description, settings) {
    const hasCustomBlacklist = settings && settings.blacklistKeywords !== undefined && settings.blacklistKeywords !== null;
    const blacklistStr = hasCustomBlacklist ? String(settings.blacklistKeywords) : DEFAULT_BLACKLIST_KEYWORDS;
    const blacklistTokens = blacklistStr
      .split(/[,|\n]/)
      .map(t => normalizeJobText(t).toLowerCase().trim())
      .filter(t => t.length > 1);

    if (blacklistTokens.length === 0) return null;

    const normTitle = normalizeJobText(title || '').toLowerCase();
    const normDesc = normalizeJobText(description || '').toLowerCase();

    const scanSegment = (text, regex, token, isTitle) => {
      if (!text) return false;
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(text)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        if (!isSuppressedBlacklistOccurrence(text, m.index, m.index + m[0].length, token, isTitle)) {
          return true;
        }
      }
      return false;
    };

    for (const token of blacklistTokens) {
      const regex = buildBlacklistRegex(token);
      if (!regex) continue;
      if (scanSegment(normTitle, regex, token, true) || scanSegment(normDesc, regex, token, false)) {
        return token;
      }
    }

    return null;
  }

  function hasNonNegatedRemoteMention(text, isLocationField = false) {
    if (!text) return false;
    const norm = normalizeJobText(text).toLowerCase();
    const re = /\b(?:remote|work[\s-]+from[\s-]+home|wfh)\b/gi;
    let m;
    while ((m = re.exec(norm)) !== null) {
      const matched = m[0];
      const { clauseStart, clauseEnd } = getClauseBounds(norm, m.index, m.index + matched.length);
      const before = norm.slice(Math.max(clauseStart, m.index - 40), m.index);
      const after = norm.slice(m.index + matched.length, Math.min(clauseEnd, m.index + matched.length + 45));
      if (/\b(?:no|not|non|never|without)[\s-]+(?:(?:a|an|any|fully|completely|100%)[\s-]+)*$/i.test(before)) continue;
      if (/^\s*[:\-]\s*(?:no|none|false|n\/a|not\s+(?:available|allowed|applicable))\b/i.test(after)) continue;
      if (/^\s*(?:is|are|will\s+be|has\s+been)?\s*(?:not|no\s+longer|isn'?t|aren'?t)\s+(?:available|allowed|offered|permitted|possible|applicable|considered|eligible|supported)\b/i.test(after)) continue;
      if (/^\s*(?:applicants?|candidates?)\s+(?:will\s+|are\s+)?not\s+(?:be\s+)?(?:considered|eligible|accepted)\b/i.test(after)) continue;
      if (/^\s*(?:option\s+)?(?:unavailable|discontinued|disabled)\b/i.test(after)) continue;

      // Reject partial/hybrid/temporary qualifiers for remote, WFH, and work from home (both location and JD)
      if (/\b(?:occasional(?:ly)?|partial(?:ly)?|limited|sometimes|rarely|temporar(?:y|ily)|hybrid[\s\-/]*(?:\(\s*)?|\d+\s*days?(?:\s+a\s+week|\s*\/\s*week|\s+per\s+week)?)\s*$/i.test(before)) {
        continue;
      }
      if (/^\s*(?:\(\s*(?:occasional(?:ly)?|partial(?:ly)?|limited|temporary|hybrid|\d+\s*days?|on\s+\w+days?)|\d+\s*days?(?:\s+a\s+week|\s*\/\s*week|\s+per\s+week)?\b|on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b)/i.test(after)) {
        continue;
      }

      if (!isLocationField && /^remote$/i.test(matched)) {
        // Ignore incidental technical/organizational mentions of "remote" in prose descriptions
        if (/^\s*(?:teams?|colleagues?|coworkers?|co-workers?|peers?|stakeholders?|members?|staff|workers?|workforce|employees?|users?|customers?|clients?|vendors?|partners?|managers?|leadership|desktop|access|support|troubleshooting|monitoring|servers?|systems?|devices?|machines?|databases?|infrastructure|networks?|connectivity|sites?|offices?|locations?|branches?|sensing|control|diagnostics?|administration|management|deployments?|backups?|sessions?|logging|storage|repositories?|repos?|apis?|calls?|interviews?|assessments?|onboarding|training|meetings?|learning|applicants?|candidates?)\b/i.test(after)) {
          continue;
        }
        if (/\b(?:with|for|across|managing|supporting|coordinating|collaborat(?:e|ing)\s+with|leading|working\s+with|assist(?:ing)?|troubleshoot(?:ing)?|monitor(?:ing)?|connect(?:ing)?\s+to)\s+(?:our\s+|the\s+|a\s+|global\s+|distributed\s+|international\s+)?$/i.test(before)) {
          continue;
        }
      }
      return true;
    }
    return false;
  }

  function matchesTargetLocation(location, targetLocation, fullText) {
    const locNorm = normalizeJobText(location || '');
    const locLower = locNorm.toLowerCase();
    const rawTarget = normalizeJobText(targetLocation || '').toLowerCase().trim();
    const targetTokens = rawTarget.split(/[,|]/).map(t => t.trim()).filter(t => t.length > 2);
    const foreignOnlyRe = /\b(?:united\s+states|u\.?s\.?a\.?|united\s+kingdom|u\.?k\.?|canada|australia|germany|singapore|dubai|uae|united\s+arab\s+emirates|ireland|netherlands|france|poland|philippines)\b/i;
    const foreignUsAbbrRe = /(?:^|[^A-Za-z0-9_])US(?=$|[^A-Za-z0-9_])|(?:^|[^A-Za-z0-9_])[Uu]\.[Ss]\.(?=$|[^A-Za-z0-9_])/;

    const isIndiaTarget = targetTokens.includes('india') || rawTarget === 'india' || rawTarget === 'all india';
    const isIndianCityTarget = isIndiaTarget || targetTokens.some(t =>
      /\b(?:bangalore|bengaluru|mumbai|pune|hyderabad|chennai|kolkata|delhi|ncr|gurgaon|gurugram|noida|ahmedabad|jaipur|kochi|cochin|indore|bhubaneswar|chandigarh|coimbatore|nagpur|lucknow|thiruvananthapuram|trivandrum|visakhapatnam|vizag|surat|vadodara|mysore|mysuru|mangalore)\b/i.test(t)
    );
    const locForUsCheck = locNorm
      .replace(/\b(?:JOIN|WITH|CONTACT|FOLLOW|REACH|TELL|MEET|EMAIL|CALL)\s+US\b/g, ' ')
      .replace(/\bsupporting\s+US\s+(?:clients?|customers?|teams?|accounts?|markets?|operations?)\b/gi, ' ');
    const hasForeignUsCode = foreignUsAbbrRe.test(locForUsCheck);
    const hasForeignStateOrCity = /,\s*(?:AL|AK|AZ|CA|CO|CT|DE|FL|HI|ID|IL|IA|KS|KY|ME|MD|MA|MI|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|PA|RI|SC|SD|TX|UT|VT|VA|WA|WV|WI|WY|DC|ON|BC|QC|AB|NSW|VIC)\b/.test(locNorm) ||
      /\b(?:houston|austin|dallas|chicago|seattle|boston|new york|san francisco|los angeles|toronto|vancouver|london|sydney|melbourne|dublin)\b/i.test(locLower);
    if (isIndianCityTarget && (foreignOnlyRe.test(locLower) || hasForeignUsCode || hasForeignStateOrCity) && !/\bindia\b/i.test(locLower)) {
      return false;
    }

    const isRemote = hasNonNegatedRemoteMention(locLower, true) || hasNonNegatedRemoteMention(fullText || '', false);
    if (isRemote) return true;
    if (targetTokens.length === 0) return true;

    if (isIndiaTarget) {
      return true;
    }

    return targetTokens.some(t => {
      if (t === 'bangalore' || t === 'bengaluru') {
        return locLower.includes('bangalore') || locLower.includes('bengaluru');
      }
      if (t === 'delhi' || t === 'ncr' || t === 'gurgaon' || t === 'gurugram' || t === 'noida') {
        return locLower.includes('delhi') || locLower.includes('ncr') || locLower.includes('gurgaon') || locLower.includes('gurugram') || locLower.includes('noida');
      }
      return locLower.includes(t);
    });
  }

  // Unified filter evaluation for both Indeed job details and external website job descriptions
  function evaluateJobFilters(ctx, settings = {}) {
    const title = ctx.title || '';
    const externalTitle = ctx.externalTitle || '';
    const company = ctx.company || '';
    const externalCompany = ctx.externalCompany || '';
    const location = ctx.location || '';
    const externalLocation = ctx.externalLocation || '';
    const salaryText = ctx.salary || '';
    const externalSalary = ctx.externalSalary || '';
    const description = ctx.description || '';
    const externalDescription = ctx.externalDescription || '';
    const isExternalPhase = ctx.phase === 'external';

    const combinedTitle = [title, externalTitle].filter(Boolean).join('\n');
    const combinedDesc = isExternalPhase
      ? [externalDescription, description].filter(Boolean).join('\n')
      : description;

    // 0. Blocked Companies / Agency Check
    const blockedCompaniesStr = settings?.blockedCompanies || '';
    if (blockedCompaniesStr) {
      const blockedTokens = blockedCompaniesStr.toLowerCase().split(/[,|\n]/).map(t => t.trim()).filter(t => t.length > 1);
      const companiesToCheck = [company, externalCompany].filter(Boolean).map(c => c.toLowerCase());
      for (const compLower of companiesToCheck) {
        const matchedBlocked = blockedTokens.find(token => compLower.includes(token));
        if (matchedBlocked) {
          return {
            passed: false,
            reason: 'company',
            returnStatus: 'skipped_company',
            message: `"${title}" at "${externalCompany || company}" matches blocked company filter ("${matchedBlocked}").`
          };
        }
      }
    }

    // 0.1 Blacklist / Negative Keywords Check
    const matchedBlacklist = findBlacklistMatch(combinedTitle, combinedDesc, settings);
    if (matchedBlacklist) {
      return {
        passed: false,
        reason: 'blacklist',
        returnStatus: 'skipped_blacklist',
        message: `"${title}" matches blacklist keyword "${matchedBlacklist}".`
      };
    }

    // 0.2 Strict Location Filter (Target City + Remote Only)
    if (settings?.strictLocation !== false) {
      const targetLoc = settings?.targetLocation || '';
      if (isExternalPhase) {
        if (externalLocation && !matchesTargetLocation(externalLocation, targetLoc, `${externalLocation}\n${externalDescription}`)) {
          return {
            passed: false,
            reason: 'location',
            returnStatus: 'skipped_location',
            message: `"${title}" external site location "${externalLocation}" is outside target location and not Remote.`
          };
        }
      } else if (!matchesTargetLocation(location, targetLoc, `${location}\n${title}\n${description}`)) {
        return {
          passed: false,
          reason: 'location',
          returnStatus: 'skipped_location',
          message: `"${title}" at "${location}" is outside target location and not Remote.`
        };
      }
    }

    // 1. Salary Check: only skip if upper limit is below our floor
    const rawSalaryFloor = Number(settings?.minMonthlySalary);
    const minSalaryFloor = (settings?.minMonthlySalary !== undefined && settings?.minMonthlySalary !== null && settings?.minMonthlySalary !== '' && Number.isFinite(rawSalaryFloor))
      ? rawSalaryFloor
      : 25000;
    const extSal = (isExternalPhase && externalSalary) ? parseMonthlySalary(externalSalary) : null;
    const sal = extSal || parseMonthlySalary(salaryText);
    if (sal && sal.maxMonthly < minSalaryFloor) {
      return {
        passed: false,
        reason: 'salary',
        returnStatus: 'skipped_salary',
        message: `"${title}" salary range (₹${sal.minMonthly.toLocaleString()} - ₹${sal.maxMonthly.toLocaleString()}/mo) below ₹${minSalaryFloor.toLocaleString()} floor.`
      };
    }

    // 2. Experience Check
    const rawUserExp = Number(settings?.userYearsExp);
    const userExp = (settings?.userYearsExp !== undefined && settings?.userYearsExp !== null && settings?.userYearsExp !== '' && Number.isFinite(rawUserExp))
      ? rawUserExp
      : 1;
    const expInfo = extractExperienceInfo(combinedTitle, combinedDesc);
    const reqExp = expInfo.minYears;

    if (exceedsExperienceLimit(expInfo, userExp)) {
      if (expInfo.source === 'senior_title') {
        return {
          passed: false,
          reason: 'senior',
          returnStatus: 'skipped_senior',
          expInfo,
          message: `"${expInfo.raw || (externalTitle && isSeniorRoleTitle(externalTitle) ? externalTitle : title)}" is a senior/managerial role.`
        };
      }
      const qualifier = expInfo.preferredOnly ? ' (preferred)' : '';
      const snippet = expInfo.raw ? `"${expInfo.raw}"` : `${reqExp}+ years`;
      return {
        passed: false,
        reason: 'experience',
        returnStatus: 'skipped_experience',
        expInfo,
        message: `"${title}" requires ${snippet}${qualifier} (Your profile: ${userExp} yr).`
      };
    }

    // On Indeed phase for external company sites, defer unlisted-exp skip until AFTER checking the external JD if verification is enabled
    const deferUnlistedSkip = !isExternalPhase && ctx.deferUnlistedExpSkip === true;
    if (!deferUnlistedSkip && reqExp === null && settings?.unlistedExpAction === 'skip') {
      return {
        passed: false,
        reason: 'experience',
        returnStatus: 'skipped_unlisted_exp',
        expInfo,
        message: `"${title}" has no experience requirement listed (Policy: Skip).`
      };
    }

    // 3. Seniority Check
    if (isSeniorRoleTitle(title) || (externalTitle && isSeniorRoleTitle(externalTitle))) {
      return {
        passed: false,
        reason: 'senior',
        returnStatus: 'skipped_senior',
        expInfo,
        message: `"${externalTitle && isSeniorRoleTitle(externalTitle) ? externalTitle : title}" is a senior/managerial role.`
      };
    }

    return { passed: true, expInfo };
  }

  // Normalize whitespace, unicode dashes, quotes, and comparison symbols in job text
  function normalizeJobText(text) {
    return String(text || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
      .replace(/[\u2010-\u2015\u2212\u2013\u2014]/g, '-')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\uFF0B/g, '+')
      .replace(/≥/g, '>=')
      .replace(/≤/g, '<=');
  }

  function hasRealJk(jk) {
    return Boolean(jk && !String(jk).startsWith('job_'));
  }

  function extractJkFromUrl(url) {
    if (!url) return null;
    try {
      const u = new URL(url, window.location.origin);
      return u.searchParams.get('jk') || u.searchParams.get('vjk') || null;
    } catch (_) {
      const m = String(url).match(/[?&](?:jk|vjk)=([a-zA-Z0-9_-]+)/i);
      return m ? m[1] : null;
    }
  }

  function getUrlParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch (_) {
      return null;
    }
  }

  function getTextSignature(text) {
    const clean = normalizeJobText(text).replace(/\s+/g, ' ').trim().toLowerCase();
    return `${clean.length}:${clean.slice(0, 220)}`;
  }

  function normalizeTitleForMatch(title) {
    return normalizeJobText(title)
      .toLowerCase()
      .replace(/\s*-\s*job\s+post\s*$/i, '')
      .replace(/(?:\.{3}|…)\s*$/, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function titlesMatch(cardTitle, paneTitle) {
    const c = normalizeTitleForMatch(cardTitle);
    const p = normalizeTitleForMatch(paneTitle);
    if (!c || !p) return false;
    if (c === p) return true;
    const rawCard = normalizeJobText(cardTitle || '').trim();
    const isCardTruncated = /(\.{3}|…)\s*$/.test(rawCard);
    if (isCardTruncated && c.length >= 6 && p.startsWith(c)) return true;
    if (p.length >= 6 && c.startsWith(p) && p.length >= Math.floor(c.length * 0.75)) return true;
    if (c.length >= 6 && p.startsWith(c) && c.length >= Math.floor(p.length * 0.75)) return true;
    return false;
  }

  function companiesMatch(cardCompany, paneCompany) {
    const c = normalizeJobText(cardCompany).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const p = normalizeJobText(paneCompany).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!c || !p || c === 'unknown company' || p === 'unknown company') return true;
    return c === p || c.includes(p) || p.includes(c);
  }

  function isSeniorRoleTitle(title) {
    const clean = normalizeJobText(title).toLowerCase();
    if (!clean) return false;
    const hasSenior = /(?:^|[\s,(/\-])(?:senior|sr\.?|lead|manager|principal|architect|director|head\s+of)(?=$|[\s,.)/\-])/i.test(clean);
    const hasJuniorOverride = /(?:^|[\s,(/\-])(?:executive|assistant|junior|jr\.?|trainee|associate)(?=$|[\s,.)/\-])/i.test(clean);
    return hasSenior && !hasJuniorOverride;
  }

  const WORD_NUM_MAP = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15
  };
  const NUM_STR = '(?:\\d+(?:\\.\\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen)';
  const YEAR_UNIT = '(?:years?\\(s\\)|yrs?\\(s\\)|years?|yrs?\\.?)';

  function parseNumericToken(token) {
    if (!token) return NaN;
    const lower = String(token).toLowerCase().trim();
    if (Object.prototype.hasOwnProperty.call(WORD_NUM_MAP, lower)) return WORD_NUM_MAP[lower];
    return parseFloat(lower);
  }

  function getLineBounds(text, start, end) {
    const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nextNl = text.indexOf('\n', end);
    const lineEnd = nextNl === -1 ? text.length : nextNl;
    return { lineStart, lineEnd, line: text.slice(lineStart, lineEnd) };
  }

  function getClauseBounds(text, start, end) {
    const { lineStart, lineEnd } = getLineBounds(text, start, end);
    let cStart = lineStart;
    for (let i = start - 1; i >= lineStart; i--) {
      const ch = text[i];
      if (ch === ';' || ch === '|' || ch === '•' || ch === '·' || ch === ',' || ch === '?' || ch === '!') {
        cStart = i + 1;
        break;
      }
      if (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
        const beforeDot = text.slice(Math.max(lineStart, i - 8), i + 1).toLowerCase();
        if (!/(?:min|yrs|yr|exp|e\.g|i\.e|etc|approx|vs|sr|jr)\.$/.test(beforeDot)) {
          cStart = i + 1;
          break;
        }
      }
    }
    let cEnd = lineEnd;
    for (let i = end; i < lineEnd; i++) {
      const ch = text[i];
      if (ch === ';' || ch === '|' || ch === '•' || ch === '·' || ch === ',' || ch === '?' || ch === '!') {
        cEnd = i;
        break;
      }
      if (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
        const beforeDot = text.slice(Math.max(cStart, i - 8), i + 1).toLowerCase();
        if (!/(?:min|yrs|yr|exp|e\.g|i\.e|etc|approx|vs|sr|jr)\.$/.test(beforeDot)) {
          cEnd = i;
          break;
        }
      }
    }
    return { clauseStart: cStart, clauseEnd: cEnd, clause: text.slice(cStart, cEnd).trim() };
  }

  function compareExperienceReqs(a, b) {
    if (a.minYears !== b.minYears) return a.minYears - b.minYears;
    return (a.strictGreater ? 1 : 0) - (b.strictGreater ? 1 : 0);
  }

  function exceedsExperienceLimit(expInfo, userExp) {
    if (!expInfo || expInfo.minYears === null || expInfo.minYears === undefined) return false;
    return expInfo.strictGreater ? expInfo.minYears >= userExp : expInfo.minYears > userExp;
  }

  // Extract structured experience requirement details from title + full job description
  function extractExperienceInfo(title, description) {
    const cleanTitle = normalizeJobText(title).toLowerCase();
    let fullText = normalizeJobText(`${title || ''}\n${description || ''}`).toLowerCase();

    // Collapse worded-with-digit patterns like "three (3) years" -> "3 years"
    fullText = fullText.replace(
      /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen)\s*\(\s*(\d+(?:\.\d+)?)\s*\)(?=[ \t]*(?:\+|to|-|~|years?|yrs?|year\(s\)|yr\(s\)))/gi,
      '$1'
    );

    const requiredMatches = [];
    const structuredPreferredMatches = [];

    const hasRangePrefix = (before) =>
      /(?:\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen)[ \t]*(?:\+[ \t]*)?(?:to|-|~)[ \t]*$/i.test(before);

    const isUpperBoundOnly = (before) =>
      /(?<!\bnot[ \t]+)(?<!\bno[ \t]+)\b(?:up[ \t]*to|upto|less[ \t]+than|under|below|max\.?|maximum|no[ \t]+more[ \t]+than|not[ \t]+more[ \t]+than|not[ \t]+exceeding|at[ \t]+most|within)[ \t]*(?:of[ \t]+)?$/i.test(before);

    const isNegatedNoExp = (before, after) =>
      /\b(?:no|without|zero|not[ \t]+requiring)[ \t]+$/i.test(before) ||
      /^[ \t]*(?:of[ \t]+(?:prior[ \t]+|previous[ \t]+|relevant[ \t]+)?experience[ \t]+)?(?:is[ \t]+)?not[ \t]+(?:required|mandatory|needed|necessary|essential)\b/i.test(after);

    const isNonCandidateContext = (line, clause, rawText, before, after) => {
      // Education duration ("3-year degree", "4 years bachelor's") when not followed by experience
      if (/^[ \t]*(?:of[ \t]+)?(?:full[\s-]?time[ \t]+)?(?:degree|bachelor'?s?|master'?s?|diploma|graduation|undergraduate|postgraduate|course|program|b\.?[ \t]*tech|b\.?[ \t]*e\b|b\.?[ \t]*sc|bca|b\.?[ \t]*com|m\.?[ \t]*tech|mca|mba|college|university|schooling)\b/i.test(after)) {
        return true;
      }
      // Bond / agreement / age / warranty / contract duration / career gap / probation
      if (
        /^[ \t]*(?:old|of[ \t]+age|ago|bond|service[ \t]+agreement|lock[\s-]?in|commitment|warranty|guarantee|validity|lease|probation|career[ \t]+gap|education[ \t]+gap|employment[ \t]+gap|gap\b|notice\b|contract\b|tenure\b|subscription\b|visa\b|passport\b|in[ \t]+(?:business|operation|operations|existence|the[ \t]+market)|of[ \t]+(?:excellence|innovation|trust|legacy|success|heritage|growth|leadership|service|operations?|industry[ \t]+leadership))\b/i.test(after) ||
        /\b(?:business|operation|operations|existence|the[ \t]+market)\b/i.test(`${rawText}${after.slice(0, 25)}`) && /\byears?(?:\(s\))?[ \t]+in[ \t]+(?:business|operation|operations|existence|the[ \t]+market)\b/i.test(`${rawText}${after.slice(0, 25)}`)
      ) {
        return true;
      }
      if (/\b(?:bond|service[ \t]+agreement|lock[\s-]?in|warranty|guarantee|validity|age|aged|age[ \t]+limit|minimum[ \t]+age|career[ \t]+gap|education[ \t]+gap|employment[ \t]+gap|gap[ \t]+of|probation|stay[ \t]+(?:with[ \t]+us[ \t]+)?for(?:\s+at\s+least)?|commit[ \t]+for(?:\s+at\s+least)?|minimum[ \t]+(?:stay|commitment|tenure|bond)(?:\s+of|\s+is|\s*:)?|contract[ \t]+(?:duration|length|period)(?:\s+of|\s+is|\s*:)?|fixed[\s-]term[ \t]+contract(?:\s+of|\s+for)?|passed[ \t]+out[ \t]+in(?:\s+the)?(?:\s+last)?|graduated[ \t]+in(?:\s+the)?(?:\s+last)?|founded|established|celebrating|history[ \t]+of|legacy[ \t]+of|heritage[ \t]+of|operating[ \t]+for|in[ \t]+(?:business|the[ \t]+market|the[ \t]+industry)[ \t]+for|serving[ \t]+(?:clients|customers|businesses|patients|students)[ \t]+for|since|every|next|past|last|for[ \t]+(?:the[ \t]+)?(?:past|last|next|over|more[ \t]+than|nearly|almost|around|about)|over[ \t]+the[ \t]+(?:past|last|next)|in[ \t]+the[ \t]+(?:past|last|next))[ \t]*$/i.test(before)) {
        return true;
      }
      // Company-self boast ("With 15+ years of experience, Acme Corp is a leading...", "We have 20+ years of experience")
      const hasCandidateReqWord = /\b(?:require|required|requires|requiring|looking[ \t]+for|seeking|must[ \t]+have|should[ \t]+have|need|needed|needs|candidate|applicant|you[ \t]+have|you[ \t]+bring|minimum|min\.?|at[ \t]*least|atleast|experience[ \t]*:|exp[ \t]*:|total[ \t]+work|qualifications?)\b/i.test(line);
      if (/\b(?:we|our[ \t]+(?:company|team|firm|organization|agency|founders?|leadership|group)|the[ \t]+company)\s+(?:has|have|had|brings?|holds?|boasts?|offers?|celebrates?)[ \t]+$/i.test(before)) {
        return true;
      }
      if (!hasCandidateReqWord && /\b(?:has[ \t]+been[ \t]+(?:a[ \t]+leading|serving|delivering|providing|operating)|is[ \t]+a[ \t]+leading|serving[ \t]+(?:clients|customers|businesses|patients|students|fortune)|combined[ \t]+(?:leadership|experience|expertise)|industry[ \t]+leadership|years[ \t]+ago|founded|established|celebrating|backed[ \t]+by|trusted[ \t]+for|in[ \t]+business[ \t]+since)\b/i.test(line)) {
        return true;
      }
      // Clause-level company history intro with leading company description immediately after comma
      if (/^[ \t]*(?:of[ \t]+(?:industry[ \t]+|proven[ \t]+|combined[ \t]+)?experience[ \t]*)?,[ \t]*(?:we|our[ \t]+(?:company|firm|team|organization)|[a-z0-9&' .-]{2,35}[ \t]+is[ \t]+(?:a|an|one[ \t]+of)[ \t]+(?:leading|global|premier|pioneering|trusted|top|fast))/i.test(after)) {
        return true;
      }
      // Bare "years in business" etc. already checked above; guard "years old" inside clause
      if (/\b(?:aged?|age[ \t]+limit|years[ \t]+old|years[ \t]+of[ \t]+age)\b/i.test(clause)) {
        return true;
      }
      return false;
    };

    const classifyMatch = (rawText, start, end, minYears, strictGreater, isSingleMatch) => {
      if (isNaN(minYears) || minYears < 0 || minYears > 25) return;
      const { lineStart, line } = getLineBounds(fullText, start, end);
      const { clauseStart, clauseEnd, clause } = getClauseBounds(fullText, start, end);
      const before = fullText.slice(Math.max(lineStart, start - 75), start);
      const after = fullText.slice(end, Math.min(fullText.length, end + 95));

      if (isSingleMatch && hasRangePrefix(before)) return;
      if (isNonCandidateContext(line, clause, rawText, before, after)) return;

      let effectiveMin = minYears;
      let effectiveStrict = Boolean(strictGreater);

      if (isNegatedNoExp(before, after)) {
        effectiveMin = 0;
        effectiveStrict = false;
      } else if (isSingleMatch && isUpperBoundOnly(before)) {
        effectiveMin = 0;
        effectiveStrict = false;
      } else if (
        /\b(?:not|no)[ \t]+(?:more[ \t]+than|exceeding|over|above)[ \t]*$/i.test(before) ||
        (/^(?:more[ \t]+than|greater[ \t]+than|exceeding|over|above|>)/i.test(rawText.trim()) && /\b(?:not|no)[ \t]+$/i.test(before))
      ) {
        effectiveMin = 0;
        effectiveStrict = false;
      }

      // Separate preferred/optional mentions from hard requirements
      const afterShort = fullText.slice(end, Math.min(clauseEnd, end + 40));
      const clauseHasRequired = /\b(?:required|mandatory|must[ \t]+have|minimum|min\.?|at[ \t]*least|atleast|essential|needed)\b/i.test(clause);
      const isProseOptional = !clauseHasRequired && /\b(?:is[ \t]+a[ \t]+plus|would[ \t]+be[ \t]+a[ \t]+plus|a[ \t]+plus|nice[\s-]to[\s-]have|bonus|added[ \t]+advantage|an[ \t]+advantage|desirable|desired|optional)\b/i.test(clause);
      const isStructuredPreferred = /\([ \t]*preferred[ \t]*\)/i.test(afterShort) || (!clauseHasRequired && /\bpreferred\b/i.test(clause));

      if (isProseOptional) return;

      const entry = {
        minYears: effectiveMin,
        strictGreater: effectiveStrict,
        raw: normalizeJobText(rawText).replace(/\s+/g, ' ').trim(),
        start,
        end
      };

      if (isStructuredPreferred) {
        structuredPreferredMatches.push(entry);
      } else {
        requiredMatches.push(entry);
      }
    };

    const runRegex = (regex, handler) => {
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(fullText)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        handler(m);
      }
    };

    // A. Range patterns ("0-1 year", "2-4 yrs", "3 to 5 years", "3 - 5 year(s)")
    runRegex(
      new RegExp(`(${NUM_STR})[ \\t]*(?:\\+[ \\t]*)?(?:to|-|~)[ \\t]*(${NUM_STR})[ \\t]*\\+?[ \\t]*${YEAR_UNIT}(?!\\w)`, 'gi'),
      (m) => {
        const minVal = parseNumericToken(m[1]);
        const maxVal = parseNumericToken(m[2]);
        if (isNaN(minVal) || isNaN(maxVal) || maxVal < minVal || maxVal > 35) return;
        classifyMatch(m[0], m.index, m.index + m[0].length, minVal, false, false);
      }
    );

    // B. Prefix range without trailing unit ("Experience: 3 - 5", "Exp (in years): 2-4", "Years of experience: 3 to 5")
    runRegex(
      new RegExp(
        `(?:years?[ \\t]+of[ \\t]+(?:[a-z]+[ \\t]+)?experience|(?:total[ \\t]+|relevant[ \\t]+|work[ \\t]+|minimum[ \\t]+|min\\.?[ \\t]+|required[ \\t]+)?(?:experience|exp\\.?(?!\\w))(?:[ \\t]*(?:required|needed|mandatory|total|relevant|work|in[ \\t]+years|\\(in[ \\t]+years\\)|\\(years\\)|range))?)[ \\t]*[:\\-][ \\t]*(?:min\\.?|minimum|at[ \\t]*least|atleast)?[ \\t]*(${NUM_STR})[ \\t]*(?:to|-|~)[ \\t]*(${NUM_STR})(?![ \\t]*(?:months?|mos?|days?|weeks?|hrs?|hours?|lpa|lakhs?|k|%|cr|crores?|\\/|\\d))`,
        'gi'
      ),
      (m) => {
        const minVal = parseNumericToken(m[1]);
        const maxVal = parseNumericToken(m[2]);
        if (isNaN(minVal) || isNaN(maxVal) || maxVal < minVal || maxVal > 35) return;
        classifyMatch(m[0], m.index, m.index + m[0].length, minVal, false, false);
      }
    );

    // C. Strict greater-than ("more than 2 years", "over 2 yrs", "above 2 years", "> 2 years")
    runRegex(
      new RegExp(`(?:more[ \\t]+than|greater[ \\t]+than|over|above|exceeding|>)[ \\t]*(${NUM_STR})[ \\t]*\\+?[ \\t]*${YEAR_UNIT}(?!\\w)`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, true, true);
      }
    );

    // D. Prefix single ("Experience: 3+", "Experience required: >2 years", "Experience (in years): 3", "Years of experience: 3+")
    runRegex(
      new RegExp(
        `(?:years?[ \\t]+of[ \\t]+(?:[a-z]+[ \\t]+)?experience|(?:total[ \\t]+|relevant[ \\t]+|work[ \\t]+|minimum[ \\t]+|min\\.?[ \\t]+|required[ \\t]+)?(?:experience|exp\\.?(?!\\w))(?:[ \\t]*(?:required|needed|mandatory|is|of|in[ \\t]+years|\\(in[ \\t]+years\\)|\\(years\\))){0,3})[ \\t]*[:\\-][ \\t]*(?:(more[ \\t]+than|greater[ \\t]+than|over|above|exceeding|>)[ \\t]*|(?:>=|min\\.?|minimum|at[ \\t]*least|atleast|around|approx\\.?)?[ \\t]*)(${NUM_STR})(?:[ \\t]*(\\+))?(?![ \\t]*(?:to|-|~)[ \\t]*\\d)(?![ \\t]*(?:months?|mos?|days?|weeks?|hrs?|hours?|lpa|lakhs?|k|%|cr|crores?|\\/|\\d|old\\b))`,
        'gi'
      ),
      (m) => {
        const isStrict = Boolean(m[1]);
        const val = parseNumericToken(m[2]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, isStrict, true);
      }
    );

    // E. Minimum / at least / >= ("minimum 3 years", "min. 3 yrs", "at least 3 years", "atleast 3 yrs", ">= 3 years")
    runRegex(
      new RegExp(`(?:minimum|min\\.?|at[ \\t]*least|atleast|>=)[ \\t]*(?:of[ \\t]+)?(${NUM_STR})[ \\t]*\\+?[ \\t]*${YEAR_UNIT}(?!\\w)`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // F. Plus / and above / or more ("3+ years", "3+ yrs", "3 years+", "3 years and above", "3 or more years")
    runRegex(
      new RegExp(`(${NUM_STR})[ \\t]*\\+[ \\t]*${YEAR_UNIT}(?!\\w)|(${NUM_STR})[ \\t]*${YEAR_UNIT}[ \\t]*(?:\\+|and[ \\t]+above|&[ \\t]*above|or[ \\t]+more|or[ \\t]+above)|(${NUM_STR})[ \\t]+or[ \\t]+more[ \\t]+${YEAR_UNIT}(?!\\w)`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1] || m[2] || m[3]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // G. General "N year(s) [of/in/with ...] experience/exp" (allows up to 4 adjective/domain words on same line)
    runRegex(
      new RegExp(`(${NUM_STR})[ \\t]*${YEAR_UNIT}(?:'s?|[ \\t]+(?:of|in|with))?[ \\t]+(?:[a-z0-9/&'-]+[ \\t]+){0,4}(?:experience|exp\\.?(?!\\w))`, 'gi'),
      (m) => {
        // Ignore if the matched middle words themselves contain "year"/"yr" (avoids bridging two separate mentions)
        if (/\b(?:years?|yrs?)\b/i.test(m[0].slice(m[1].length + 5, m[0].length - 10))) return;
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // H. Indeed structured qualification lines & suffix keywords ("Total work: 3 years (Required)", "SQL: 3 years (Preferred)", "3 years required")
    runRegex(
      new RegExp(`(${NUM_STR})[ \\t]*${YEAR_UNIT}[ \\t]*(?:\\([ \\t]*(?:required|mandatory|preferred|min\\.?|minimum)[ \\t]*\\)|\\b(?:required|mandatory|minimum|needed|preferred)\\b|\\bmin\\.?(?!\\w))`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // I. Requirement verb + N years without repeating word "experience" ("must have 3 years in SQL", "requires 3 years working with Excel")
    runRegex(
      new RegExp(`(?:require[sd]?|must[ \\t]+have|should[ \\t]+have|need(?:s)?|looking[ \\t]+for|seeking|possess|candidate[ \\t]+with)[ \\t]+(?:at[ \\t]+least[ \\t]+|min\\.?[ \\t]+|minimum[ \\t]+(?:of[ \\t]+)?)?(${NUM_STR})[ \\t]*\\+?[ \\t]*${YEAR_UNIT}(?!\\w)`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // J. Bullet/phrase with "N years in/working/as a/managing/..." (same line)
    runRegex(
      new RegExp(`(${NUM_STR})[ \\t]*\\+?[ \\t]*${YEAR_UNIT}(?=[ \\t]+(?:in|working|managing|leading|handling|developing|building|supporting|using|as[ \\t]+a)[ \\t]+)`, 'gi'),
      (m) => {
        const val = parseNumericToken(m[1]);
        classifyMatch(m[0], m.index, m.index + m[0].length, val, false, true);
      }
    );

    // 1. If any hard/unqualified experience requirements were found, pick the STRICTEST minimum
    if (requiredMatches.length > 0) {
      let strictest = requiredMatches[0];
      for (let i = 1; i < requiredMatches.length; i++) {
        if (compareExperienceReqs(requiredMatches[i], strictest) > 0) {
          strictest = requiredMatches[i];
        }
      }
      return {
        minYears: strictest.minYears,
        strictGreater: strictest.strictGreater,
        raw: strictest.raw,
        source: 'required',
        preferredOnly: false
      };
    }

    // 2. Check genuine fresher / entry-level signals (only when NO explicit required experience exists)
    const hasTitleFresher = /(?:^|[\s,(/\-])(?:fresher|freshers|entry[\s-]level|trainee|intern|internship)(?=$|[\s,.)/\-])/i.test(cleanTitle);
    const hasExplicitFresherLine = /^\s*(?:fresher|freshers|entry[\s-]level|no experience|0 years?)\s*$/im.test(fullText);
    const hasFresherPhrase = (() => {
      const fresherRegex = /\b(?:freshers?(?:[ \t]+(?:are|is|can|may))?[ \t]+(?:welcome|apply|eligible|encouraged|preferred)|suitable[ \t]+for[ \t]+freshers?|open[ \t]+to[ \t]+freshers?|entry[\s-]level[ \t]+(?:role|position|job|candidate|opportunity)|no[ \t]+(?:prior[ \t]+|previous[ \t]+)?experience[ \t]+(?:required|needed|necessary)|experience[ \t]*[:\-][ \t]*fresher|experience[ \t]+(?:is[ \t]+)?not[ \t]+required)\b/gi;
      let m;
      while ((m = fresherRegex.exec(fullText)) !== null) {
        const { clause } = getClauseBounds(fullText, m.index, m.index + m[0].length);
        if (!/\b(?:need[ \t]+not|not[ \t]+for|not[ \t]+an?|not[ \t]+suitable|not[ \t]+eligible|cannot|can't|won't|will[ \t]+not|no[ \t]+freshers?)\b/i.test(clause)) {
          return true;
        }
      }
      return false;
    })();

    if (hasTitleFresher || hasExplicitFresherLine || hasFresherPhrase) {
      return { minYears: 0, strictGreater: false, raw: 'fresher/entry-level', source: 'fresher', preferredOnly: false };
    }

    // 3. Fall back to Indeed structured/standalone Preferred experience when nothing else is listed
    if (structuredPreferredMatches.length > 0) {
      let strictest = structuredPreferredMatches[0];
      for (let i = 1; i < structuredPreferredMatches.length; i++) {
        if (compareExperienceReqs(structuredPreferredMatches[i], strictest) > 0) {
          strictest = structuredPreferredMatches[i];
        }
      }
      return {
        minYears: strictest.minYears,
        strictGreater: strictest.strictGreater,
        raw: strictest.raw,
        source: 'preferred',
        preferredOnly: true
      };
    }

    // 4. Senior role title hint (when no explicit years appear in description)
    if (isSeniorRoleTitle(title)) {
      return { minYears: 4, strictGreater: false, raw: String(title || '').trim(), source: 'senior_title', preferredOnly: false };
    }

    return { minYears: null, strictGreater: false, raw: '', source: 'unlisted', preferredOnly: false };
  }

  // Backward-compatible numeric wrapper for experience requirement parsing
  function parseExperienceRequirement(title, description) {
    const info = extractExperienceInfo(title, description);
    return info.minYears;
  }

  function findJobViewPane(doc = document) {
    const candidates = [
      '#jobsearch-ViewjobPaneWrapper',
      'div[data-testid="jobsearch-ViewjobPaneWrapper"]',
      '#vjs-container',
      '.jobsearch-RightPane',
      '.jobsearch-JobComponent',
      '#viewJobSSRRoot'
    ];
    let firstVisible = null;
    for (const sel of candidates) {
      const el = doc.querySelector(sel);
      if (el && (doc !== document || el.offsetWidth > 0 || el.offsetHeight > 0)) {
        if (findDescriptionElement(el, doc)) {
          return { container: el, doc, iframe: null };
        }
        if (!firstVisible) firstVisible = el;
      }
    }
    const iframe = doc.querySelector('iframe#vjs-container-iframe, iframe[name="vjs-container-iframe"], iframe[src*="viewjob"]');
    if (iframe) {
      try {
        const idoc = iframe.contentDocument || iframe.contentWindow?.document;
        if (idoc && idoc.body) {
          const inner = idoc.querySelector('#viewJobSSRRoot, .jobsearch-JobComponent, #jobsearch-ViewjobPaneWrapper') || idoc.body;
          if (findDescriptionElement(inner, idoc) || !firstVisible) {
            return { container: inner, doc: idoc, iframe };
          }
        }
      } catch (_) {}
    }
    if (firstVisible) {
      return { container: firstVisible, doc, iframe: null };
    }
    return { container: null, doc, iframe: null };
  }

  function findDescriptionElement(scope, doc = document) {
    const root = scope || doc;
    if (!root) return null;
    return root.querySelector(
      '#jobDescriptionText, [data-testid="jobDescriptionText"], .jobsearch-jobDescriptionText, [id^="jobDescriptionText"], .jobsearch-JobComponent-description'
    );
  }

  function getCardTitle(card) {
    if (!card) return '';
    const spanTitle = card.querySelector('h2.jobTitle span[title], a.jcs-JobTitle span[title]')?.getAttribute('title');
    if (spanTitle && spanTitle.trim()) return spanTitle.trim();
    return (card.querySelector('h2.jobTitle, .jobTitle, a.jcs-JobTitle')?.textContent || '').trim();
  }

  function getCardCompany(card) {
    if (!card) return '';
    return (card.querySelector('[data-testid="company-name"], span[data-testid="company-name"], .companyName')?.textContent || '').trim();
  }

  function getPaneTitle(pane) {
    if (!pane) return '';
    return (pane.querySelector(
      'h2[data-testid="simpler-jobTitle"], [data-testid="jobsearch-JobInfoHeader-title"], .jobsearch-JobInfoHeader-title, h1.jobTitle, h2.jobTitle'
    )?.textContent || '').trim();
  }

  function getPaneCompany(pane) {
    if (!pane) return '';
    return (pane.querySelector(
      'div[data-testid="inlineHeader-companyName"], [data-company-name="true"], [data-testid="company-name"], .companyName'
    )?.textContent || '').trim();
  }

  // Strictly inspect job key inside the right-side pane (never document-wide, avoiding matching left-side cards)
  function getPaneJobKey(container, doc = document) {
    if (!container) return null;
    const directJk = container.getAttribute?.('data-jk');
    if (directJk) return directJk;

    const scopedSelectors = [
      '#indeedApplyButton',
      '[data-testid="viewjob-indeed-apply"]',
      '[data-testid*="indeed-apply" i]',
      '#applyButtonLinkContainer a[href]',
      '[data-testid="apply-button"] a[href]',
      '[data-testid="save-job-button"][data-jk]',
      'button[data-jk]',
      'h2[data-testid="simpler-jobTitle"] a[href]',
      '.jobsearch-JobInfoHeader-title-container a[href]',
      '[data-testid="jobsearch-JobInfoHeader-title"] a[href]',
      '[data-jk]'
    ];

    for (const sel of scopedSelectors) {
      const nodes = container.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.closest?.('[data-testid*="similar" i], [class*="SimilarJobs" i], [id*="similar" i], [data-testid*="related" i], [data-testid*="recommend" i], [class*="job_seen_beacon" i], [class*="RelatedJobs" i], .tapItem')) continue;
        const attrJk = el.getAttribute?.('data-jk');
        if (attrJk) return attrJk;
        const href = el.getAttribute?.('href') || '';
        const jkFromHref = extractJkFromUrl(href);
        if (jkFromHref) return jkFromHref;
      }
    }

    if (doc && doc !== document) {
      const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
      const jkFromCanonical = extractJkFromUrl(canonical);
      if (jkFromCanonical) return jkFromCanonical;
    }

    return null;
  }

  // Extract clean text preserving line boundaries in both live DOM and DOMParser documents
  function extractStructuredText(rootEl) {
    if (!rootEl) return '';
    try {
      const clone = rootEl.cloneNode(true);
      const noiseSelectors = [
        'script', 'style', 'svg', 'noscript',
        '[data-testid*="similar" i]', '[class*="SimilarJobs" i]', '[id*="similar" i]',
        '[data-testid*="report" i]', '[class*="ReportJob" i]', 'button[aria-label*="report job" i]',
        '[data-testid*="company-review" i]', '[id*="mosaic-vj" i]'
      ];
      clone.querySelectorAll(noiseSelectors.join(',')).forEach(n => n.remove());
      clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
      const blockTags = 'p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, ul, ol, dt, dd, blockquote';
      clone.querySelectorAll(blockTags).forEach(el => {
        if (el.parentNode) {
          el.appendChild(el.ownerDocument.createTextNode('\n'));
        }
      });
      return normalizeJobText(clone.textContent || '')
        .split('\n')
        .map(line => line.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
    } catch (_) {
      return normalizeJobText(rootEl.innerText || rootEl.textContent || '').trim();
    }
  }

  function extractJobDescriptionText(viewPane, descEl) {
    const paneText = viewPane ? extractStructuredText(viewPane) : '';
    const descText = descEl ? extractStructuredText(descEl) : '';
    if (paneText && (!descEl || (viewPane && viewPane.contains && viewPane.contains(descEl)))) {
      return paneText;
    }
    return [paneText, descText].filter(Boolean).join('\n').trim();
  }

  function isPaneLoading(container, descEl) {
    if (!descEl) return true;
    if (container?.getAttribute?.('aria-busy') === 'true') return true;
    if (container?.querySelector?.('[aria-busy="true"]')) {
      const busyDesc = descEl.closest?.('[aria-busy="true"]');
      if (busyDesc) return true;
    }
    return false;
  }

  // Inspect Apply Button type in details pane
  function inspectApplyButton(detailsPane) {
    const scope = detailsPane || document;
    const isVisible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0));
    const resolveAbsUrl = (raw) => {
      if (!raw) return '';
      try { return new URL(raw, window.location.origin).href; } catch (_) { return raw; }
    };
    const isExternalRedirectHref = (raw) => {
      if (!raw) return false;
      return /(?:indeed\.com|indeed\.co\.[a-z]{2})\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|\?|$)/i.test(String(raw)) ||
             /^\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|\?|$)/i.test(String(raw));
    };

    const allClickables = Array.from(scope.querySelectorAll('button, a, div[role="button"], input[type="button"], input[type="submit"]'))
      .filter(isVisible);

    // 1. Check explicit "Apply with Indeed" / Indeed Apply selectors FIRST
    const indeedSelector = Array.from(scope.querySelectorAll(
      '#indeedApplyButton, button[id="indeedApplyButton"], [data-testid="viewjob-indeed-apply"], [data-testid*="indeed-apply" i], [data-testid*="indeedApply" i], [data-indeed-apply="true"], a[href*="smartapply.indeed.com"], a[href*="indeedapply"], button[aria-label*="Apply with Indeed" i], button[aria-label*="Easily apply" i], a[aria-label*="Apply with Indeed" i]'
    )).find(isVisible);

    if (indeedSelector) {
      const url = resolveAbsUrl(indeedSelector.getAttribute?.('href') || indeedSelector.href || indeedSelector.closest('a')?.getAttribute?.('href') || indeedSelector.closest('a')?.href || indeedSelector.querySelector('a')?.href || '');
      return { type: 'indeed_apply', element: indeedSelector, url };
    }

    // 2. Check explicit "Apply on company site" / external redirect links BEFORE generic "Apply now" text
    const companySiteSelector = Array.from(scope.querySelectorAll(
      'a[aria-label*="Apply on company site" i], a[aria-label*="Apply on employer site" i], #applyButtonLinkContainer a, a[id="applyButtonLinkContainer"], [data-testid="apply-button"] a'
    )).find(isVisible);

    if (companySiteSelector) {
      const url = resolveAbsUrl(companySiteSelector.getAttribute?.('href') || companySiteSelector.href || '');
      return { type: 'company_site', element: companySiteSelector, url };
    }

    const indeedByText = allClickables.find(el => {
      const txt = (el.textContent || el.value || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const rawHref = el.getAttribute?.('href') || el.closest?.('a')?.getAttribute?.('href') || el.href || '';
      const isExternalHint = isExternalRedirectHref(rawHref) ||
        (/opens in (?:a )?new tab/i.test(aria) && !/smartapply|indeedapply/i.test(rawHref));
      if (isExternalHint) return false;
      return txt.includes('apply with indeed') || aria.includes('apply with indeed') ||
             txt === 'easily apply' || aria.includes('easily apply') ||
             txt === 'apply now' || aria.includes('apply now');
    });

    if (indeedByText) {
      const url = resolveAbsUrl(indeedByText.getAttribute?.('href') || indeedByText.href || indeedByText.closest('a')?.href || indeedByText.querySelector('a')?.href || '');
      return { type: 'indeed_apply', element: indeedByText, url };
    }

    const companyByText = allClickables.find(el => {
      const txt = (el.textContent || el.value || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const rawHref = el.getAttribute?.('href') || el.closest?.('a')?.getAttribute?.('href') || el.href || '';
      return txt.includes('apply on company site') || aria.includes('apply on company site') ||
             txt.includes('apply on employer site') || aria.includes('apply on employer site') ||
             txt.includes('apply on company website') ||
             txt.includes('continue to application') || aria.includes('continue to application') ||
             isExternalRedirectHref(rawHref);
    });

    if (companyByText) {
      const url = resolveAbsUrl(companyByText.closest('a')?.getAttribute?.('href') || companyByText.closest('a')?.href || companyByText.querySelector('a')?.getAttribute?.('href') || companyByText.querySelector('a')?.href || companyByText.getAttribute?.('href') || companyByText.href || '');
      return { type: 'company_site', element: companyByText, url };
    }

    return { type: 'unknown', element: null };
  }

  // Fetch full job description from same-origin /viewjob?jk=... when right-side pane fails to sync
  async function fetchJobDetailsFallback(jk, diagOut = null) {
    const setReason = (reason) => {
      if (diagOut && typeof diagOut === 'object') diagOut.fallbackReason = reason;
    };
    if (!hasRealJk(jk)) {
      setReason('no_valid_jk');
      return null;
    }
    if (typeof fetch !== 'function' || typeof DOMParser !== 'function') {
      setReason('fetch_unavailable');
      return null;
    }
    const url = `${window.location.origin}/viewjob?jk=${encodeURIComponent(jk)}`;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const timer = controller ? setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 6000) : null;
    try {
      const resp = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Accept': 'text/html' },
        signal: controller ? controller.signal : undefined
      });
      if (!resp) {
        setReason('no_response');
        return null;
      }
      if (!resp.ok) {
        setReason(`http_${resp.status}${resp.statusText ? ` (${resp.statusText})` : ''}`);
        return null;
      }
      const html = await resp.text();
      if (!html) {
        setReason('empty_html');
        return null;
      }
      const lowerHtml = html.toLowerCase();
      // Do not treat verification/captcha/auth walls as valid job descriptions
      if (
        (lowerHtml.includes('cf-chl-') || lowerHtml.includes('just a moment...') || lowerHtml.includes('captcha')) &&
        !lowerHtml.includes('jobdescriptiontext')
      ) {
        setReason('captcha_challenge');
        return null;
      }
      const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
      const root = parsedDoc.querySelector('#viewJobSSRRoot, .jobsearch-JobComponent, #jobsearch-ViewjobPaneWrapper') || parsedDoc.body;
      const descEl = findDescriptionElement(root, parsedDoc);
      if (!descEl) {
        setReason('no_desc_selector');
        return null;
      }
      const descText = extractStructuredText(descEl);
      if (descText.length < 30) {
        setReason(`desc_too_short_${descText.length}`);
        return null;
      }
      return { source: 'fetch', container: root, doc: parsedDoc, descEl };
    } catch (err) {
      if (timedOut || err?.name === 'AbortError') {
        setReason('timeout');
      } else {
        setReason(`network_error:${err?.message || 'unknown'}`);
      }
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Wait for right-side job description to actually switch to and match the clicked card
  async function waitForJobDetails(card, maxWaitMs = 6000, diagOut = null) {
    const setPaneReason = (reason) => {
      if (diagOut && typeof diagOut === 'object') diagOut.paneReason = reason;
    };
    const cardTitle = getCardTitle(card);
    const cardCompany = getCardCompany(card);
    const cardJk = card?.getAttribute('data-jk') || card?.querySelector('[data-jk]')?.getAttribute('data-jk') ||
                   card?.querySelector('a[id^="job_"]')?.id?.replace('job_', '') || null;
    const realCardJk = hasRealJk(cardJk) ? cardJk : null;

    // Snapshot previous pane state BEFORE clicking so we never accept stale previous-card details
    const prevPane = findJobViewPane(document);
    const prevVjk = getUrlParam('vjk');
    const prevPaneJk = prevPane.container ? getPaneJobKey(prevPane.container, prevPane.doc) : null;
    const prevDescEl = prevPane.container ? findDescriptionElement(prevPane.container, prevPane.doc) : null;
    const prevDescSig = prevDescEl ? getTextSignature(prevDescEl.textContent) : '';
    const prevTitleNorm = normalizeTitleForMatch(prevPane.container ? getPaneTitle(prevPane.container) : '');

    const paneMatchesCurrentCard = (pane, descEl, elapsedMs) => {
      if (!pane?.container) {
        setPaneReason('no_pane');
        return false;
      }
      if (!descEl) {
        setPaneReason('no_desc_el');
        return false;
      }
      if (isPaneLoading(pane.container, descEl)) {
        setPaneReason('loading');
        return false;
      }
      const descClean = normalizeJobText(descEl.textContent || '').trim();
      if (descClean.length < 30) {
        setPaneReason(`desc_too_short_${descClean.length}`);
        return false;
      }

      const paneJk = getPaneJobKey(pane.container, pane.doc);
      const urlVjk = getUrlParam('vjk');
      const paneTitle = getPaneTitle(pane.container);
      const paneCompany = getPaneCompany(pane.container);
      const descSig = getTextSignature(descClean);
      const descUpdated = !prevDescSig || descEl !== prevDescEl || descSig !== prevDescSig;

      // Reject immediately if the pane explicitly advertises a DIFFERENT job key
      if (realCardJk && paneJk && paneJk !== realCardJk) {
        setPaneReason(`jk_mismatch:${paneJk}!=${realCardJk}`);
        return false;
      }

      // Rule 1: Pane itself carries the exact matching jk
      if (realCardJk && paneJk && paneJk === realCardJk) {
        if (prevPaneJk === realCardJk || descUpdated || elapsedMs >= 1500) {
          return true;
        }
        setPaneReason('jk_match_stale');
        return false;
      }

      // Rule 2: URL ?vjk= matches cardJk AND pane content switched / matches title
      if (realCardJk && urlVjk && urlVjk === realCardJk) {
        const titleOk = !cardTitle || !paneTitle || titlesMatch(cardTitle, paneTitle);
        if (prevVjk === realCardJk && titleOk) return true;
        if (descUpdated && titleOk) return true;
        setPaneReason(!titleOk ? `vjk_title_mismatch:${paneTitle.slice(0, 40)}` : 'vjk_stale_content');
        return false;
      }

      // Rule 3: No jk present on pane or URL -> require strict title (+ company) match & content update
      if (cardTitle && paneTitle && titlesMatch(cardTitle, paneTitle) && companiesMatch(cardCompany, paneCompany)) {
        const titleChanged = prevTitleNorm && normalizeTitleForMatch(cardTitle) !== prevTitleNorm;
        if (!titleChanged || descUpdated || normalizeTitleForMatch(paneTitle) !== prevTitleNorm) {
          return true;
        }
        setPaneReason('stale_content');
        return false;
      }

      if (!paneTitle) {
        setPaneReason('no_pane_title');
      } else if (cardTitle && !titlesMatch(cardTitle, paneTitle)) {
        setPaneReason(`title_mismatch:${paneTitle.slice(0, 40)}`);
      } else {
        setPaneReason(`company_mismatch:${paneCompany.slice(0, 40)}`);
      }
      return false;
    };

    // Fast path: Card #1 is often already pre-selected and fully rendered on initial load
    if (paneMatchesCurrentCard(prevPane, prevDescEl, 0)) {
      return { source: 'pane', container: prevPane.container, doc: prevPane.doc, descEl: prevDescEl };
    }

    const clickable = card?.querySelector('h2.jobTitle a, a.jcs-JobTitle, a[data-jk], h2 a') || card;
    triggerClick(clickable);

    const start = Date.now();
    let retriedClick = false;
    await sleep(350);

    while (Date.now() - start < maxWaitMs) {
      if (isHalted) return null;
      const elapsed = Date.now() - start;

      // Retry click once if React missed the initial click right after scroll
      if (!retriedClick && elapsed >= 2200) {
        retriedClick = true;
        triggerClick(clickable);
      }

      const pane = findJobViewPane(document);
      const descEl = pane.container ? findDescriptionElement(pane.container, pane.doc) : null;
      if (paneMatchesCurrentCard(pane, descEl, elapsed)) {
        return { source: 'pane', container: pane.container, doc: pane.doc, descEl };
      }

      await sleep(200);
    }

    // Never return a stale previous-card description; fall back to same-origin /viewjob fetch
    if (realCardJk && !isHalted) {
      const paneNote = diagOut?.paneReason ? ` [${diagOut.paneReason}]` : '';
      log(`ℹ️ Details pane did not sync in time for "${cardTitle || realCardJk}"${paneNote}. Fetching full job description...`, 'info');
      return await fetchJobDetailsFallback(realCardJk, diagOut);
    }

    if (!realCardJk && diagOut && typeof diagOut === 'object') {
      diagOut.fallbackReason = 'no_valid_jk';
    }
    return null;
  }

  // Execute Indeed Apply wizard flow across new-tab smartapply, modal, and cross-origin iframe
  async function executeIndeedApplication(profile, settings, applyContext = {}) {
    log('Waiting for application wizard tab/modal to load...', 'info');
    await sleep(1600);

    const maxIterations = 90;
    let iteration = 0;
    let consecutiveStuckSteps = 0;
    let submitPendingCount = 0;
    let openedFallbackTab = false;
    let loggedTabMode = false;
    let loggedAuthNotice = false;

    while (iteration < maxIterations) {
      if (isHalted) return { success: false, reason: 'halted' };
      iteration++;

      // 0. Check background status for new-tab / cross-tab smartapply progress & completion
      if (applyContext.applyId) {
        const appStatus = await sendMessageAsync({ action: 'GET_APPLICATION_STATUS', applyId: applyContext.applyId }, 2500);
        if (appStatus?.status === 'applied') {
          log('🎉 Confirmation detected: Application submitted & counted!', 'success');
          return { success: true, alreadyRecorded: true };
        }
        if (appStatus?.status === 'closed') {
          log('⚠️ Application tab closed before confirmation was detected.', 'warning');
          return { success: false, reason: 'tab_closed' };
        }
        if (appStatus?.status === 'stuck') {
          log('⚠️ Application wizard stuck on unresolved questions.', 'warning');
          return { success: false, reason: 'unresolved_fields' };
        }
        if (appStatus?.status === 'auth_required') {
          if (!loggedAuthNotice) {
            log('🔐 Indeed sign-in required in application tab. Waiting for sign-in...', 'warning');
            loggedAuthNotice = true;
          }
          const idleMs = Date.now() - (appStatus.lastActivityAt || Date.now());
          if (idleMs > 120000) {
            await sendMessageAsync({ action: 'CLOSE_PENDING_APPLY_TAB', applyId: applyContext.applyId });
            return { success: false, reason: 'auth_required' };
          }
          await sleep(2000);
          continue;
        }
        if (appStatus?.status === 'in_progress') {
          if (!loggedTabMode) {
            log('📝 Filling application in smartapply tab...', 'info');
            loggedTabMode = true;
          }
          const idleMs = Date.now() - (appStatus.lastActivityAt || Date.now());
          if (idleMs > 60000) {
            log('⚠️ Application tab timed out without progress. Saving for manual review.', 'warning');
            await sendMessageAsync({ action: 'CLOSE_PENDING_APPLY_TAB', applyId: applyContext.applyId });
            return { success: false, reason: 'unresolved_fields' };
          }
          await sleep(1500);
          continue;
        }
      }

      let handled = false;
      const iframes = Array.from(document.querySelectorAll('iframe[name*="indeedapply"], iframe[id*="indeedapply"], iframe[src*="smartapply"], iframe[src*="indeedapply"], div[role="dialog"] iframe'));

      // 1. Try local window.top execution ONLY if an actual inline apply container (not an iframe wrapper) exists
      try {
        const explicitLocal = document.querySelector('[data-testid="ia-container"], #ia-container, [data-testid="ia-modal"], [data-testid="ia-JobApplication"]');
        const dialogLocal = (!explicitLocal && iframes.length === 0) ? document.querySelector('div[role="dialog"][aria-modal="true"]') : null;
        const localContainer = explicitLocal || (dialogLocal && dialogLocal.querySelector('input, select, textarea') ? dialogLocal : null);

        if (localContainer && window.IndeedAutoFormFiller) {
          if (window.IndeedAutoFormFiller.checkCaptcha()) {
            playAudioChime();
            log('⚠️ CAPTCHA detected on application! Pausing for user verification...', 'warning');
            while (window.IndeedAutoFormFiller.checkCaptcha() && !isHalted) {
              await sleep(2000);
            }
          }

          if (window.IndeedAutoFormFiller.isApplicationSubmitted(localContainer)) {
            log('🎉 Confirmation detected: Application has been submitted!', 'success');
            await sleep(1200);
            window.IndeedAutoFormFiller.closeModal();
            return { success: true };
          }

          const fillRes = window.IndeedAutoFormFiller.fillCurrentForm();
          if (fillRes > 0) {
            log(`Step ${iteration}: Auto-filled ${fillRes} fields.`, 'info');
          }
          await humanDelay(settings?.stepDelayMs || 1000);

          const advRes = await window.IndeedAutoFormFiller.advanceOrSubmit(localContainer);
          if (advRes?.action === 'submitted') {
            log('Clicked Submit Application button!', 'info');
            await sleep(2500);
            if (window.IndeedAutoFormFiller.isApplicationSubmitted(localContainer)) {
              window.IndeedAutoFormFiller.closeModal();
              return { success: true };
            }
            handled = true;
          } else if (advRes?.action === 'advanced') {
            log('Advanced to next step...', 'info');
            await sleep(1500);
            handled = true;
          }
        }
      } catch (localErr) {
        console.warn('[Auto-Applier] Local wizard step error:', localErr);
      }

      // 2. If not handled locally and an iframe is present, broadcast to active application subframes
      if (!handled && iframes.length > 0) {
        try {
          const forwardTimeoutMs = Math.max(6000, (settings?.stepDelayMs || 1500) + 4000);
          const response = await sendMessageAsync({
            action: 'FORWARD_TO_ACTIVE_TAB',
            message: { action: 'IA_FILL_AND_ADVANCE', profile, settings }
          }, forwardTimeoutMs);

          if (response && response.handled) {
            if (response.action === 'submitted') {
              log('🎉 Application submitted in application frame!', 'success');
              return { success: true };
            } else if (response.action === 'submit_pending') {
              submitPendingCount++;
              if (submitPendingCount >= 5) {
                log('⚠️ Submitted in frame, but confirmation did not appear after multiple checks.', 'warning');
                return { success: false, reason: 'unresolved_fields' };
              }
              log(`⏳ Submitted application in frame; waiting for confirmation (${submitPendingCount}/5)...`, 'info');
              await sleep(2000);
              handled = true;
            } else if (response.action === 'captcha_detected') {
              playAudioChime();
              log('⚠️ CAPTCHA detected in application frame! Pausing...', 'warning');
              await sleep(4000);
              handled = true;
            } else if (response.action === 'advanced') {
              log(`Step ${iteration}: Auto-filled ${response.filled || 0} fields & advanced in application frame.`, 'info');
              await sleep(1500);
              handled = true;
            }
          }
        } catch (frameErr) {
          console.warn('[Auto-Applier] Frame messaging error:', frameErr);
        }

        // Inspect same-origin iframes directly if accessible
        for (const iframe of iframes) {
          try {
            const idoc = iframe.contentDocument || iframe.contentWindow?.document;
            if (idoc && idoc.body) {
              const subSubmitted = idoc.querySelector('.ia-Confirmation, [data-testid="ia-Confirmation"], [data-testid="ia-SuccessView"], [data-testid*="success"]');
              if (subSubmitted || idoc.body.innerText.toLowerCase().includes('application submitted') || idoc.body.innerText.toLowerCase().includes('you applied')) {
                log('🎉 Confirmation detected in iframe: Application submitted!', 'success');
                return { success: true };
              }
            }
          } catch (_) {}
        }
      }

      // 3. Fallback: if target="_blank" click did not open a tab or modal/iframe, open applyHref via background
      if (!handled && iframes.length === 0 && !openedFallbackTab && iteration >= 2 && applyContext.applyHref && /^https?:\/\//i.test(applyContext.applyHref)) {
        openedFallbackTab = true;
        const openRes = await sendMessageAsync({
          action: 'OPEN_APPLY_TAB',
          applyId: applyContext.applyId,
          url: applyContext.applyHref
        }, 3000);
        if (openRes?.opened) {
          log('🔗 Opened smartapply application tab via fallback...', 'info');
          await sleep(1500);
          continue;
        }
      }

      if (handled) {
        consecutiveStuckSteps = 0;
      } else {
        consecutiveStuckSteps++;
        if (consecutiveStuckSteps === 2) {
          log('⚠️ Wizard waiting for input: please review any required fields or click Continue...', 'warning');
        }
        if (consecutiveStuckSteps >= 10) {
          log('⚠️ Wizard could not advance past current step. Closing modal to auto-save and proceed.', 'warning');
          window.IndeedAutoFormFiller?.closeModal();
          return { success: false, reason: 'unresolved_fields' };
        }
        await sleep(1800);
      }
    }

    window.IndeedAutoFormFiller?.closeModal();
    return { success: false, reason: 'max_steps_exceeded' };
  }

  // Open external company website link in a managed tab, extract its job description, and wait for completion
  async function verifyExternalJobFlow(job, applyInfo) {
    const rawTarget = applyInfo?.url || '';
    const isValidTarget = /^https?:\/\//i.test(rawTarget) && rawTarget !== window.location.href;
    const targetUrl = isValidTarget ? rawTarget : '';

    const startRes = await sendMessageAsync({
      action: 'VERIFY_EXTERNAL_JOB_START',
      job,
      targetUrl
    }, 8000);

    if (startRes?.cancelled) {
      return { status: 'cancelled', reason: 'halted' };
    }

    if (!startRes || !startRes.checkId) {
      return { status: 'failed', reason: 'error', detail: 'Could not start external site verification' };
    }

    if (!startRes.success && !startRes.awaitingTab) {
      return { status: 'failed', reason: 'tab_create_failed', detail: startRes.error || 'Failed to open external tab' };
    }

    // Fallback when button has no href (only click buttons or target="_blank" links so we never leave the search tab)
    if (startRes.awaitingTab) {
      if (!applyInfo?.element) {
        await sendMessageAsync({ action: 'CANCEL_EXTERNAL_CHECK', checkId: startRes.checkId }, 2000);
        return { status: 'failed', reason: 'no_external_url', detail: 'No external link URL found' };
      }
      const tag = (applyInfo.element.tagName || '').toUpperCase();
      const targetAttr = (applyInfo.element.getAttribute?.('target') || '').toLowerCase();
      if (tag === 'BUTTON' || targetAttr === '_blank' || !applyInfo.element.getAttribute?.('href')) {
        triggerClick(applyInfo.element);
      } else {
        await sendMessageAsync({ action: 'CANCEL_EXTERNAL_CHECK', checkId: startRes.checkId }, 2000);
        return { status: 'failed', reason: 'no_external_url', detail: 'No external link URL found' };
      }
    }

    const startWait = Date.now();
    const maxWaitMs = 30000;
    while (Date.now() - startWait < maxWaitMs) {
      if (isHalted) {
        await sendMessageAsync({ action: 'CANCEL_EXTERNAL_CHECK', checkId: startRes.checkId }, 2000);
        return { status: 'cancelled', reason: 'halted' };
      }
      await sleep(650);
      if (isHalted) {
        await sendMessageAsync({ action: 'CANCEL_EXTERNAL_CHECK', checkId: startRes.checkId }, 2000);
        return { status: 'cancelled', reason: 'halted' };
      }
      const st = await sendMessageAsync({ action: 'GET_EXTERNAL_CHECK_STATUS', checkId: startRes.checkId }, 3000);
      if (!st) continue;
      if (st.status === 'verified' || st.status === 'expired' || st.status === 'failed' || st.status === 'cancelled') {
        return st;
      }
    }

    await sendMessageAsync({ action: 'CANCEL_EXTERNAL_CHECK', checkId: startRes.checkId }, 2000);
    return { status: 'failed', reason: 'timeout', detail: 'Timed out waiting for external site check' };
  }

  // Process a single job card (always emits scanned: 1 atomically with its outcome)
  async function processJobCard(card, profile, settings, outcomeTracker = { recorded: false }) {
    if (isHalted) return 'halted';

    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const originalBorder = card.style.border;
    card.style.border = '2px solid #2557a7';
    card.style.borderRadius = '8px';

    const jk = card.getAttribute('data-jk') || card.querySelector('[data-jk]')?.getAttribute('data-jk') ||
               card.querySelector('a[id^="job_"]')?.id?.replace('job_', '') ||
               `job_${Date.now()}`;

    if (processedJks.has(jk) || unverifiedJksThisRun.has(jk)) {
      card.style.border = originalBorder;
      return 'already_processed';
    }

    // Click card and wait for VERIFIED right-side details (or same-origin /viewjob fallback)
    const cardTitleFallback = getCardTitle(card);
    const detailsDiag = {};
    const details = await waitForJobDetails(card, 6000, detailsDiag);
    if (isHalted) {
      card.style.border = originalBorder;
      return 'halted';
    }

    const recordSkip = async (reason) => {
      outcomeTracker.recorded = true;
      await sendMessageAsync({ action: 'UPDATE_STATS', delta: { scanned: 1, skipped: 1, reason } });
    };

    const recordSave = async (jobPayload, applyId = null) => {
      outcomeTracker.recorded = true;
      await sendMessageAsync({ action: 'SAVE_JOB', countScanned: true, applyId, job: jobPayload });
    };

    if (!details || !details.descEl) {
      // Do NOT permanently persist transient load failures — skip only for this run so future scans can retry
      unverifiedJksThisRun.add(jk);
      const reasons = [
        detailsDiag.paneReason ? `pane: ${detailsDiag.paneReason}` : '',
        detailsDiag.fallbackReason ? `fetch: ${detailsDiag.fallbackReason}` : ''
      ].filter(Boolean).join('; ');
      log(`⏭️ Skipped: Could not load/verify job description for "${cardTitleFallback || jk}"${reasons ? ` (${reasons})` : ''}. Will retry on a future scan.`, 'warning');
      await recordSkip('unrecognized');
      card.style.border = originalBorder;
      return 'skipped_unverified_desc';
    }

    await persistProcessedJk(jk);

    const viewPane = details.container;
    const descEl = details.descEl;
    const isFetchedDetails = details.source === 'fetch';
    const scope = viewPane || details.doc || document;

    const titleEl = scope.querySelector('h2[data-testid="simpler-jobTitle"], .jobsearch-JobInfoHeader-title, h1.jobTitle, h2.jobTitle, [data-testid="jobsearch-JobInfoHeader-title"]');
    const companyEl = scope.querySelector('div[data-testid="inlineHeader-companyName"], [data-company-name="true"], [data-testid="company-name"], .companyName');
    const locationEl = scope.querySelector('div[data-testid="inlineHeader-companyLocation"], [data-testid="text-location"], .companyLocation');
    const pickSalaryText = (...roots) => {
      const prioritySelectors = [
        '#salaryInfoAndJobType',
        'div[data-testid="job-salary-snippet"]',
        '.salary-snippet-container',
        '[data-testid*="salary" i]',
        'div[data-testid="attribute_snippet_testid"]'
      ];
      const noiseClosest = '[data-testid*="similar" i], [class*="SimilarJobs" i], [id*="similar" i], [data-testid*="related" i], [data-testid*="recommend" i], [class*="RelatedJobs" i], .tapItem';
      let fallbackCandidate = '';
      for (const root of roots) {
        if (!root || typeof root.querySelectorAll !== 'function') continue;
        for (const sel of prioritySelectors) {
          const nodes = Array.from(root.querySelectorAll(sel));
          for (const el of nodes) {
            if (root !== el && el.closest?.(noiseClosest)) continue;
            const txt = (el.textContent || '').trim();
            if (!txt) continue;
            if (parseMonthlySalary(txt)) return txt;
            if (!fallbackCandidate && /[₹]|\b(?:inr|rs\.?|l\.?p\.?a\.?|lakhs?|lacs?|salary|ctc|per\s+(?:month|year|annum|hour|day|week))\b/i.test(txt)) {
              fallbackCandidate = txt;
            }
          }
        }
      }
      return fallbackCandidate;
    };

    const jobTitle = (titleEl ? titleEl.textContent.trim().replace(/\s*-\s*job\s+post\s*$/i, '') : '') || cardTitleFallback || 'Unknown Role';
    const company = (companyEl ? companyEl.textContent.trim() : '') || getCardCompany(card) || 'Unknown Company';
    const location = (locationEl ? locationEl.textContent.trim() : '') || (card.querySelector('[data-testid="text-location"], div[data-testid="text-location"], .companyLocation')?.textContent.trim() || '') || 'Unknown Location';
    const salaryText = pickSalaryText(scope, card);

    // Read verified job details + full job description (excludes recommendation widgets/noise)
    const description = extractJobDescriptionText(viewPane, descEl);
    const jobUrl = hasRealJk(jk) ? `${window.location.origin}/viewjob?jk=${jk}` : window.location.href;

    log(`🔍 Inspecting: "${jobTitle}" at "${company}" (${location})${isFetchedDetails ? ' [via /viewjob]' : ''}`, 'info');

    // Inspect apply button early so company-site jobs with unlisted Indeed exp can still verify their external JD first
    const inspectApplyButtonFromDoc = (root) => {
      if (!root) return { type: 'unknown', element: null, url: '' };
      const resolveUrl = (raw) => {
        if (!raw) return '';
        try { return new URL(raw, window.location.origin).href; } catch (_) { return raw; }
      };
      const isExtRedirectHref = (raw) => {
        if (!raw) return false;
        return /(?:indeed\.com|indeed\.co\.[a-z]{2})\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|\?|$)/i.test(String(raw)) ||
               /^\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|\?|$)/i.test(String(raw));
      };
      if (root.querySelector('#indeedApplyButton, [data-testid="viewjob-indeed-apply"], [data-testid*="indeed-apply" i], [data-indeed-apply="true"], a[href*="smartapply.indeed.com"], a[href*="indeedapply"]')) {
        const el = root.querySelector('a[href*="smartapply.indeed.com"], a[href*="indeedapply"], #indeedApplyButton, [data-testid="viewjob-indeed-apply"]');
        return { type: 'indeed_apply', element: null, url: resolveUrl(el?.getAttribute?.('href')) || jobUrl };
      }
      const companyLink = root.querySelector('#applyButtonLinkContainer a[href], a[aria-label*="Apply on company site" i], a[aria-label*="Apply on employer site" i], [data-testid="apply-button"] a[href]');
      if (companyLink) {
        return { type: 'company_site', element: null, url: resolveUrl(companyLink.getAttribute('href')) };
      }
      const buttons = typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll('a, button')) : [];
      const companyBtn = buttons.find(b => {
        const txt = (b.textContent || '').trim();
        const aria = (b.getAttribute?.('aria-label') || '').trim();
        const rawHref = b.getAttribute?.('href') || b.closest?.('a')?.getAttribute?.('href') || '';
        const isNewTabExternal = /opens in (?:a )?new tab/i.test(aria) && !/smartapply|indeedapply/i.test(rawHref);
        return /apply on (?:company|employer) (?:site|website)|continue to application/i.test(`${txt} ${aria}`) ||
               isExtRedirectHref(rawHref) || isNewTabExternal;
      });
      if (companyBtn) {
        const rawHref = companyBtn.getAttribute?.('href') || companyBtn.closest?.('a')?.getAttribute?.('href') || companyBtn.querySelector?.('a')?.getAttribute?.('href') || '';
        return { type: 'company_site', element: null, url: resolveUrl(rawHref) };
      }
      if (buttons.some(b => {
        const rawHref = b.getAttribute?.('href') || b.closest?.('a')?.getAttribute?.('href') || '';
        const aria = (b.getAttribute?.('aria-label') || '').trim();
        if (isExtRedirectHref(rawHref) || (/opens in (?:a )?new tab/i.test(aria) && !/smartapply|indeedapply/i.test(rawHref))) return false;
        return /apply with indeed|easily apply|^apply now$/i.test((b.textContent || '').trim());
      })) {
        return { type: 'indeed_apply', element: null, url: jobUrl };
      }
      return { type: 'unknown', element: null, url: '' };
    };

    const applyInfo = isFetchedDetails ? inspectApplyButtonFromDoc(viewPane) : inspectApplyButton(viewPane);
    const shouldVerifyExternal = applyInfo.type === 'company_site' && !settings?.easyApplyOnly && settings?.verifyExternalJobs !== false;

    const filterResult = evaluateJobFilters({
      phase: 'indeed',
      title: jobTitle,
      company,
      location,
      salary: salaryText,
      description,
      deferUnlistedExpSkip: shouldVerifyExternal
    }, settings);

    if (!filterResult.passed) {
      log(`⏭️ Skipped: ${filterResult.message}`, 'info');
      await recordSkip(filterResult.reason);
      card.style.border = originalBorder;
      return filterResult.returnStatus;
    }

    const expInfo = filterResult.expInfo;
    const reqExp = expInfo?.minYears ?? null;

    if (isHalted) {
      card.style.border = originalBorder;
      return 'halted';
    }

    // 4. Criteria matches! Proceed based on apply type
    log(`🎯 Criteria matched on Indeed for "${jobTitle}"! Checking apply type...`, 'success');

    // Subcase A: "Apply with Indeed" -> AUTO-APPLY (or save if user specifically asked to review unlisted exp / fetched fallback)
    if (applyInfo.type === 'indeed_apply') {
      if (reqExp === null && settings?.unlistedExpAction === 'save') {
        log(`📋 Experience unlisted: Saving "${jobTitle}" for manual review as configured.`, 'info');
        await recordSave({ jk, title: jobTitle, company, location, salary: salaryText, url: jobUrl, reason: 'Unlisted Experience (Manual Review)' });
        card.style.border = originalBorder;
        return 'saved_unlisted_exp';
      }

      if (isFetchedDetails || !applyInfo.element) {
        log(`📋 Details pane was out of sync for "${jobTitle}"; saving for manual apply instead of clicking stale button.`, 'warning');
        await recordSave({ jk, title: jobTitle, company, location, salary: salaryText, url: jobUrl, reason: '⚠️ Pane Out of Sync (Manual Apply)' });
        card.style.border = originalBorder;
        return 'saved_pane_fallback';
      }

      log(`🚀 "Apply with Indeed" found! Triggering application for "${jobTitle}"...`, 'info');
      const prepRes = await sendMessageAsync({
        action: 'PREPARE_APPLICATION',
        job: { jk, title: jobTitle, company, location, salary: salaryText, url: jobUrl },
        applyHref: applyInfo.url || ''
      });
      triggerClick(applyInfo.element);

      let result = await executeIndeedApplication(profile, settings, {
        applyId: prepRes?.applyId || null,
        applyHref: applyInfo.url || ''
      });

      if (!result.success && prepRes?.applyId) {
        const finalStatus = await sendMessageAsync({ action: 'GET_APPLICATION_STATUS', applyId: prepRes.applyId }, 2000);
        if (finalStatus?.status === 'applied') {
          result = { success: true, alreadyRecorded: true };
        }
      }

      if (result.success) {
        outcomeTracker.recorded = true;
        if (!result.alreadyRecorded) {
          await sendMessageAsync({
            action: 'JOB_APPLIED',
            job: { jk, title: jobTitle, company, location, salary: salaryText, url: jobUrl, applyUrl: applyInfo.url || '' }
          });
        }
      } else if (result.reason === 'halted') {
        card.style.border = originalBorder;
        return 'halted';
      } else {
        const failDetail = result.reason === 'unresolved_fields' ? 'Unresolved Questions' :
                           result.reason === 'max_steps_exceeded' ? 'Multi-Step Limit' :
                           result.reason === 'tab_closed' ? 'Application Tab Closed' :
                           result.reason === 'auth_required' ? 'Sign-In Required' :
                           (result.reason || 'Manual Review');
        log(`⚠️ Could not auto-complete application for "${jobTitle}" (${failDetail}).`, 'warning');
        log(`📋 Auto-saving to "Saved Jobs" for manual completion so opportunity is not lost!`, 'info');
        await recordSave({
          jk,
          title: jobTitle,
          company,
          location,
          salary: salaryText,
          url: jobUrl,
          reason: `⚠️ Incomplete: ${failDetail}`
        }, prepRes?.applyId || null);
      }
      card.style.border = originalBorder;
      return result.success ? 'applied' : 'saved_incomplete';
    }

    // Subcase B: "Apply on Company Site" -> verify external website JD against ALL filters before saving!
    if (applyInfo.type === 'company_site') {
      if (settings?.easyApplyOnly) {
        log(`⏭️ Skipped: "${jobTitle}" requires application on external company site (Easy Apply Only mode active).`, 'info');
        await recordSkip('easy_apply');
        card.style.border = originalBorder;
        return 'skipped_external';
      }

      const parseHttpUrl = (u) => {
        const trimmed = String(u || '').trim();
        if (!trimmed) return null;
        try {
          const parsed = new URL(trimmed);
          return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? { trimmed, parsed } : null;
        } catch (_) {
          return null;
        }
      };
      const isIndeedApplyOrAuthUrl = (u) => {
        const parsedInfo = parseHttpUrl(u);
        if (!parsedInfo) return true;
        const host = parsedInfo.parsed.hostname.toLowerCase();
        const path = parsedInfo.parsed.pathname.toLowerCase();
        if (/(?:^|\.)(?:smartapply\.indeed\.com|indeedapply\.com|ia\.indeed\.com|secure\.indeed\.com)$/i.test(host)) return true;
        if (/(?:^|\.)(?:indeed\.com|indeed\.co\.[a-z]{2})$/i.test(host)) {
          return /^\/(?:beta\/indeedapply|post-apply|apply)(?:\/|$)/i.test(path);
        }
        return false;
      };
      const isRedirectOrApplyUrl = (u) => {
        const parsedInfo = parseHttpUrl(u);
        if (!parsedInfo) return true;
        if (isIndeedApplyOrAuthUrl(parsedInfo.trimmed)) return true;
        const host = parsedInfo.parsed.hostname.toLowerCase();
        const path = parsedInfo.parsed.pathname.toLowerCase();
        if (/(?:^|\.)(?:indeed\.com|indeed\.co\.[a-z]{2})$/i.test(host)) {
          return /^\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|$)/i.test(path);
        }
        return false;
      };
      const pickSafeExternalUrl = (...candidates) => {
        for (const cand of candidates) {
          const parsedInfo = parseHttpUrl(cand);
          if (parsedInfo && !isRedirectOrApplyUrl(parsedInfo.trimmed)) return parsedInfo.trimmed;
        }
        return jobUrl;
      };

      if (settings?.verifyExternalJobs === false) {
        const unverifiedHref = (parseHttpUrl(applyInfo.url) && !isIndeedApplyOrAuthUrl(applyInfo.url))
          ? String(applyInfo.url).trim()
          : jobUrl;
        log(`📋 Criteria matched! Saving company site job (external JD verification disabled): "${jobTitle}" at "${company}".`, 'info');
        await recordSave({
          jk,
          title: jobTitle,
          company,
          location,
          salary: salaryText,
          url: unverifiedHref,
          indeedUrl: jobUrl,
          externalVerified: false,
          reason: 'Criteria Matched (Company Site)'
        });
        card.style.border = originalBorder;
        return 'saved_company_site';
      }

      log(`🌐 Opening external site to verify JD for "${jobTitle}" at "${company}"...`, 'info');
      const extRes = await verifyExternalJobFlow(
        { jk, title: jobTitle, company, location, salary: salaryText, url: jobUrl },
        applyInfo
      );

      if (isHalted || extRes?.status === 'cancelled') {
        card.style.border = originalBorder;
        return 'halted';
      }

      if (extRes?.status === 'verified' && extRes.externalJob) {
        // Re-read live settings and running state in case user stopped or edited rules while external site was loading
        let activeSettings = settings;
        try {
          const refreshed = await chrome.storage.local.get(['autoApplySession']);
          if (refreshed?.autoApplySession && !refreshed.autoApplySession.isRunning) {
            isHalted = true;
            card.style.border = originalBorder;
            return 'halted';
          }
          if (refreshed?.autoApplySession?.settings) {
            activeSettings = Object.assign({}, settings, refreshed.autoApplySession.settings);
          }
        } catch (_) {}

        const ext = extRes.externalJob;
        const extEval = evaluateJobFilters({
          phase: 'external',
          title: jobTitle,
          externalTitle: ext.title || '',
          company,
          externalCompany: ext.company || '',
          location,
          externalLocation: ext.location || '',
          salary: salaryText,
          externalSalary: ext.salary || '',
          description,
          externalDescription: ext.description || ''
        }, activeSettings);

        if (!extEval.passed) {
          log(`⏭️ Skipped after external check: ${extEval.message}`, 'info');
          await recordSkip(extEval.reason);
          card.style.border = originalBorder;
          return extEval.returnStatus;
        }

        const saveUrl = pickSafeExternalUrl(extRes.finalUrl, ext.finalUrl, applyInfo.url);
        const saveCompany = (company && company !== 'Unknown Company' && !/^confidential$/i.test(company)) ? company : (ext.company || company);
        const saveLocation = (location && location !== 'Unknown Location') ? location : (ext.location || location);
        const saveSalary = parseMonthlySalary(ext.salary) ? ext.salary : (salaryText || ext.salary);
        const isUnlistedManualSave = extEval.expInfo?.minYears === null && activeSettings?.unlistedExpAction === 'save';
        const saveReason = isUnlistedManualSave ? '✅ Verified - Unlisted Exp (Company Site)' : '✅ Verified (Company Site)';

        log(`✅ External JD verified for "${jobTitle}" at "${saveCompany}" — matches all filters! Saving for manual apply.`, 'success');
        await recordSave({
          jk,
          title: jobTitle,
          company: saveCompany,
          location: saveLocation,
          salary: saveSalary,
          url: saveUrl,
          indeedUrl: jobUrl,
          externalVerified: true,
          reason: saveReason
        });
        card.style.border = originalBorder;
        return 'saved_company_site';
      }

      if (extRes?.status === 'expired') {
        log(`⏭️ Skipped: External job "${jobTitle}" appears expired/closed (${extRes.detail || 'closed'}).`, 'info');
        await recordSkip('external_unverified');
        card.style.border = originalBorder;
        return 'skipped_external_expired';
      }

      let activeSettingsFail = settings;
      try {
        const refreshed = await chrome.storage.local.get(['autoApplySession']);
        if (refreshed?.autoApplySession && !refreshed.autoApplySession.isRunning) {
          isHalted = true;
          card.style.border = originalBorder;
          return 'halted';
        }
        if (refreshed?.autoApplySession?.settings) {
          activeSettingsFail = Object.assign({}, settings, refreshed.autoApplySession.settings);
        }
      } catch (_) {}

      const reasonLabelMap = {
        captcha: 'CAPTCHA / Blocked',
        login_wall: 'Login Required',
        not_a_job_page: 'Generic Careers Page',
        redirected_to_indeed_apply: 'Redirected to Indeed Apply',
        redirect_stuck: 'Redirect Stuck',
        non_html_page: 'Non-HTML / Restricted Page',
        no_tab_opened: 'Link Did Not Open',
        no_external_url: 'No External URL',
        tab_closed: 'Tab Closed Early',
        tab_create_failed: 'Tab Open Failed',
        timeout: 'Load Timeout'
      };
      const shortLabel = reasonLabelMap[extRes?.reason] || extRes?.detail || 'Unreadable Page';

      if (activeSettingsFail?.unverifiedExternalAction === 'save' && !(reqExp === null && activeSettingsFail?.unlistedExpAction === 'skip')) {
        const safeUnverifiedUrl = pickSafeExternalUrl(extRes?.finalUrl, applyInfo.url);
        log(`⚠️ Could not verify external JD for "${jobTitle}" (${shortLabel}). Saving for manual review as configured.`, 'warning');
        await recordSave({
          jk,
          title: jobTitle,
          company,
          location,
          salary: salaryText,
          url: safeUnverifiedUrl,
          indeedUrl: jobUrl,
          externalVerified: false,
          reason: `⚠️ Unverified External: ${shortLabel}`
        });
        card.style.border = originalBorder;
        return 'saved_company_site_unverified';
      }

      if (reqExp === null && activeSettingsFail?.unlistedExpAction === 'skip' && activeSettingsFail?.unverifiedExternalAction === 'save') {
        log(`⏭️ Skipped: Could not verify external JD for "${jobTitle}" (${shortLabel}) and experience is unlisted (Policy: Skip).`, 'warning');
      } else {
        log(`⏭️ Skipped: Could not verify external JD for "${jobTitle}" (${shortLabel}). Not saving.`, 'warning');
      }
      await recordSkip('external_unverified');
      card.style.border = originalBorder;
      return 'skipped_external_unverified';
    }

    // Subcase C: Unrecognized / expired apply button -> SKIP (do not keep saving unknown jobs)
    log(`⏭️ Skipped: Unrecognized or inactive apply button for "${jobTitle}".`, 'info');
    await recordSkip('unrecognized');
    card.style.border = originalBorder;
    return 'skipped_unrecognized';
  }

  async function navigateToNextPage() {
    log('Searching for Next Page of job results...', 'info');
    const nextBtn = document.querySelector(
      'a[data-testid="pagination-page-next"], button[data-testid="pagination-page-next"], [data-testid="pagination-page-next"], nav[role="navigation"] a[aria-label*="Next" i], nav[role="navigation"] button[aria-label*="Next" i], a[aria-label="Next Page"], button[aria-label="Next Page"], a[aria-label="Next"], button[aria-label="Next"], a.pn[aria-label*="Next" i]'
    );

    if (nextBtn) {
      if (nextBtn.disabled || nextBtn.getAttribute('aria-disabled') === 'true' || nextBtn.classList.contains('disabled')) {
        log('Reached the last page of job results.', 'info');
        return false;
      }

      log('Navigating to next page of results...', 'info');
      if (nextBtn.tagName === 'A' && nextBtn.href && !nextBtn.href.startsWith('javascript:')) {
        window.location.href = nextBtn.href;
      } else {
        triggerClick(nextBtn);
      }
      await sleep(4000);
      return true;
    }
    return false;
  }

  async function runCrawlLoop() {
    if (isRunning || isStartingCrawl) return;
    isStartingCrawl = true;

    // Guard: Verify this tab is the single designated session tab (fail closed on timeout/error)
    let auth = { isAllowed: false, reason: 'auth_check_pending' };
    try {
      auth = await new Promise(resolve => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) { settled = true; resolve({ isAllowed: false, reason: 'auth_timeout' }); }
        }, 5000);
        chrome.runtime.sendMessage({ action: 'CHECK_CRAWLER_TAB' }, resp => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            console.warn('[Auto-Applier] CHECK_CRAWLER_TAB error:', chrome.runtime.lastError.message);
            resolve({ isAllowed: false, reason: 'auth_error' });
          } else {
            resolve(resp || { isAllowed: false, reason: 'auth_empty' });
          }
        });
      });
    } catch (_) {
      auth = { isAllowed: false, reason: 'auth_error' };
    } finally {
      isStartingCrawl = false;
    }

    if (!auth || !auth.isAllowed) {
      if (auth?.reason === 'application_page' || auth?.reason === 'session_not_running' || auth?.reason === 'external_check_tab') return;
      console.log(`[Indeed Auto-Applier] Tab #${auth?.tabId} is waiting (session designated tab is #${auth?.sessionTabId}). Retrying in 3s...`);
      setTimeout(() => {
        if (!isRunning && !isStartingCrawl) runCrawlLoop();
      }, 3000);
      return;
    }

    const myRunId = ++activeRunId;
    isRunning = true;
    isHalted = false;

    log('Starting Auto-Applier crawler loop...', 'info');
    unverifiedJksThisRun.clear();
    await loadProcessedJks();

    try {
      const data = await chrome.storage.local.get(['userProfile', 'autoApplySession']);
      let profile = data.userProfile || {};
      let session = data.autoApplySession || {};
      let settings = session.settings || profile.autoApplierSettings || {};
      let maxJobs = settings.maxJobsPerSession || 25;
      const targetQuery = session.targetQuery || settings.targetJobQuery || 'Job Search';
      let maxScanCeiling = settings.maxScannedJobs || Math.max(500, maxJobs * 10);

      log(`Starting Auto-Applier crawler loop for "${targetQuery}" (Target: ${maxJobs} jobs)...`, 'info');
      let emptyPageRetries = 0;

      while (!isHalted && myRunId === activeRunId) {
        const currentData = await chrome.storage.local.get(['autoApplySession', 'userProfile']);
        if (currentData.autoApplySession && !currentData.autoApplySession.isRunning) {
          isHalted = true;
          break;
        }
        session = currentData.autoApplySession || session;
        profile = currentData.userProfile || profile;
        settings = session.settings || profile.autoApplierSettings || settings;
        maxJobs = settings.maxJobsPerSession || 25;
        maxScanCeiling = settings.maxScannedJobs || Math.max(500, maxJobs * 10);
        const currentStats = session.stats || { scanned: 0, applied: 0, saved: 0, skipped: 0 };
        const totalProcessed = (currentStats.applied || 0) + (currentStats.saved || 0);

        // 1. Overall session goal reached
        if (totalProcessed >= maxJobs) {
          log(`🎯 Session goal reached (${totalProcessed}/${maxJobs} jobs processed).`, 'success');
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: currentStats });
          updateFloatingPill(`🎉 Completed ${totalProcessed} jobs (${currentStats.applied || 0} applied, ${currentStats.saved || 0} saved)!`, true);
          break;
        }

        // 2. Overall scan ceiling reached
        if (currentStats.scanned >= maxScanCeiling) {
          log(`🏁 Scan limit reached (${currentStats.scanned} scanned, ${totalProcessed} processed).`, 'warning');
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: currentStats });
          updateFloatingPill(`🏁 Finished: ${totalProcessed} jobs (${currentStats.applied || 0} applied, ${currentStats.saved || 0} saved)!`, true);
          break;
        }

        const rawCards = Array.from(document.querySelectorAll(
          'div.job_seen_beacon, div.cardOutline, div[data-testid="slider_item"], td.resultContent, li:has([data-jk]), div[data-jk]'
        )).filter(c => c.offsetWidth > 0 && c.offsetHeight > 0);

        // Deduplicate cards by job key so nested elements do not cause redundant processing
        const seenJksThisLoop = new Set();
        const cards = [];
        for (const c of rawCards) {
          const jk = c.getAttribute('data-jk') || c.querySelector('[data-jk]')?.getAttribute('data-jk') ||
                     c.querySelector('a[id^="job_"]')?.id?.replace('job_', '') ||
                     c.querySelector('a[data-jk]')?.getAttribute('data-jk') || null;
          if (jk) {
            if (!seenJksThisLoop.has(jk)) {
              seenJksThisLoop.add(jk);
              cards.push(c);
            }
          } else {
            cards.push(c);
          }
        }

        if (cards.length === 0) {
          const bodyLower = (document.body?.innerText || document.body?.textContent || '').toLowerCase();
          const isExplicitNoResults = bodyLower.includes('did not match any jobs') ||
                                      bodyLower.includes('no jobs found') ||
                                      bodyLower.includes('we couldn\'t find any jobs');
          emptyPageRetries++;
          if (isExplicitNoResults || emptyPageRetries >= 6) {
            log(isExplicitNoResults ? 'No matching job results found on page. Finishing session.' : 'No job cards loaded after multiple retries. Finishing session.', 'warning');
            const finalData = await chrome.storage.local.get(['autoApplySession']);
            const finalStats = finalData.autoApplySession?.stats || currentStats;
            const finalProcessed = (finalStats.applied || 0) + (finalStats.saved || 0);
            updateFloatingPill(`🏁 Finished: ${finalProcessed} jobs (${finalStats.applied || 0} applied, ${finalStats.saved || 0} saved)!`, true);
            await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: finalStats });
            break;
          }
          log(`No job cards found on page (retry ${emptyPageRetries}/6). Waiting for page load...`, 'warning');
          await sleep(3000);
          continue;
        }
        emptyPageRetries = 0;

        let processedAnyOnPage = false;

        for (const card of cards) {
          if (isHalted || myRunId !== activeRunId) break;

          const freshData = await chrome.storage.local.get(['autoApplySession', 'userProfile']);
          if (!freshData.autoApplySession?.isRunning) {
            isHalted = true;
            break;
          }

          // Refresh live rules & profile before every card so mid-session edits apply immediately
          session = freshData.autoApplySession;
          if (freshData.userProfile) profile = freshData.userProfile;
          settings = session.settings || profile.autoApplierSettings || settings;
          maxJobs = settings.maxJobsPerSession || 25;
          maxScanCeiling = settings.maxScannedJobs || Math.max(500, maxJobs * 10);

          const freshStats = session.stats || {};
          const freshTotal = (freshStats.applied || 0) + (freshStats.saved || 0);
          if (freshTotal >= maxJobs || (freshStats.scanned || 0) >= maxScanCeiling) {
            break;
          }

          const outcomeTracker = { recorded: false };
          try {
            const status = await processJobCard(card, profile, settings, outcomeTracker);
            if (status === 'halted' || isHalted) break;
            if (status !== 'already_processed') {
              processedAnyOnPage = true;
              await humanDelay(settings.stepDelayMs || 1500);
            }
          } catch (cardErr) {
            log(`⚠️ Error evaluating card: ${cardErr.message}. Skipping to next job...`, 'warning');
            if (!outcomeTracker.recorded && !isHalted) {
              await sendMessageAsync({ action: 'UPDATE_STATS', delta: { scanned: 1, skipped: 1, reason: 'unrecognized' } });
            }
            try { card.style.border = ''; } catch (_) {}
          }
        }

        if (isHalted || myRunId !== activeRunId) break;

        const postCardData = await chrome.storage.local.get(['autoApplySession']);
        if (postCardData.autoApplySession && !postCardData.autoApplySession.isRunning) {
          isHalted = true;
          break;
        }
        const postSettings = postCardData.autoApplySession?.settings || settings;
        maxJobs = postSettings.maxJobsPerSession || maxJobs;
        maxScanCeiling = postSettings.maxScannedJobs || Math.max(500, maxJobs * 10);
        const postStats = postCardData.autoApplySession?.stats || currentStats;
        const postTotal = (postStats.applied || 0) + (postStats.saved || 0);

        if (postTotal >= maxJobs) {
          log(`🎯 Session goal reached (${postTotal}/${maxJobs} jobs processed).`, 'success');
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: postStats });
          updateFloatingPill(`🎉 Completed ${postTotal} jobs (${postStats.applied || 0} applied, ${postStats.saved || 0} saved)!`, true);
          break;
        }
        if (postStats.scanned >= maxScanCeiling) {
          log(`🏁 Scan limit reached (${postStats.scanned} scanned, ${postTotal} processed).`, 'warning');
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: postStats });
          updateFloatingPill(`🏁 Finished: ${postTotal} jobs (${postStats.applied || 0} applied, ${postStats.saved || 0} saved)!`, true);
          break;
        }

        const hasNext = await navigateToNextPage();
        if (!hasNext) {
          log('No further pages found for current search.', 'info');
          const finalData = await chrome.storage.local.get(['autoApplySession']);
          const finalStats = finalData.autoApplySession?.stats || postStats;
          const finalProcessed = (finalStats.applied || 0) + (finalStats.saved || 0);
          updateFloatingPill(`🏁 Finished: ${finalProcessed} jobs (${finalStats.applied || 0} applied, ${finalStats.saved || 0} saved)!`, true);
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: finalStats });
          break;
        }
      }
    } catch (err) {
      log(`Error in crawl loop: ${err.message}`, 'error');
    } finally {
      if (myRunId === activeRunId) isRunning = false;
      log('Auto-Applier crawler stopped.', 'info');
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'HALT_SESSION') {
      activeRunId++;
      isHalted = true;
      isRunning = false;
      removeFloatingPill();
      log('Session halted by user request.', 'warning');
      sendResponse({ status: 'halted' });
      return true;
    }
    if (request.action === 'PLAY_ALERT_CHIME') {
      playAudioChime();
      sendResponse({ status: 'played' });
      return true;
    }
  });

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes.autoApplySession) {
      const newSession = changes.autoApplySession.newValue;
      if (newSession && newSession.isRunning && !isRunning) {
        runCrawlLoop();
      } else if (newSession && !newSession.isRunning && isRunning) {
        isHalted = true;
      }
    }
  });

  chrome.storage.local.get(['autoApplySession'], (res) => {
    if (res?.autoApplySession?.isRunning) {
      log('Resuming active auto-apply session on page load...', 'info');
      setTimeout(runCrawlLoop, 2000);
    }
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      normalizeJobText,
      parseMonthlySalary,
      buildBlacklistRegex,
      isSuppressedBlacklistOccurrence,
      findBlacklistMatch,
      hasNonNegatedRemoteMention,
      matchesTargetLocation,
      evaluateJobFilters,
      extractExperienceInfo,
      parseExperienceRequirement,
      exceedsExperienceLimit,
      isSeniorRoleTitle,
      titlesMatch,
      companiesMatch,
      getPaneJobKey,
      extractStructuredText,
      extractJobDescriptionText,
      waitForJobDetails,
      inspectApplyButton,
      verifyExternalJobFlow,
      processJobCard,
      runCrawlLoop
    };
  }

  console.log('[Indeed Auto-Applier] Core applier engine loaded.');
})();
