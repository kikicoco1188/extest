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
  drag: null
};

['apiKey', 'model', 'topicsList'].forEach((id) => {
  const saved = localStorage.getItem('exam_pwa_' + id);
  if (saved !== null) $('#' + id).value = saved;
  $('#' + id).addEventListener('input', () => {
    localStorage.setItem('exam_pwa_' + id, $('#' + id).value);
    syncJson();
  });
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

async function pageToBase64Jpeg(num) {
  const page = await state.pdf.getPage(num);
  const vp = page.getViewport({ scale: 1.5 });
  const off = document.createElement('canvas');
  off.width = Math.round(vp.width);
  off.height = Math.round(vp.height);
  await page.render({ canvasContext: off.getContext('2d'), viewport: vp }).promise;
  const dataUrl = off.toDataURL('image/jpeg', 0.85);
  return dataUrl.split(',')[1];
}

function buildPayload(base64Jpeg, pageNum) {
  const allowedTopics = $('#topicsList').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const level = $('#pLevel').value.trim() || 'P6';
  const subject = $('#pSubject').value.trim() || 'Maths';

  const prompt = [
    `Extract all exam questions on page ${pageNum} of this ${level} ${subject} exam paper.`,
    `Return ONLY valid JSON (no markdown fences) matching this exact schema:`,
    `{`,
    `  "page_kind": "q" | "a" | "x",`,
    `  "questions": [`,
    `    {`,
    `      "number": "1",`,
    `      "type": "mcq" | "number" | "text" | "truefalse" | "multiblank" | "equation" | "open",`,
    `      "topic": "${allowedTopics[0] || level + ': Topic'}",`,
    `      "difficulty": "easy" | "medium" | "hard",`,
    `      "marks": 1,`,
    `      "text": "Full question text",`,
    `      "options": ["opt 1", "opt 2", "opt 3", "opt 4"],`,
    `      "answer": 1,`,
    `      "answerText": "",`,
    `      "explanation": "Concise worked solution",`,
    `      "page": ${pageNum},`,
    `      "box": [0.04, 0.10, 0.92, 0.20]`,
    `    }`,
    `  ]`,
    `}`,
    `Rules for box: [fx, fy, fw, fh] where each value is normalized between 0.0 and 1.0 relative to page width and height (fx=left/W, fy=top/H, fw=width/W, fh=height/H), covering the full question including diagrams and options.`,
    `Rules for answer: mcq uses 1..4; number uses a number without units; truefalse uses true/false; multiblank uses an array of strings with blanks as ____ in text; equation uses string like "3 + 5 = 8".`,
    allowedTopics.length
      ? `Choose topic strictly from this list if applicable:\n${allowedTopics.join('\n')}`
      : ''
  ].join('\n');

  return {
    contents: [
      {
        parts: [
          { text: prompt },
          { inlineData: { mimeType: 'image/jpeg', data: base64Jpeg } }
        ]
      }
    ],
    generationConfig: {
      responseMimeType: 'application/json'
    }
  };
}

async function extractSinglePage(pageNum) {
  const apiKey = $('#apiKey').value.trim();
  const model = $('#model').value.trim() || 'gemini-3.8-flash';
  if (!apiKey) throw new Error('Enter your Gemini API key first.');
  if (!state.pdf) throw new Error('Select a PDF first.');

  const b64 = await pageToBase64Jpeg(pageNum);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildPayload(b64, pageNum))
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`API ${res.status}: ${txt.slice(0, 200)}`);
  }
  const data = await res.json();
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const parsed = JSON.parse(raw.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, ''));

  if (parsed.page_kind) {
    state.pageKinds[String(pageNum)] = parsed.page_kind;
    if (pageNum === state.pageNo) $('#pageKind').value = parsed.page_kind;
  }

  state.questions = state.questions.filter((q) => Number(q.page) !== Number(pageNum));

  const items = Array.isArray(parsed.questions) ? parsed.questions : [];
  items.forEach((it, idx) => {
    const box = Array.isArray(it.box) && it.box.length === 4
      ? it.box.map(clamp01)
      : [0.05, Math.min(0.8, 0.08 + idx * 0.18), 0.9, 0.16];
    state.questions.push({
      number: String(it.number ?? state.questions.length + 1),
      type: it.type || 'mcq',
      topic: it.topic || '',
      difficulty: it.difficulty || 'medium',
      marks: Number(it.marks) || 1,
      text: it.text || '',
      options: Array.isArray(it.options) ? it.options : [],
      answer: it.answer ?? 1,
      answerText: it.answerText || '',
      explanation: it.explanation || '',
      page: pageNum,
      box
    });
  });
}

$('#extractPage').onclick = async () => {
  const btn = $('#extractPage');
  btn.disabled = true;
  try {
    setStatus(`Extracting page ${state.pageNo}…`);
    await extractSinglePage(state.pageNo);
    renderBoxes();
    renderQuestions();
    syncJson();
    setStatus(`Page ${state.pageNo} extracted.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('#extractAll').onclick = async () => {
  const btn = $('#extractAll');
  btn.disabled = true;
  try {
    for (let p = 1; p <= state.numPages; p++) {
      setStatus(`Extracting page ${p} of ${state.numPages}…`);
      await extractSinglePage(p);
      renderQuestions();
      syncJson();
    }
    await renderPage(state.pageNo);
    setStatus(`Completed all ${state.numPages} pages.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

$('#addManualBox').onclick = () => {
  if (!state.pdf) return;
  state.questions.push({
    number: String(state.questions.length + 1),
    type: 'mcq',
    topic: '',
    difficulty: 'medium',
    marks: 1,
    text: '',
    options: [],
    answer: 1,
    answerText: '',
    explanation: '',
    page: state.pageNo,
    box: [0.05, 0.1, 0.9, 0.2]
  });
  state.selectedIdx = state.questions.length - 1;
  renderBoxes();
  renderQuestions();
  syncJson();
};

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

function renderQuestions() {
  const list = $('#qList');
  $('#qCount').textContent = state.questions.length;
  if (!state.questions.length) {
    list.innerHTML = '<p class="hint">No questions extracted yet.</p>';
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
          <div><label>Topic<input data-f="topic" value="${esc(q.topic)}" /></label></div>
          <div><label>Difficulty
            <select data-f="difficulty">
              ${['easy','medium','hard'].map((d) => `<option value="${d}" ${q.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </label></div>
          <div><label>Answer<input data-f="answer" value="${esc(Array.isArray(q.answer) ? q.answer.join(', ') : String(q.answer))}" /></label></div>
        </div>
        <div style="margin-top:8px">
          <label>Question Text<textarea data-f="text" rows="2">${esc(q.text)}</textarea></label>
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
      inp.oninput = () => {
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
