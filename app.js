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
  draw: null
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

// Local PDF text-layer question detector (no API key needed)
async function detectQuestionsOnPage(pageNum) {
  const page = await state.pdf.getPage(pageNum);
  const vp = page.getViewport({ scale: 1.0 });
  const W = vp.width;
  const H = vp.height;
  const tc = await page.getTextContent();

  const items = tc.items
    .filter((it) => it.str && it.str.trim())
    .map((it) => {
      const x = it.transform[4];
      const yTop = H - it.transform[5];
      return { str: it.str.trim(), x, yTop, w: it.width || 10 };
    });

  const fullText = items.map((i) => i.str).join(' ');
  if (/answer\s*key|answers\s*to|marking\s*scheme/i.test(fullText) && items.length < 180) {
    state.pageKinds[String(pageNum)] = 'a';
    if (pageNum === state.pageNo) $('#pageKind').value = 'a';
    return 0;
  }

  // Group text items into horizontal lines by yTop
  items.sort((a, b) => a.yTop - b.yTop || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.yTop - it.yTop) < 7) {
      last.parts.push(it);
    } else {
      lines.push({ yTop: it.yTop, parts: [it] });
    }
  }

  // Find question starts near left margin
  const starts = [];
  for (const ln of lines) {
    ln.parts.sort((a, b) => a.x - b.x);
    const first = ln.parts[0];
    if (!first || first.x > W * 0.22) continue;
    const joined = ln.parts.map((p) => p.str).join(' ');
    const m = joined.match(/^(?:Q\s*)?(\d{1,2})\s*[.):](?:\s|$)/i);
    if (m) {
      const qNum = m[1];
      if (!starts.length || starts[starts.length - 1].num !== qNum) {
        starts.push({ num: qNum, yTop: ln.yTop });
      }
    }
  }

  state.questions = state.questions.filter((q) => Number(q.page) !== Number(pageNum));
  if (!starts.length) return 0;

  starts.forEach((st, idx) => {
    const topPx = Math.max(0, st.yTop - 14);
    const nextY = idx + 1 < starts.length ? starts[idx + 1].yTop - 10 : H * 0.93;
    const botPx = Math.min(H * 0.96, Math.max(topPx + 45, nextY));

    const sliceText = lines
      .filter((ln) => ln.yTop >= st.yTop - 2 && ln.yTop < nextY)
      .map((ln) => ln.parts.map((p) => p.str).join(' '))
      .join(' ')
      .replace(/^(?:Q\s*)?\d{1,2}\s*[.):]\s*/i, '')
      .trim();

    const hasOptions = /\(\s*1\s*\).*\(\s*2\s*\)/.test(sliceText);

    state.questions.push({
      number: st.num,
      type: hasOptions ? 'mcq' : 'number',
      topic: guessTopicFromText(sliceText),
      difficulty: 'medium',
      marks: hasOptions ? 1 : 2,
      text: sliceText,
      options: hasOptions ? ['Option 1', 'Option 2', 'Option 3', 'Option 4'] : [],
      answer: hasOptions ? 1 : 0,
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

  return starts.length;
}

$('#autoDetectPage').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  try {
    setStatus(`Scanning page ${state.pageNo}…`);
    const count = await detectQuestionsOnPage(state.pageNo);
    renderBoxes();
    renderQuestions();
    syncJson();
    setStatus(
      count
        ? `Found ${count} question box(es) on page ${state.pageNo}. Drag to adjust if needed.`
        : `No text-layer question numbers detected on page ${state.pageNo} (might be scanned image—draw boxes manually by dragging on the page).`,
      count ? 'ok' : ''
    );
  } catch (err) {
    setStatus(err.message, 'err');
  }
};

$('#autoDetectAll').onclick = async () => {
  if (!state.pdf) return setStatus('Select a PDF first.', 'err');
  try {
    let total = 0;
    for (let p = 1; p <= state.numPages; p++) {
      if ((state.pageKinds[String(p)] || 'q') !== 'q') continue;
      setStatus(`Scanning page ${p} of ${state.numPages}…`);
      total += await detectQuestionsOnPage(p);
    }
    await renderPage(state.pageNo);
    renderQuestions();
    syncJson();
    setStatus(`Done. Found ${total} question box(es) across PDF.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  }
};

// Draw new box by dragging on empty page canvas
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
    if (w > 0.03 && h > 0.02) {
      state.questions.push({
        number: String(state.questions.length + 1),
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
    list.innerHTML = '<p class="hint">Click "Auto-Detect Boxes on Page" or drag a box on the PDF page above.</p>';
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
