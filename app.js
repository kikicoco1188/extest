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
  [/whole number|estimate|round off|factors|multiples/i, 'Whole Numbers']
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

function solveSimpleMath(text) {
  if (!text) return null;
  const clean = text
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-');

  // Direct arithmetic expression like "25 + 37 = ?" or "12 x 8"
  const eqMatch = clean.match(/(\d+(?:\.\d+)?)\s*([+\-*/])\s*(\d+(?:\.\d+)?)\s*(?:=|\?|$)/);
  if (eqMatch) {
    const a = parseFloat(eqMatch[1]);
    const b = parseFloat(eqMatch[3]);
    const op = eqMatch[2];
    if (op === '+') return { type: 'number', answer: Number((a + b).toFixed(4)) };
    if (op === '-') return { type: 'number', answer: Number((a - b).toFixed(4)) };
    if (op === '*') return { type: 'number', answer: Number((a * b).toFixed(4)) };
    if (op === '/' && b !== 0) return { type: 'number', answer: Number((a / b).toFixed(4)) };
  }
  return null;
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
  const vp = page.getViewport({ scale: 1.5 });
  const cv = $('#cv');
  cv.width = Math.round(vp.width);
  cv.height = Math.round(vp.height);
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
  $('#pageLabel').textContent = `Page ${num} of ${state.numPages}`;
  $('#pageKind').value = state.pageKinds[String(num)] || 'q';
  renderBoxes();
}

function parseAnswerPairsFromOcr(fullText) {
  const lines = fullText.split('\n').map((s) => s.trim()).filter(Boolean);
  const pairs = [];
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    // Horizontal table style: "Q1 Q2 Q3" on one line, "2 4 1" on next line
    const isHeaderRow = /^(?:Q\s*\d+[a-z]?\s*[|:]?\s*){3,}$/i.test(L);
    if (isHeaderRow && lines[i + 1]) {
      const nums = L.match(/\d+[a-z]?/gi) || [];
      const vals = lines[i + 1].split(/[\s|]+/).filter(Boolean);
      if (vals.length >= nums.length) {
        nums.forEach((n, k) => pairs.push([n.toLowerCase(), vals[k]]));
        i++;
        continue;
      }
    }
    const m = L.match(/^Q?\s*(\d+[a-z]?)\s*[).:\-]\s*(.+)$/i);
    if (m) pairs.push([m[1].toLowerCase(), m[2].trim()]);
  }
  return pairs;
}

$('#ocrDetectPage').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  const btn = $('#ocrDetectPage');
  btn.disabled = true;
  try {
    setStatus(`Running OCR on page ${state.pageNo}…`);
    const cv = $('#cv');
    const W = cv.width;
    const H = cv.height;
    const worker = await Tesseract.createWorker('eng');
    const res = await worker.recognize(cv);
    await worker.terminate();

    const fullText = res.data.text || '';
    const isAnsSheet = /answer\s*key|answers\s*to|marking\s*scheme/i.test(fullText);

    if (isAnsSheet || $('#pageKind').value === 'a') {
      state.pageKinds[String(state.pageNo)] = 'a';
      $('#pageKind').value = 'a';
      const pairs = parseAnswerPairsFromOcr(fullText);
      let matched = 0;
      for (const [num, rawAns] of pairs) {
        const q = state.questions.find((x) => String(x.number).toLowerCase() === num);
        if (!q) continue;
        if (q.type === 'mcq' && /^[1-4]$/.test(rawAns)) q.answer = Number(rawAns);
        else if (q.type === 'number' && !isNaN(Number(rawAns))) q.answer = Number(rawAns);
        else if (q.type === 'truefalse') q.answer = /^true|t|yes$/i.test(rawAns);
        else q.answer = rawAns;
        matched++;
      }
      renderQuestions();
      syncJson();
      setStatus(`Answer page scanned: filled ${matched} answer(s). Please double-check.`, 'ok');
      return;
    }

    const words = (res.data.words || []).filter((w) => w.confidence > 35 && w.text && w.text.trim());
    words.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);

    const lines = [];
    for (const w of words) {
      const yMid = (w.bbox.y0 + w.bbox.y1) / 2;
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.yMid - yMid) < 14) {
        last.words.push(w);
      } else {
        lines.push({ yMid, words: [w] });
      }
    }

    const starts = [];
    for (const ln of lines) {
      ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
      const first = ln.words[0];
      if (!first || first.bbox.x0 > W * 0.25) continue;
      const txt = first.text.trim();
      const m = txt.match(/^(?:Q)?(\d{1,2})[.):]?$/i);
      if (m) {
        const n = parseInt(m[1], 10);
        const prev = starts[starts.length - 1];
        if (!prev || (n > prev.n && n - prev.n <= 5)) {
          starts.push({ num: String(n), n, yTop: Math.min(...ln.words.map((x) => x.bbox.y0)) });
        }
      }
    }

    state.questions = state.questions.filter((q) => Number(q.page) !== Number(state.pageNo));

    if (!starts.length) {
      renderBoxes();
      renderQuestions();
      syncJson();
      setStatus(`No clear question numbers found on page ${state.pageNo}. Click "Split Evenly" or drag boxes manually.`, '');
      return;
    }

    starts.forEach((st, idx) => {
      const topPx = Math.max(0, st.yTop - 12);
      const nextY = idx + 1 < starts.length ? starts[idx + 1].yTop - 10 : H * 0.93;
      const botPx = Math.min(H * 0.96, Math.max(topPx + 45, nextY));

      const sliceText = lines
        .filter((ln) => ln.yMid >= st.yTop - 6 && ln.yMid < nextY)
        .map((ln) => ln.words.map((w) => w.text.trim()).join(' '))
        .join(' ')
        .replace(/^(?:Q)?\d{1,2}[.):]?\s*/i, '')
        .trim();

      const hasOptions = /\(\s*[1-4a-dA-D]\s*\)/.test(sliceText);
      const solved = solveSimpleMath(sliceText);

      state.questions.push({
        number: st.num,
        type: solved ? solved.type : (hasOptions ? 'mcq' : 'number'),
        topic: guessTopicFromText(sliceText),
        difficulty: 'medium',
        marks: hasOptions ? 1 : 2,
        text: sliceText,
        options: hasOptions ? ['Option 1', 'Option 2', 'Option 3', 'Option 4'] : [],
        answer: solved ? solved.answer : (hasOptions ? 1 : 0),
        answerText: '',
        explanation: '',
        page: state.pageNo,
        box: [
          0.04,
          clamp01(topPx / H),
          0.92,
          clamp01((botPx - topPx) / H)
        ]
      });
    });

    renderBoxes();
    renderQuestions();
    syncJson();
    setStatus(`Detected ${starts.length} box(es) on page ${state.pageNo} (draft answers filled where detected — verify before saving).`, 'ok');
  } catch (err) {
    setStatus('OCR error: ' + err.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('#evenSplit').onclick = () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  const rowsList = [2, 3, 4];
  const rows = rowsList[state.splitStep % rowsList.length];
  state.splitStep++;

  state.questions = state.questions.filter((q) => Number(q.page) !== Number(state.pageNo));
  const startNum = parseInt(nextQuestionNumber(), 10) || 1;
  const topMargin = 0.05;
  const usableH = 0.88;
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
      box: [0.04, clamp01(topMargin + r * rowH), 0.92, clamp01(rowH - 0.015)]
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
    list.innerHTML = '<p class="hint">Click "OCR Detect Boxes + Answers", "Split Evenly", or drag a box on the PDF page above.</p>';
    return;
  }
  list.innerHTML = state.questions
    .map((q, i) => `
      <div class="qitem ${i === state.selectedIdx ? 'active' : ''}" data-idx="${i}">
        <div class="grid">
          <div><label>No.<input data-f="number" value="${esc(q.number)}" /></label></div>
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
