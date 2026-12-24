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
  let processedJks = new Set();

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
          <span id="pill-text">${text}</span>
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

  // Parse salary string to { minMonthly, maxMonthly } INR
  function parseMonthlySalary(salaryStr) {
    if (!salaryStr) return null;
    const lower = salaryStr.toLowerCase().replace(/,/g, '');

    if (lower.includes('₹') || lower.includes('inr') || lower.includes('rs')) {
      const nums = lower.match(/\d+/g);
      if (!nums || nums.length === 0) return null;

      const parsedVals = nums.map(n => parseInt(n, 10)).filter(n => !isNaN(n) && n > 100);
      if (parsedVals.length === 0) return null;

      const toMonthly = (val) => {
        if (lower.includes('year') || lower.includes('lpa') || lower.includes('annum') || val > 80000) {
          return Math.round(val / 12);
        }
        if (lower.includes('month') || lower.includes('pm') || lower.includes('per month')) {
          return val;
        }
        if (lower.includes('day')) {
          return val * 22;
        }
        if (lower.includes('hour')) {
          return val * 176;
        }
        if (val >= 10000 && val <= 80000) {
          return val;
        }
        if (val > 80000) {
          return Math.round(val / 12);
        }
        return val;
      };

      const monthlyVals = parsedVals.map(toMonthly);
      const minMonthly = Math.min(...monthlyVals);
      const maxMonthly = Math.max(...monthlyVals);

      return { minMonthly, maxMonthly };
    }

    return null;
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
      if (ch === ';' || ch === '|' || ch === '•' || ch === '·' || ch === ',') {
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
      if (ch === ';' || ch === '|' || ch === '•' || ch === '·' || ch === ',') {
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
      if (!hasCandidateReqWord && /\b(?:has[ \t]+been[ \t]+(?:a[ \t]+leading|serving|delivering|providing|operating)|is[ \t]+a[ \t]+leading|serving[ \t]+(?:clients|customers|businesses|patients|students|fortune)|years[ \t]+ago|founded|established|celebrating|backed[ \t]+by|trusted[ \t]+for|in[ \t]+business[ \t]+since)\b/i.test(line)) {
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
    for (const sel of candidates) {
      const el = doc.querySelector(sel);
      if (el && (doc !== document || el.offsetWidth > 0 || el.offsetHeight > 0)) {
        return { container: el, doc, iframe: null };
      }
    }
    const iframe = doc.querySelector('iframe#vjs-container-iframe, iframe[name="vjs-container-iframe"], iframe[src*="viewjob"]');
    if (iframe) {
      try {
        const idoc = iframe.contentDocument || iframe.contentWindow?.document;
        if (idoc && idoc.body) {
          const inner = idoc.querySelector('#viewJobSSRRoot, .jobsearch-JobComponent, #jobsearch-ViewjobPaneWrapper') || idoc.body;
          return { container: inner, doc: idoc, iframe };
        }
      } catch (_) {}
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
        if (el.closest?.('[data-testid*="similar" i], [class*="SimilarJobs" i], [id*="similar" i]')) continue;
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

    const allClickables = Array.from(scope.querySelectorAll('button, a, div[role="button"], input[type="button"], input[type="submit"]'))
      .filter(isVisible);

    // 1. Check for "Apply with Indeed" / "Easily apply" / "Apply now" FIRST
    const indeedSelector = Array.from(scope.querySelectorAll(
      '#indeedApplyButton, button[id="indeedApplyButton"], [data-testid="viewjob-indeed-apply"], [data-testid*="indeed-apply" i], [data-testid*="indeedApply" i], [data-indeed-apply="true"], a[href*="smartapply.indeed.com"], a[href*="indeedapply"], button[aria-label*="Apply with Indeed" i], button[aria-label*="Easily apply" i], button[aria-label*="Apply now" i], a[aria-label*="Apply with Indeed" i]'
    )).find(isVisible);

    if (indeedSelector) {
      const url = indeedSelector.href || indeedSelector.closest('a')?.href || indeedSelector.querySelector('a')?.href || '';
      return { type: 'indeed_apply', element: indeedSelector, url };
    }

    const indeedByText = allClickables.find(el => {
      const txt = (el.textContent || el.value || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase().replace(/\s+/g, ' ').trim();
      return txt.includes('apply with indeed') || aria.includes('apply with indeed') ||
             txt === 'easily apply' || aria.includes('easily apply') ||
             txt === 'apply now' || aria.includes('apply now');
    });

    if (indeedByText) {
      const url = indeedByText.href || indeedByText.closest('a')?.href || indeedByText.querySelector('a')?.href || '';
      return { type: 'indeed_apply', element: indeedByText, url };
    }

    // 2. Check for "Apply on company site"
    const companySiteSelector = Array.from(scope.querySelectorAll(
      'a[aria-label*="Apply on company site" i], a[aria-label*="Apply on employer site" i], #applyButtonLinkContainer a, a[id="applyButtonLinkContainer"], [data-testid="apply-button"] a'
    )).find(isVisible);

    if (companySiteSelector) {
      const url = companySiteSelector.href || window.location.href;
      return { type: 'company_site', element: companySiteSelector, url };
    }

    const companyByText = allClickables.find(el => {
      const txt = (el.textContent || el.value || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') || '').toLowerCase().replace(/\s+/g, ' ').trim();
      return txt.includes('apply on company site') || aria.includes('apply on company site') ||
             txt.includes('apply on employer site') || aria.includes('apply on employer site') ||
             txt.includes('apply on company website') ||
             txt.includes('continue to application') || aria.includes('continue to application');
    });

    if (companyByText) {
      const url = companyByText.closest('a')?.href || companyByText.querySelector('a')?.href || companyByText.href || companyByText.getAttribute('href') || window.location.href;
      return { type: 'company_site', element: companyByText, url };
    }

    return { type: 'unknown', element: null };
  }

  // Fetch full job description from same-origin /viewjob?jk=... when right-side pane fails to sync
  async function fetchJobDetailsFallback(jk) {
    if (!hasRealJk(jk) || typeof fetch !== 'function' || typeof DOMParser !== 'function') return null;
    const url = `${window.location.origin}/viewjob?jk=${encodeURIComponent(jk)}`;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
    try {
      const resp = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Accept': 'text/html' },
        signal: controller ? controller.signal : undefined
      });
      if (!resp || !resp.ok) return null;
      const html = await resp.text();
      if (!html) return null;
      const lowerHtml = html.toLowerCase();
      // Do not treat verification/captcha/auth walls as valid job descriptions
      if (
        (lowerHtml.includes('cf-chl-') || lowerHtml.includes('just a moment...') || lowerHtml.includes('captcha')) &&
        !lowerHtml.includes('jobdescriptiontext')
      ) {
        return null;
      }
      const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
      const root = parsedDoc.querySelector('#viewJobSSRRoot, .jobsearch-JobComponent, #jobsearch-ViewjobPaneWrapper') || parsedDoc.body;
      const descEl = findDescriptionElement(root, parsedDoc);
      if (!descEl) return null;
      const descText = extractStructuredText(descEl);
      if (descText.length < 30) return null;
      return { source: 'fetch', container: root, doc: parsedDoc, descEl };
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Wait for right-side job description to actually switch to and match the clicked card
  async function waitForJobDetails(card, maxWaitMs = 6000) {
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
      if (!pane?.container || !descEl) return false;
      if (isPaneLoading(pane.container, descEl)) return false;
      const descClean = normalizeJobText(descEl.textContent || '').trim();
      if (descClean.length < 30) return false;

      const paneJk = getPaneJobKey(pane.container, pane.doc);
      const urlVjk = getUrlParam('vjk');
      const paneTitle = getPaneTitle(pane.container);
      const paneCompany = getPaneCompany(pane.container);
      const descSig = getTextSignature(descClean);
      const descUpdated = !prevDescSig || descEl !== prevDescEl || descSig !== prevDescSig;

      // Reject immediately if the pane explicitly advertises a DIFFERENT job key
      if (realCardJk && paneJk && paneJk !== realCardJk) {
        return false;
      }

      // Rule 1: Pane itself carries the exact matching jk
      if (realCardJk && paneJk && paneJk === realCardJk) {
        if (prevPaneJk === realCardJk || descUpdated || elapsedMs >= 1500) {
          return true;
        }
        return false;
      }

      // Rule 2: URL ?vjk= matches cardJk AND pane content switched / matches title
      if (realCardJk && urlVjk && urlVjk === realCardJk) {
        const titleOk = !cardTitle || !paneTitle || titlesMatch(cardTitle, paneTitle);
        if (prevVjk === realCardJk && titleOk) return true;
        if (descUpdated && titleOk) return true;
        return false;
      }

      // Rule 3: No jk present on pane or URL -> require strict title (+ company) match & content update
      if (cardTitle && paneTitle && titlesMatch(cardTitle, paneTitle) && companiesMatch(cardCompany, paneCompany)) {
        const titleChanged = prevTitleNorm && normalizeTitleForMatch(cardTitle) !== prevTitleNorm;
        if (!titleChanged || descUpdated || normalizeTitleForMatch(paneTitle) !== prevTitleNorm) {
          return true;
        }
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
      log(`ℹ️ Details pane did not sync in time for "${cardTitle || realCardJk}". Fetching full job description...`, 'info');
      return await fetchJobDetailsFallback(realCardJk);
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
          const response = await sendMessageAsync({
            action: 'FORWARD_TO_ACTIVE_TAB',
            message: { action: 'IA_FILL_AND_ADVANCE', profile, settings }
          }, 3000);

          if (response && response.handled) {
            if (response.action === 'submitted') {
              log('🎉 Application submitted in application frame!', 'success');
              return { success: true };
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

    if (processedJks.has(jk)) {
      card.style.border = originalBorder;
      return 'already_processed';
    }

    // Click card and wait for VERIFIED right-side details (or same-origin /viewjob fallback)
    const cardTitleFallback = getCardTitle(card);
    const details = await waitForJobDetails(card, 6000);
    if (isHalted) {
      card.style.border = originalBorder;
      return 'halted';
    }

    await persistProcessedJk(jk);

    const recordSkip = async (reason) => {
      outcomeTracker.recorded = true;
      await sendMessageAsync({ action: 'UPDATE_STATS', delta: { scanned: 1, skipped: 1, reason } });
    };

    const recordSave = async (jobPayload, applyId = null) => {
      outcomeTracker.recorded = true;
      await sendMessageAsync({ action: 'SAVE_JOB', countScanned: true, applyId, job: jobPayload });
    };

    if (!details || !details.descEl) {
      log(`⏭️ Skipped: Could not load/verify job description for "${cardTitleFallback || jk}".`, 'warning');
      await recordSkip('unrecognized');
      card.style.border = originalBorder;
      return 'skipped_unverified_desc';
    }

    const viewPane = details.container;
    const descEl = details.descEl;
    const isFetchedDetails = details.source === 'fetch';
    const scope = viewPane || details.doc || document;

    const titleEl = scope.querySelector('h2[data-testid="simpler-jobTitle"], .jobsearch-JobInfoHeader-title, h1.jobTitle, h2.jobTitle, [data-testid="jobsearch-JobInfoHeader-title"]');
    const companyEl = scope.querySelector('div[data-testid="inlineHeader-companyName"], [data-company-name="true"], [data-testid="company-name"], .companyName');
    const locationEl = scope.querySelector('div[data-testid="inlineHeader-companyLocation"], [data-testid="text-location"], .companyLocation');
    const salaryEl = scope.querySelector('div[data-testid="attribute_snippet_testid"], div[data-testid="job-salary-snippet"], #salaryInfoAndJobType, .salary-snippet-container, [data-testid*="salary" i]') || card.querySelector('.salary-snippet-container, [data-testid="attribute_snippet_testid"], [data-testid="job-salary-snippet"], [data-testid*="salary" i]');

    const jobTitle = (titleEl ? titleEl.textContent.trim().replace(/\s*-\s*job\s+post\s*$/i, '') : '') || cardTitleFallback || 'Unknown Role';
    const company = (companyEl ? companyEl.textContent.trim() : '') || getCardCompany(card) || 'Unknown Company';
    const location = (locationEl ? locationEl.textContent.trim() : '') || (card.querySelector('[data-testid="text-location"], div[data-testid="text-location"], .companyLocation')?.textContent.trim() || '') || 'Unknown Location';
    const salaryText = salaryEl ? salaryEl.textContent.trim() : '';

    // Read verified job details + full job description (excludes recommendation widgets/noise)
    const description = extractJobDescriptionText(viewPane, descEl);
    const jobUrl = hasRealJk(jk) ? `${window.location.origin}/viewjob?jk=${jk}` : window.location.href;

    log(`🔍 Inspecting: "${jobTitle}" at "${company}" (${location})${isFetchedDetails ? ' [via /viewjob]' : ''}`, 'info');

    // 0. Blocked Companies / Agency Check
    const blockedCompaniesStr = settings?.blockedCompanies || '';
    if (blockedCompaniesStr) {
      const blockedTokens = blockedCompaniesStr.toLowerCase().split(/[,|]/).map(t => t.trim()).filter(t => t.length > 1);
      const compLower = company.toLowerCase();
      const matchedBlocked = blockedTokens.find(token => compLower.includes(token));
      if (matchedBlocked) {
        log(`⏭️ Skipped: "${jobTitle}" at "${company}" matches blocked company filter ("${matchedBlocked}").`, 'info');
        await recordSkip('company');
        card.style.border = originalBorder;
        return 'skipped_company';
      }
    }

    // 0.1 Blacklist / Negative Keywords Check (Word-boundary matching prevents false positives like "internet" or "internal")
    const blacklistStr = settings?.blacklistKeywords || 'intern, unpaid, bpo, telecaller, faculty, teaching, night shift';
    const blacklistTokens = blacklistStr.toLowerCase().split(/[,|]/).map(t => t.trim()).filter(t => t.length > 1);
    const fullTextLower = `${jobTitle} \n ${description}`.toLowerCase();

    function escapeRegex(str) {
      return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    const matchedBlacklist = blacklistTokens.find(token => {
      if (!token) return false;
      let regex;
      if (token === 'intern') {
        regex = /\b(?:intern|interns|internship|internships)\b/i;
      } else {
        regex = new RegExp(`\\b${escapeRegex(token)}\\b`, 'i');
      }
      return regex.test(fullTextLower);
    });

    if (matchedBlacklist) {
      log(`⏭️ Skipped: "${jobTitle}" matches blacklist keyword "${matchedBlacklist}".`, 'info');
      await recordSkip('blacklist');
      card.style.border = originalBorder;
      return 'skipped_blacklist';
    }

    // 0.2 Strict Location Filter (Target City + Remote Only)
    if (settings?.strictLocation !== false) {
      const locLower = location.toLowerCase();
      const rawTarget = (settings?.targetLocation || '').toLowerCase().trim();
      const targetTokens = rawTarget.split(/[,|]/).map(t => t.trim()).filter(t => t.length > 2);
      const isRemote = locLower.includes('remote') || fullTextLower.includes('remote') || fullTextLower.includes('work from home');
      
      let isCityMatch = targetTokens.length === 0;
      if (!isCityMatch) {
        // If target location is India / countrywide, all jobs on in.indeed.com are within target location!
        if (targetTokens.includes('india') || rawTarget === 'india' || rawTarget === 'all india') {
          isCityMatch = true;
        } else {
          isCityMatch = targetTokens.some(t => {
            if (t === 'bangalore' || t === 'bengaluru') {
              return locLower.includes('bangalore') || locLower.includes('bengaluru');
            }
            if (t === 'delhi' || t === 'ncr' || t === 'gurgaon' || t === 'gurugram' || t === 'noida') {
              return locLower.includes('delhi') || locLower.includes('ncr') || locLower.includes('gurgaon') || locLower.includes('gurugram') || locLower.includes('noida');
            }
            return locLower.includes(t);
          });
        }
      }

      if (!isRemote && !isCityMatch) {
        log(`⏭️ Skipped: "${jobTitle}" at "${location}" is outside target location and not Remote.`, 'info');
        await recordSkip('location');
        card.style.border = originalBorder;
        return 'skipped_location';
      }
    }


    // 1. Salary Check: if job provides salary, only skip if even its UPPER limit is below our floor
    const minSalaryFloor = settings?.minMonthlySalary !== undefined ? settings.minMonthlySalary : 25000;
    const sal = parseMonthlySalary(salaryText);
    if (sal) {
      if (sal.maxMonthly < minSalaryFloor) {
        log(`⏭️ Skipped: "${jobTitle}" salary range (₹${sal.minMonthly.toLocaleString()} - ₹${sal.maxMonthly.toLocaleString()}/mo) below ₹${minSalaryFloor.toLocaleString()} floor.`, 'info');
        await recordSkip('salary');
        card.style.border = originalBorder;
        return 'skipped_salary';
      }
    }

    // 2. Experience Check
    const rawUserExp = Number(settings?.userYearsExp);
    const userExp = (settings?.userYearsExp !== undefined && settings?.userYearsExp !== null && settings?.userYearsExp !== '' && Number.isFinite(rawUserExp)) ? rawUserExp : 1;
    const expInfo = extractExperienceInfo(jobTitle, description);
    const reqExp = expInfo.minYears;

    // If experience is explicitly required and exceeds user experience -> SKIP!
    if (exceedsExperienceLimit(expInfo, userExp)) {
      const qualifier = expInfo.preferredOnly ? ' (preferred)' : '';
      const snippet = expInfo.raw ? `"${expInfo.raw}"` : `${reqExp}+ years`;
      log(`⏭️ Skipped: "${jobTitle}" requires ${snippet}${qualifier} (Your profile: ${userExp} yr).`, 'info');
      await recordSkip('experience');
      card.style.border = originalBorder;
      return 'skipped_experience';
    }

    // If experience is unlisted and user explicitly requested to skip
    if (reqExp === null && settings?.unlistedExpAction === 'skip') {
      log(`⏭️ Skipped: "${jobTitle}" has no experience requirement listed (Policy: Skip).`, 'info');
      await recordSkip('experience');
      card.style.border = originalBorder;
      return 'skipped_unlisted_exp';
    }

    // 3. Seniority Check
    if (isSeniorRoleTitle(jobTitle)) {
      log(`⏭️ Skipped: "${jobTitle}" is a senior/managerial role.`, 'info');
      await recordSkip('senior');
      card.style.border = originalBorder;
      return 'skipped_senior';
    }

    if (isHalted) {
      card.style.border = originalBorder;
      return 'halted';
    }

    // 4. Criteria matches! Inspect apply button (never click a stale right-side pane button if details came from /viewjob)
    log(`🎯 Criteria matched for "${jobTitle}"! Checking apply type...`, 'success');

    const inspectApplyButtonFromDoc = (root) => {
      if (!root) return { type: 'unknown', element: null, url: '' };
      if (root.querySelector('#indeedApplyButton, [data-testid="viewjob-indeed-apply"], [data-testid*="indeed-apply" i], [data-indeed-apply="true"], a[href*="smartapply.indeed.com"], a[href*="indeedapply"]')) {
        const el = root.querySelector('a[href*="smartapply.indeed.com"], a[href*="indeedapply"], #indeedApplyButton, [data-testid="viewjob-indeed-apply"]');
        return { type: 'indeed_apply', element: null, url: el?.getAttribute?.('href') || jobUrl };
      }
      const companyLink = root.querySelector('#applyButtonLinkContainer a[href], a[aria-label*="Apply on company site" i], a[aria-label*="Apply on employer site" i], [data-testid="apply-button"] a[href]');
      if (companyLink) {
        return { type: 'company_site', element: null, url: companyLink.getAttribute('href') || jobUrl };
      }
      const buttons = Array.from(root.querySelectorAll('a, button'));
      if (buttons.some(b => /apply on (?:company|employer) (?:site|website)|continue to application/i.test(b.textContent || ''))) {
        return { type: 'company_site', element: null, url: jobUrl };
      }
      if (buttons.some(b => /apply with indeed|easily apply|^apply now$/i.test((b.textContent || '').trim()))) {
        return { type: 'indeed_apply', element: null, url: jobUrl };
      }
      return { type: 'unknown', element: null, url: '' };
    };

    const applyInfo = isFetchedDetails ? inspectApplyButtonFromDoc(viewPane) : inspectApplyButton(viewPane);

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

    // Subcase B: "Apply on Company Site" -> SAVE ONLY BECAUSE CRITERIA FITS (or skip if easyApplyOnly)
    if (applyInfo.type === 'company_site') {
      if (settings?.easyApplyOnly) {
        log(`⏭️ Skipped: "${jobTitle}" requires application on external company site (Easy Apply Only mode active).`, 'info');
        await recordSkip('easy_apply');
        card.style.border = originalBorder;
        return 'skipped_external';
      }
      log(`📋 Criteria matched! Saving company site job: "${jobTitle}" at "${company}".`, 'info');
      await recordSave({ jk, title: jobTitle, company, location, salary: salaryText, url: applyInfo.url || jobUrl, reason: 'Criteria Matched (Company Site)' });
      card.style.border = originalBorder;
      return 'saved_company_site';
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

    // Guard: Verify this tab is the single designated session tab (prevents multi-tab clashing)
    let auth = { isAllowed: true };
    try {
      auth = await new Promise(resolve => {
        chrome.runtime.sendMessage({ action: 'CHECK_CRAWLER_TAB' }, resp => {
          if (chrome.runtime.lastError) {
            console.warn('[Auto-Applier] CHECK_CRAWLER_TAB error:', chrome.runtime.lastError.message);
            resolve({ isAllowed: true });
          } else {
            resolve(resp || { isAllowed: true });
          }
        });
        setTimeout(() => resolve({ isAllowed: true }), 5000);
      });
    } catch (_) {
      auth = { isAllowed: true };
    } finally {
      isStartingCrawl = false;
    }

    if (!auth || !auth.isAllowed) {
      if (auth?.reason === 'application_page' || auth?.reason === 'session_not_running') return;
      console.log(`[Indeed Auto-Applier] Tab #${auth?.tabId} is waiting (session designated tab is #${auth?.sessionTabId}). Retrying in 3s...`);
      setTimeout(() => {
        if (!isRunning && !isStartingCrawl) runCrawlLoop();
      }, 3000);
      return;
    }

    isRunning = true;
    isHalted = false;

    log('Starting Auto-Applier crawler loop...', 'info');
    await loadProcessedJks();

    try {
      const data = await chrome.storage.local.get(['userProfile', 'autoApplySession']);
      const profile = data.userProfile || {};
      let session = data.autoApplySession || {};
      const settings = session.settings || profile.autoApplierSettings || {};
      const maxJobs = settings.maxJobsPerSession || 25;
      const targetQuery = session.targetQuery || settings.targetJobQuery || 'Job Search';
      const maxScanCeiling = settings.maxScannedJobs || Math.max(500, maxJobs * 10);

      log(`Starting Auto-Applier crawler loop for "${targetQuery}" (Target: ${maxJobs} jobs)...`, 'info');

      while (!isHalted) {
        const currentData = await chrome.storage.local.get(['autoApplySession']);
        session = currentData.autoApplySession || session;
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
          log('No job cards found on page. Waiting for page load...', 'warning');
          await sleep(3000);
          continue;
        }

        let processedAnyOnPage = false;

        for (const card of cards) {
          if (isHalted) break;

          const freshData = await chrome.storage.local.get(['autoApplySession']);
          if (!freshData.autoApplySession?.isRunning) {
            isHalted = true;
            break;
          }

          const freshStats = freshData.autoApplySession?.stats || {};
          const freshTotal = (freshStats.applied || 0) + (freshStats.saved || 0);
          if (freshTotal >= maxJobs) {
            isHalted = true;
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

        if (isHalted) break;

        const postCardData = await chrome.storage.local.get(['autoApplySession']);
        const postStats = postCardData.autoApplySession?.stats || currentStats;
        const postTotal = (postStats.applied || 0) + (postStats.saved || 0);

        if (postTotal >= maxJobs) {
          log(`🎯 Session goal reached (${postTotal}/${maxJobs} jobs processed).`, 'success');
          await sendMessageAsync({ action: 'SESSION_COMPLETED', summary: postStats });
          updateFloatingPill(`🎉 Completed ${postTotal} jobs (${postStats.applied || 0} applied, ${postStats.saved || 0} saved)!`, true);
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
      isRunning = false;
      log('Auto-Applier crawler stopped.', 'info');
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'HALT_SESSION') {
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
      processJobCard
    };
  }

  console.log('[Indeed Auto-Applier] Core applier engine loaded.');
})();
