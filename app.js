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
  sharedPassages: [], // { page, box, range }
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
    state.sharedPassages = [];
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
    const isHeaderRow = /^(?:Q\s*\d+(?:[a-z])?\s*[|:]?\s*){3,}$/i.test(L);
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

// Mode 2: detect main question + sub-parts (a), (b), (c) as 14a, 14b, 14c
function extractStartsWithSubparts(lines, W) {
  const starts = [];
  let currentMain = null;
  let currentMainTop = null;

  for (const ln of lines) {
    ln.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const first = ln.words[0];
    if (!first) continue;

    const lineText = ln.words.map((w) => w.text.trim()).join(' ').trim();
    const yTop = Math.min(...ln.words.map((x) => x.bbox.y0));

    // Check main question number in left margin
    if (first.bbox.x0 <= W * 0.25) {
      const mMain = lineText.match(/^(?:Q)?(\d{1,2})[.):]?$/i);
      if (mMain) {
        const n = parseInt(mMain[1], 10);
        const prev = starts[starts.length - 1];
        const prevN = prev ? parseInt(String(prev.mainNum), 10) : 0;
        if (!prev || (n > prevN && n - prevN <= 6)) {
          currentMain = String(n);
          currentMainTop = yTop;
          starts.push({
            number: currentMain,
            mainNum: currentMain,
            subpart: '',
            yTop,
            mainTop: currentMainTop,
            isMainHeader: true
          });
          continue;
        }
      }
    }

    // Check sub-part like "(a)", "a)", "(b)", "b.", "(c)" inside a main question
    if (currentMain && first.bbox.x0 <= W * 0.35) {
      const mSub = lineText.match(/^\(?([a-d])\s*[).:]\s*/i);
      if (mSub) {
        const sub = mSub[1].toLowerCase();
        // Replace placeholder main entry on first sub-part so sub-parts become 14a, 14b, 14c
        const last = starts[starts.length - 1];
        if (last && last.isMainHeader && last.mainNum === currentMain) {
          starts.pop();
        }
        starts.push({
          number: currentMain + sub,
          mainNum: currentMain,
          subpart: sub,
          yTop,
          mainTop: currentMainTop,
          isMainHeader: false
        });
      }
    }
  }

  return starts;
}

async function scanPageWithWorker(worker, pageNum) {
  await renderPage(pageNum);
  const cv = $('#cv');
  const W = cv.width;
  const H = cv.height;
  const res = await worker.recognize(cv);

  const fullText = res.data.text || '';
  const isAnsSheet = /answer\s*key|answers\s*to|marking\s*scheme/i.test(fullText);

  if (isAnsSheet || state.pageKinds[String(pageNum)] === 'a') {
    state.pageKinds[String(pageNum)] = 'a';
    if (pageNum === state.pageNo) $('#pageKind').value = 'a';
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
    return { kind: 'a', count: matched };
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

  const starts = extractStartsWithSubparts(lines, W);
  state.questions = state.questions.filter((q) => Number(q.page) !== Number(pageNum));
  state.sharedPassages = state.sharedPassages.filter((p) => Number(p.page) !== Number(pageNum));

  if (!starts.length) return { kind: 'q', count: 0 };

  // Group sub-parts by mainNum so if a main question has a shared stem/picture above part (a), we record a shared passage box
  const byMain = {};
  starts.forEach((st) => {
    if (!byMain[st.mainNum]) byMain[st.mainNum] = [];
    byMain[st.mainNum].push(st);
  });

  Object.entries(byMain).forEach(([mainNum, group]) => {
    const firstSub = group[0];
    if (firstSub && firstSub.subpart && firstSub.mainTop !== null && firstSub.yTop - firstSub.mainTop > 28) {
      const stemTop = clamp01((firstSub.mainTop - 10) / H);
      const stemBot = clamp01((firstSub.yTop - 6) / H);
      if (stemBot - stemTop > 0.025) {
        const rangeStr = group.map((g) => g.number).join(', ');
        state.sharedPassages.push({
          page: pageNum,
          range: rangeStr,
          box: [0.04, stemTop, 0.92, stemBot - stemTop]
        });
      }
    }
  });

  starts.forEach((st, idx) => {
    const topPx = Math.max(0, st.yTop - 10);
    const nextY = idx + 1 < starts.length ? starts[idx + 1].yTop - 8 : H * 0.93;
    const botPx = Math.min(H * 0.96, Math.max(topPx + 42, nextY));

    const sliceText = lines
      .filter((ln) => ln.yMid >= st.yTop - 4 && ln.yMid < nextY)
      .map((ln) => ln.words.map((w) => w.text.trim()).join(' '))
      .join(' ')
      .replace(/^(?:Q)?\d{1,2}[.):]?\s*/i, '')
      .replace(/^\(?[a-d]\s*[).:]\s*/i, '')
      .trim();

    const hasOptions = /\(\s*[1-4a-dA-D]\s*\)/.test(sliceText);
    const solved = solveSimpleMath(sliceText);

    state.questions.push({
      number: st.number,
      type: solved ? solved.type : (hasOptions ? 'mcq' : 'number'),
      topic: guessTopicFromText(sliceText),
      difficulty: 'medium',
      marks: hasOptions ? 1 : 2,
      text: sliceText,
      options: hasOptions ? ['Option 1', 'Option 2', 'Option 3', 'Option 4'] : [],
      answer: solved ? solved.answer : (hasOptions ? 1 : 0),
      answerText: '',
      explanation: '',
      page: pageNum,
      box: [
        0.04,
        clamp01(topPx / H),
        0.92,
        clamp01((botPx - topPx) / H)
      ]
    });
  });

  return { kind: 'q', count: starts.length };
}

$('#ocrDetectPage').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  $('#ocrDetectPage').disabled = true;
  $('#scanAllPages').disabled = true;
  try {
    setStatus(`Scanning page ${state.pageNo}…`);
    const worker = await Tesseract.createWorker('eng');
    const out = await scanPageWithWorker(worker, state.pageNo);
    await worker.terminate();
    renderBoxes();
    renderQuestions();
    syncJson();
    setStatus(
      out.kind === 'a'
        ? `Answer page scanned: matched ${out.count} answer(s).`
        : `Page ${state.pageNo}: detected ${out.count} question box(es).`,
      'ok'
    );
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
  try {
    const worker = await Tesseract.createWorker('eng');
    let qTotal = 0;
    let ansTotal = 0;

    // Pass 1: scan all non-answer pages for questions & sub-parts
    for (let p = 1; p <= state.numPages; p++) {
      if (state.pageKinds[String(p)] === 'x') continue;
      setStatus(`Scanning page ${p} of ${state.numPages}…`);
      const out = await scanPageWithWorker(worker, p);
      if (out.kind === 'q') qTotal += out.count;
      else if (out.kind === 'a') ansTotal += out.count;
    }

    // Pass 2: if any answer sheets were seen earlier, re-run answer matching against all extracted questions
    for (let p = 1; p <= state.numPages; p++) {
      if (state.pageKinds[String(p)] === 'a') {
        setStatus(`Matching answers from page ${p}…`);
        const out = await scanPageWithWorker(worker, p);
        ansTotal += out.count;
      }
    }

    await worker.terminate();
    await renderPage(origPage);
    renderQuestions();
    syncJson();
    setStatus(`Done scanning all ${state.numPages} pages: ${qTotal} question box(es), ${ansTotal} answer(s) matched.`, 'ok');
  } catch (err) {
    setStatus('Scan error: ' + err.message, 'err');
  } finally {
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
  state.draw = { startX: x, startY: y, curX: x, curY: y, isShared: !!e.shiftKey };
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

  // Render shared picture/passage boxes in purple
  state.sharedPassages.forEach((sp, sIdx) => {
    if (Number(sp.page) !== Number(state.pageNo)) return;
    const [fx, fy, fw, fh] = sp.box;
    const div = document.createElement('div');
    div.className = 'qbox';
    div.style.cssText = `left:${fx * 100}%;top:${fy * 100}%;width:${fw * 100}%;height:${fh * 100}%;border-color:#7c3aed;background:rgba(124,58,237,.12);`;
    div.innerHTML = `<span style="background:#7c3aed">Pic (${esc(sp.range || '?')})</span>`;
    div.onpointerdown = (e) => {
      e.stopPropagation();
      const newRange = prompt('Shared picture applies to questions (e.g. 14a, 14b, 14c):', sp.range || '');
      if (newRange !== null) {
        state.sharedPassages[sIdx].range = newRange.trim();
        renderBoxes();
        syncJson();
      }
    };
    container.appendChild(div);
  });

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
    const isShared = state.draw.isShared;
    state.draw = null;
    rubber.style.display = 'none';
    if (w > 0.02 && h > 0.015) {
      if (isShared) {
        const range = (prompt('Shared picture applies to which questions? (e.g. 14a, 14b, 14c)', '') || '').trim();
        state.sharedPassages.push({ page: state.pageNo, range, box: [l, t, w, h] });
        renderBoxes();
        syncJson();
      } else {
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
          <div><label>No. (e.g. 14a)<input data-f="number" value="${esc(q.number)}" /></label></div>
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
    sharedPassages: state.sharedPassages,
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
  state.sharedPassages = [];
  state.selectedIdx = -1;
  renderBoxes();
  renderQuestions();
  syncJson();
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
}

syncJson();
