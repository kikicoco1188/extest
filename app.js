pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const $ = (s) => document.querySelector(s);
const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

const state = {
  pdf: null,
  numPages: 0,
  pageNo: 1,
  pageKinds: {},
  questions: [],
  selectedIdx: -1,
  drag: null,
  draw: null,
  splitStep: 0
};

const TOPIC_KEYWORDS = [
  [/fraction|\d\s*\/\s*\d/i, 'Fractions'],
  [/percent|%|discount|gst|interest/i, 'Percentage'],
  [/ratio/i, 'Ratio'],
  [/algebra|simplify|evaluate/i, 'Algebra'],
  [/area|perimeter/i, 'Area and Perimeter'],
  [/volume|litre|cuboid|cube|tank/i, 'Volume'],
  [/angle|triangle|parallelogram|rhombus|trapezium|circle|radius|diameter|circumference/i, 'Geometry'],
  [/average|mean/i, 'Average'],
  [/speed|distance|time taken|km\/h/i, 'Speed'],
  [/pie chart|bar graph|line graph|table/i, 'Data Analysis'],
  [/decimal/i, 'Decimals'],
  [/whole number|estimate|round off|factors|multiples|thousand|numeral/i, 'Whole Numbers']
];

const savedTopics = localStorage.getItem('exam_pwa_topicsList');
if (savedTopics !== null) $('#topicsList').value = savedTopics;
$('#topicsList').addEventListener('input', () => {
  localStorage.setItem('exam_pwa_topicsList', $('#topicsList').value);
  renderQuestions();
  syncJson();
});

['pTitle', 'pLevel', 'pSubject', 'pSchool', 'pYear', 'pTerm'].forEach((id) => {
  $('#' + id).addEventListener('input', syncJson);
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

function setStatus(msg, type = '') {
  const el = $('#status');
  el.textContent = msg;
  el.className = 'status ' + type;
}

function getAllowedTopics() {
  return $('#topicsList').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function guessTopicFromText(text) {
  const allowed = getAllowedTopics();
  if (!allowed.length || !text) return '';
  for (const [re, kw] of TOPIC_KEYWORDS) {
    if (re.test(text)) {
      const match = allowed.find((t) => t.toLowerCase().includes(kw.toLowerCase()));
      if (match) return match;
    }
  }
  return '';
}

function nextQuestionNumber() {
  const nums = state.questions
    .map((q) => parseInt(String(q.number).replace(/\D/g, ''), 10))
    .filter((n) => !isNaN(n));
  return String((nums.length ? Math.max(...nums) : 0) + 1);
}

$('#pdfFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    setStatus('Loading PDF…');
    const buf = await file.arrayBuffer();
    state.pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    state.numPages = state.pdf.numPages;
    state.pageNo = 1;
    state.pageKinds = {};
    state.questions = [];
    state.selectedIdx = -1;
    if (!$('#pTitle').value.trim()) {
      $('#pTitle').value = file.name.replace(/\.pdf$/i, '');
    }
    await renderPage(1);
    renderQuestions();
    syncJson();
    setStatus(`Loaded ${state.numPages} page(s).`, 'ok');
  } catch (err) {
    setStatus('Could not read PDF: ' + err.message, 'err');
  }
});

$('#prevPage').onclick = () => {
  if (state.pdf && state.pageNo > 1) renderPage(state.pageNo - 1);
};
$('#nextPage').onclick = () => {
  if (state.pdf && state.pageNo < state.numPages) renderPage(state.pageNo + 1);
};
$('#pageKind').onchange = (e) => {
  state.pageKinds[String(state.pageNo)] = e.target.value;
  syncJson();
};

async function renderPage(num) {
  state.pageNo = num;
  const page = await state.pdf.getPage(num);
  const vp = page.getViewport({ scale: 1.6 });
  const cv = $('#cv');
  cv.width = Math.round(vp.width);
  cv.height = Math.round(vp.height);
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
  $('#pageLabel').textContent = `Page ${num} of ${state.numPages}`;
  $('#pageKind').value = state.pageKinds[String(num)] || 'q';
  renderBoxes();
}

// Parse answer sheets like "Q1) 2", "Q5) a) 78020 b) 40000", "Q9) 35x2=70 450+70=$520"
function parseAnswerSheetText(fullText) {
  const map = {};
  const blocks = fullText.split(/(?=\bQ\s*\d{1,2}\s*[).:\-])/i);
  for (const blk of blocks) {
    const m = blk.trim().match(/^Q\s*(\d{1,2})\s*[).:\-]\s*([\s\S]+)$/i);
    if (!m) continue;
    const qNum = m[1];
    let body = m[2]
      .replace(/JackExam\s*Paper\.Com/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    // Check if answer has sub-parts a), b), c), d)
    const subMatches = [...body.matchAll(/\b([a-d])\s*[).:]\s*([^a-d)]+?)(?=(?:\s+[a-d]\s*[).:]|$))/gi)];
    if (subMatches.length >= 2) {
      subMatches.forEach((sm) => {
        const subKey = qNum + sm[1].toLowerCase();
        map[subKey] = cleanSingleAnswer(sm[2]);
      });
    } else {
      map[qNum] = cleanSingleAnswer(body);
    }
  }
  return map;
}

function cleanSingleAnswer(raw) {
  let s = String(raw || '').trim();
  // If working steps exist like "114÷3=38 1u=38 38x2=76", grab the final result after last '='
  if (s.includes('=')) {
    const afterEq = s.split('=').pop().trim();
    if (afterEq) s = afterEq;
  }
  // Strip currency $ or trailing units like L, cm, kg when purely numeric
  const numOnly = s.replace(/^\$/, '').replace(/\s*(?:litres?|l|cm|m|kg|g|ml)$/i, '').trim();
  if (/^-?\d+(?:\.\d+)?$/.test(numOnly)) return Number(numOnly);
  return s;
}

function applyAnswersToQuestions(ansMap) {
  let matched = 0;
  for (const q of state.questions) {
    const key = String(q.number).toLowerCase();
    if (ansMap[key] === undefined) continue;
    const val = ansMap[key];
    if (q.type === 'mcq') {
      const n = parseInt(String(val).replace(/\D/g, ''), 10);
      if (n >= 1 && n <= 4) {
        q.answer = n;
        matched++;
      }
    } else if (typeof val === 'number') {
      q.type = 'number';
      q.answer = val;
      matched++;
    } else {
      q.type = 'text';
      q.answer = String(val);
      matched++;
    }
  }
  return matched;
}

// Extract main questions and sub-parts a), b), c) with full main stem included in part 'a'
function detectQuestionsFromOcr(res, W, H, pageNum) {
  const fullText = res.data.text || '';

  // 1) Detect Cover Page (like Pg 1 of 9 INSTRUCTIONS TO CANDIDATES / WEIGHTED ASSESSMENT)
  if (/INSTRUCTIONS\s+TO\s+CANDIDATES|Total\s+Score|Parent'?s\s+Signature/i.test(fullText) && !/SECTION\s+[A-C]/i.test(fullText)) {
    state.pageKinds[String(pageNum)] = 'x';
    if (pageNum === state.pageNo) $('#pageKind').value = 'x';
    return { kind: 'x', count: 0 };
  }

  // 2) Detect Answer Sheet (like Q1) ... Q2) ... Q14))
  const qMarkerCount = (fullText.match(/\bQ\s*\d{1,2}\s*[).:\-]/gi) || []).length;
  if (qMarkerCount >= 4 || /SCHOOL\s*:|JackExam/i.test(fullText)) {
    state.pageKinds[String(pageNum)] = 'a';
    if (pageNum === state.pageNo) $('#pageKind').value = 'a';
    const ansMap = parseAnswerSheetText(fullText);
    const matched = applyAnswersToQuestions(ansMap);
    return { kind: 'a', count: matched, ansMap };
  }

  state.pageKinds[String(pageNum)] = 'q';
  if (pageNum === state.pageNo) $('#pageKind').value = 'q';

  const words = (res.data.words || []).filter((w) => w.confidence > 30 && w.text && w.text.trim());
  words.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);

  const lines = [];
  for (const w of words) {
    const yMid = (w.bbox.y0 + w.bbox.y1) / 2;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.yMid - yMid) < 15) {
      last.words.push(w);
    } else {
      lines.push({ yMid, words: [w] });
    }
  }

  // Ignore top header page stamp (y < 7% of page) and bottom footer "Pg X of Y" (y > 93% of page)
  const bodyLines = lines.filter((ln) => ln.yMid > H * 0.065 && ln.yMid < H * 0.935);

  // Find main question starts: "1.", "4.", "10.", "12." in left margin (x < 26% of page width)
  const mainStarts = [];
  for (const ln of bodyLines) {
    ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const first = ln.words[0];
    if (!first || first.bbox.x0 > W * 0.26) continue;
    const tok = first.text.trim();
    const m = tok.match(/^(?:Q)?(\d{1,2})[.)]$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= 45) {
        const prev = mainStarts[mainStarts.length - 1];
        if (!prev || (n > prev.n && n - prev.n <= 5)) {
          mainStarts.push({
            n,
            num: String(n),
            yTop: Math.min(...ln.words.map((x) => x.bbox.y0))
          });
        }
      }
    }
  }

  state.questions = state.questions.filter((q) => Number(q.page) !== Number(pageNum));
  if (!mainStarts.length) return { kind: 'q', count: 0 };

  let created = 0;

  mainStarts.forEach((ms, idx) => {
    const qTop = Math.max(H * 0.06, ms.yTop - 12);
    const qBot = idx + 1 < mainStarts.length ? mainStarts[idx + 1].yTop - 10 : H * 0.93;

    const qLines = bodyLines.filter((ln) => ln.yMid >= ms.yTop - 6 && ln.yMid < qBot);
    const fullQText = qLines
      .map((ln) => ln.words.map((w) => w.text.trim()).join(' '))
      .join(' ')
      .replace(/^(?:Q)?\d{1,2}[.)]\s*/i, '')
      .trim();

    // Detect sub-parts like "a)", "(a)", "b)", "(b)", "c)", "(c)", "d)", "(d)" inside this question block
    const subStarts = [];
    for (const ln of qLines) {
      ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
      const first = ln.words[0];
      if (!first || first.bbox.x0 > W * 0.35) continue;
      const sm = first.text.trim().match(/^\(?([a-d])\)$/i);
      if (sm) {
        const letter = sm[1].toLowerCase();
        if (!subStarts.some((x) => x.letter === letter)) {
          subStarts.push({
            letter,
            yTop: Math.min(...ln.words.map((x) => x.bbox.y0))
          });
        }
      }
    }

    const isMcq = /\(\s*[1-4]\s*\)/.test(fullQText);
    const topic = guessTopicFromText(fullQText);

    if (subStarts.length >= 2) {
      // Split into 5a, 5b, 12a, 12b, 12c, 12d — first sub-part box starts at qTop so it includes the main diagram/stem!
      subStarts.forEach((sub, sIdx) => {
        const boxTop = sIdx === 0 ? qTop : Math.max(qTop, sub.yTop - 8);
        const boxBot = sIdx + 1 < subStarts.length ? subStarts[sIdx + 1].yTop - 6 : qBot;
        const subText = qLines
          .filter((ln) => ln.yMid >= (sIdx === 0 ? ms.yTop - 6 : sub.yTop - 6) && ln.yMid < boxBot)
          .map((ln) => ln.words.map((w) => w.text.trim()).join(' '))
          .join(' ')
          .trim();

        state.questions.push({
          number: ms.num + sub.letter,
          type: 'number',
          topic,
          difficulty: 'medium',
          marks: 1,
          text: subText,
          options: [],
          answer: 0,
          answerText: '',
          explanation: '',
          page: pageNum,
          box: [
            0.03,
            clamp01(boxTop / H),
            0.94,
            clamp01(Math.max(36, boxBot - boxTop) / H)
          ]
        });
        created++;
      });
    } else {
      state.questions.push({
        number: ms.num,
        type: isMcq ? 'mcq' : 'number',
        topic,
        difficulty: 'medium',
        marks: isMcq ? 1 : 2,
        text: fullQText,
        options: isMcq ? ['Option 1', 'Option 2', 'Option 3', 'Option 4'] : [],
        answer: isMcq ? 1 : 0,
        answerText: '',
        explanation: '',
        page: pageNum,
        box: [
          0.03,
          clamp01(qTop / H),
          0.94,
          clamp01(Math.max(45, qBot - qTop) / H)
        ]
      });
      created++;
    }
  });

  return { kind: 'q', count: created };
}

$('#ocrDetectPage').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  $('#ocrDetectPage').disabled = true;
  $('#scanAllPages').disabled = true;
  try {
    setStatus(`Scanning page ${state.pageNo}…`);
    await renderPage(state.pageNo);
    const cv = $('#cv');
    const worker = await Tesseract.createWorker('eng');
    const res = await worker.recognize(cv);
    await worker.terminate();

    const out = detectQuestionsFromOcr(res, cv.width, cv.height, state.pageNo);
    renderBoxes();
    renderQuestions();
    syncJson();

    if (out.kind === 'x') setStatus(`Page ${state.pageNo} marked as Cover / Skip (x).`, 'ok');
    else if (out.kind === 'a') setStatus(`Answer sheet scanned: matched ${out.count} answer(s).`, 'ok');
    else setStatus(`Page ${state.pageNo}: detected ${out.count} question box(es).`, 'ok');
  } catch (err) {
    setStatus('OCR error: ' + err.message, 'err');
  } finally {
    $('#ocrDetectPage').disabled = false;
    $('#scanAllPages').disabled = false;
  }
};

$('#scanAllPages').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  $('#ocrDetectPage').disabled = true;
  $('#scanAllPages').disabled = true;
  const origPage = state.pageNo;
  let worker = null;
  try {
    worker = await Tesseract.createWorker('eng');
    let qTotal = 0;
    let ansTotal = 0;
    let savedAnsMap = {};

    for (let p = 1; p <= state.numPages; p++) {
      setStatus(`Scanning page ${p} of ${state.numPages}…`);
      await renderPage(p);
      const cv = $('#cv');
      // Pass ImageData directly so Tesseract never fails on live DOM canvas swaps
      const imgData = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height);
      const res = await worker.recognize(imgData);
      const out = detectQuestionsFromOcr(res, cv.width, cv.height, p);
      if (out.kind === 'q') qTotal += out.count;
      if (out.kind === 'a' && out.ansMap) {
        savedAnsMap = { ...savedAnsMap, ...out.ansMap };
      }
      renderQuestions();
      syncJson();
    }

    if (Object.keys(savedAnsMap).length) {
      ansTotal = applyAnswersToQuestions(savedAnsMap);
    }

    await renderPage(origPage);
    renderQuestions();
    syncJson();
    setStatus(
      `Finished all ${state.numPages} pages: ${qTotal} question box(es) detected, ${ansTotal} answer(s) filled from answer sheet.`,
      'ok'
    );
  } catch (err) {
    setStatus('Scan error: ' + err.message, 'err');
  } finally {
    if (worker) await worker.terminate();
    $('#ocrDetectPage').disabled = false;
    $('#scanAllPages').disabled = false;
  }
};

$('#evenSplit').onclick = () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  const rowsList = [2, 3, 4];
  const rows = rowsList[state.splitStep % rowsList.length];
  state.splitStep++;

  state.questions = state.questions.filter((q) => Number(q.page) !== Number(state.pageNo));
  const startNum = parseInt(nextQuestionNumber(), 10) || 1;
  const topMargin = 0.07;
  const usableH = 0.85;
  const rowH = usableH / rows;

  for (let r = 0; r < rows; r++) {
    state.questions.push({
      number: String(startNum + r),
      type: 'mcq',
      topic: '',
      difficulty: 'medium',
      marks: 1,
      text: '',
      options: ['Option 1', 'Option 2', 'Option 3', 'Option 4'],
      answer: 1,
      answerText: '',
      explanation: '',
      page: state.pageNo,
      box: [0.03, clamp01(topMargin + r * rowH), 0.94, clamp01(rowH - 0.015)]
    });
  }

  renderBoxes();
  renderQuestions();
  syncJson();
  setStatus(`Split page ${state.pageNo} into ${rows} rows. Drag boxes to adjust.`, 'ok');
};

const stage = $('#stage');
const rubber = $('#rubber');

stage.addEventListener('pointerdown', (e) => {
  if (!state.pdf || e.target.closest('.qbox')) return;
  const rect = stage.getBoundingClientRect();
  const x = clamp01((e.clientX - rect.left) / rect.width);
  const y = clamp01((e.clientY - rect.top) / rect.height);
  state.draw = { startX: x, startY: y, curX: x, curY: y };
  rubber.style.display = 'block';
  updateRubber();
});

function updateRubber() {
  if (!state.draw) return;
  const l = Math.min(state.draw.startX, state.draw.curX);
  const t = Math.min(state.draw.startY, state.draw.curY);
  const w = Math.abs(state.draw.curX - state.draw.startX);
  const h = Math.abs(state.draw.curY - state.draw.startY);
  rubber.style.left = `${l * 100}%`;
  rubber.style.top = `${t * 100}%`;
  rubber.style.width = `${w * 100}%`;
  rubber.style.height = `${h * 100}%`;
}

function renderBoxes() {
  const container = $('#boxes');
  container.innerHTML = '';

  state.questions.forEach((q, idx) => {
    if (Number(q.page) !== Number(state.pageNo) || !Array.isArray(q.box)) return;
    const [fx, fy, fw, fh] = q.box;
    const div = document.createElement('div');
    div.className = 'qbox' + (idx === state.selectedIdx ? ' active' : '');
    div.style.left = `${fx * 100}%`;
    div.style.top = `${fy * 100}%`;
    div.style.width = `${fw * 100}%`;
    div.style.height = `${fh * 100}%`;
    div.innerHTML = `<span>Q${q.number}</span>`;

    const handle = document.createElement('div');
    handle.style.cssText = 'position:absolute;right:0;bottom:0;width:12px;height:12px;background:#1d2b53;cursor:nwse-resize;';
    div.appendChild(handle);

    div.onpointerdown = (e) => {
      e.stopPropagation();
      state.selectedIdx = idx;
      const rect = container.getBoundingClientRect();
      state.drag = {
        idx,
        mode: e.target === handle ? 'resize' : 'move',
        startX: e.clientX,
        startY: e.clientY,
        rectW: rect.width,
        rectH: rect.height,
        origBox: [...q.box]
      };
      renderBoxes();
      highlightCard();
    };

    container.appendChild(div);
  });
}

window.addEventListener('pointermove', (e) => {
  if (state.draw) {
    const rect = stage.getBoundingClientRect();
    state.draw.curX = clamp01((e.clientX - rect.left) / rect.width);
    state.draw.curY = clamp01((e.clientY - rect.top) / rect.height);
    updateRubber();
    return;
  }
  if (!state.drag) return;
  const d = state.drag;
  const dx = (e.clientX - d.startX) / d.rectW;
  const dy = (e.clientY - d.startY) / d.rectH;
  const [ox, oy, ow, oh] = d.origBox;
  const q = state.questions[d.idx];
  if (d.mode === 'move') {
    q.box = [clamp01(ox + dx), clamp01(oy + dy), ow, oh];
  } else {
    q.box = [ox, oy, Math.max(0.03, clamp01(ow + dx)), Math.max(0.03, clamp01(oh + dy))];
  }
  renderBoxes();
});

window.addEventListener('pointerup', () => {
  if (state.draw) {
    const l = Math.min(state.draw.startX, state.draw.curX);
    const t = Math.min(state.draw.startY, state.draw.curY);
    const w = Math.abs(state.draw.curX - state.draw.startX);
    const h = Math.abs(state.draw.curY - state.draw.startY);
    state.draw = null;
    rubber.style.display = 'none';
    if (w > 0.02 && h > 0.015) {
      state.questions.push({
        number: nextQuestionNumber(),
        type: 'mcq',
        topic: '',
        difficulty: 'medium',
        marks: 1,
        text: '',
        options: ['Option 1', 'Option 2', 'Option 3', 'Option 4'],
        answer: 1,
        answerText: '',
        explanation: '',
        page: state.pageNo,
        box: [l, t, w, h]
      });
      state.selectedIdx = state.questions.length - 1;
      renderBoxes();
      renderQuestions();
      syncJson();
    }
  }
  if (state.drag) {
    state.drag = null;
    syncJson();
  }
});

function highlightCard() {
  document.querySelectorAll('.qitem').forEach((el, i) => {
    el.classList.toggle('active', i === state.selectedIdx);
  });
}

function renderTopicInput(q) {
  const allowed = getAllowedTopics();
  if (!allowed.length) {
    return `<input data-f="topic" value="${esc(q.topic)}" placeholder="Leave blank or type topic" />`;
  }
  return `
    <select data-f="topic">
      <option value="">(Blank — choose later)</option>
      ${allowed.map((t) => `<option value="${esc(t)}" ${q.topic === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
    </select>
  `;
}

function renderQuestions() {
  const list = $('#qList');
  $('#qCount').textContent = state.questions.length;
  if (!state.questions.length) {
    list.innerHTML = '<p class="hint">Click "Scan Entire PDF (All Pages)", "Split Evenly", or drag a box on the PDF page above.</p>';
    return;
  }
  list.innerHTML = state.questions
    .map((q, i) => `
      <div class="qitem ${i === state.selectedIdx ? 'active' : ''}" data-idx="${i}">
        <div class="grid">
          <div><label>No. (e.g. 5a)<input data-f="number" value="${esc(q.number)}" /></label></div>
          <div><label>Page<input type="number" data-f="page" value="${q.page}" /></label></div>
          <div><label>Type
            <select data-f="type">
              ${['mcq','number','text','truefalse','multiblank','equation','open']
                .map((t) => `<option value="${t}" ${q.type === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </label></div>
          <div><label>Topic (optional)${renderTopicInput(q)}</label></div>
          <div><label>Difficulty
            <select data-f="difficulty">
              ${['easy','medium','hard'].map((d) => `<option value="${d}" ${q.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </label></div>
          <div><label>Answer<input data-f="answer" value="${esc(Array.isArray(q.answer) ? q.answer.join(', ') : String(q.answer))}" /></label></div>
        </div>
        <div style="margin-top:8px">
          <label>Question Text (optional when box is used)<textarea data-f="text" rows="2">${esc(q.text)}</textarea></label>
        </div>
        <div class="bar">
          <button class="ghost" data-act="goPage">Show Page ${q.page}</button>
          <button class="ghost" data-act="del">Delete</button>
        </div>
      </div>
    `)
    .join('');

  list.querySelectorAll('.qitem').forEach((card) => {
    const idx = Number(card.dataset.idx);
    card.onclick = () => {
      state.selectedIdx = idx;
      renderBoxes();
      highlightCard();
    };
    card.querySelectorAll('[data-f]').forEach((inp) => {
      const handler = () => {
        const f = inp.dataset.f;
        const item = state.questions[idx];
        if (f === 'page') item.page = Number(inp.value) || 1;
        else if (f === 'answer') {
          if (item.type === 'mcq') item.answer = Number(inp.value) || 1;
          else if (item.type === 'number') item.answer = Number(inp.value);
          else if (item.type === 'truefalse') item.answer = inp.value.trim().toLowerCase() === 'true';
          else if (item.type === 'multiblank') item.answer = inp.value.split(',').map((s) => s.trim()).filter(Boolean);
          else item.answer = inp.value;
        } else {
          item[f] = inp.value;
        }
        renderBoxes();
        syncJson();
      };
      inp.oninput = handler;
      inp.onchange = handler;
    });
    card.querySelector('[data-act="goPage"]').onclick = async (e) => {
      e.stopPropagation();
      state.selectedIdx = idx;
      if (state.pdf && Number(state.questions[idx].page) <= state.numPages) {
        await renderPage(Number(state.questions[idx].page));
      }
      highlightCard();
    };
    card.querySelector('[data-act="del"]').onclick = (e) => {
      e.stopPropagation();
      state.questions.splice(idx, 1);
      if (state.selectedIdx >= state.questions.length) state.selectedIdx = state.questions.length - 1;
      renderBoxes();
      renderQuestions();
      syncJson();
    };
  });
}

function buildExportObject() {
  const paper = {
    title: $('#pTitle').value.trim(),
    level: $('#pLevel').value.trim(),
    subject: $('#pSubject').value.trim(),
    school: $('#pSchool').value.trim(),
    year: Number($('#pYear').value) || null,
    term: $('#pTerm').value.trim()
  };
  return {
    paper,
    pages: state.pageKinds,
    questions: state.questions
  };
}

function syncJson() {
  $('#jsonOut').value = JSON.stringify(buildExportObject(), null, 2);
}

$('#copyJson').onclick = async () => {
  syncJson();
  await navigator.clipboard.writeText($('#jsonOut').value);
  setStatus('JSON copied to clipboard. Paste into #impt in admin.html.', 'ok');
};

$('#downloadJson').onclick = () => {
  syncJson();
  const blob = new Blob([$('#jsonOut').value], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${($('#pTitle').value.trim() || 'paper').replace(/\s+/g, '_')}.json`;
  a.click();
};

$('#clearQs').onclick = () => {
  state.questions = [];
  state.selectedIdx = -1;
  renderBoxes();
  renderQuestions();
  syncJson();
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
}

syncJson();
