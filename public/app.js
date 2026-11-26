import { computeWordDiff } from './diff.js';

const $ = id => document.getElementById(id);
const labels = {
  queue: 'Кезекте', review: 'Тексерілуде', skipped: 'Кейінге қалды',
  approved: 'Редактор тексерді', automatic: 'Автоматты қабылданды',
};
const completed = new Set(['approved', 'automatic']);
const fields = ['title', 'category', 'text', 'notes'];
const actions = ['claim', 'skip', 'auto', 'draft', 'approve'];
const reviewer = localStorage.getItem('tuzetai-reviewer') || crypto.randomUUID();
localStorage.setItem('tuzetai-reviewer', reviewer);
let docs = [];
let selected = null;
let filter = 'all';
let pending = false;
let dirty = false;
let diffTimer;

function tell(text, error = false) {
  $('feedback').textContent = text;
  $('feedback').dataset.error = String(error);
}

async function api(path, data) {
  const options = { headers: { 'X-Reviewer': reviewer } };
  if (data !== undefined) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function errorMessage(error) {
  if (error.status === 409) return 'Кезек өзгерген. Тізімді жаңартып, қайта көріңіз.';
  if (error.status === 422) return 'Автоматты қабылдау мүмкін емес. Мәтінді қолмен тексеріңіз.';
  if (error.status === 400 || error.status === 413) return 'Деректер жарамсыз немесе көлемі шектен асып тұр.';
  return 'Әрекет орындалмады. Қайта көріңіз.';
}

function discardEdits() {
  return !dirty || window.confirm('Сақталмаған өзгерістер жоғалады. Жалғастыру керек пе?');
}

function drawQueue() {
  $('total').textContent = docs.length;
  const visible = docs.filter(doc => filter === 'all' || (filter === 'done') === completed.has(doc.status));
  $('queue').replaceChildren(...visible.map(doc => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'queue-item';
    if (doc.id === selected) button.setAttribute('aria-current', 'true');
    const title = document.createElement('strong');
    title.textContent = doc.title;
    const meta = document.createElement('small');
    meta.textContent = [doc.category, labels[doc.status]].filter(Boolean).join(' · ');
    button.append(title, meta);
    button.addEventListener('click', () => {
      if (doc.id === selected || pending || !discardEdits()) return;
      selected = doc.id;
      tell('');
      draw();
    });
    return button;
  }));
}

function drawDiff(doc, text) {
  const diff = computeWordDiff(doc.original, text, doc.proposal);
  $('before').innerHTML = diff.htmlA;
  $('after').innerHTML = diff.htmlB;
  $('removed').textContent = diff.removedCount;
  $('ai-added').textContent = diff.aiAddedCount;
  $('user-added').textContent = diff.userAddedCount;
}

function sourceLink(label, href) {
  if (!href) return;
  const url = new URL(href);
  if (url.protocol !== 'https:') return;
  const link = document.createElement('a');
  link.textContent = label;
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  $('source').append(link);
}

function draw() {
  clearTimeout(diffTimer);
  dirty = false;
  drawQueue();
  const doc = docs.find(item => item.id === selected);
  $('document').hidden = !doc;
  $('empty').hidden = Boolean(doc);
  if (!doc) return;

  $('title').textContent = doc.title;
  $('category').textContent = doc.category;
  $('state').textContent = labels[doc.status];
  $('source').replaceChildren();
  sourceLink('Qazcorpora', doc.provenance.corpus);
  sourceLink('Ресми дереккөз', doc.provenance.source);
  if (doc.provenance.kind === 'official_excerpt') $('source').append('OCR қателері демо үшін енгізілді');
  if (doc.provenance.kind === 'synthetic') $('source').append('Синтетикалық мысал');
  const editing = doc.mine && !completed.has(doc.status);
  $('editor').hidden = !editing;
  $('claim').hidden = editing || doc.claimed || completed.has(doc.status);
  for (const action of actions.slice(1)) $(action).hidden = !editing;
  for (const field of fields) $('edit-' + field).value = doc[field];
  drawDiff(doc, doc.text);
}

async function load() {
  docs = await api('/api/documents');
  if (!docs.some(doc => doc.id === selected)) selected = docs[0]?.id;
  draw();
}

function lock(value) {
  pending = value;
  for (const action of actions) $(action).disabled = value;
  for (const field of fields) $('edit-' + field).disabled = value;
}

const messages = {
  claim: 'Құжат тексеруге алынды.', draft: 'Нобай сақталды.',
  approve: 'Тексеру аяқталды.', skip: 'Құжат кейінге қалдырылды.', auto: 'Ұсыныс автоматты қабылданды.',
};

async function act(action) {
  const doc = docs.find(item => item.id === selected);
  if (pending || !doc) return;
  if (action === 'auto' && dirty) {
    tell('Сақталмаған өзгерістер бар. Тексеруді қолмен аяқтаңыз.', true);
    return;
  }
  if (action === 'skip' && !discardEdits()) return;
  const payload = { version: doc.version };
  if (action === 'draft' || action === 'approve') {
    for (const field of fields) payload[field] = $('edit-' + field).value;
  }
  lock(true);
  try {
    const latest = await api(`/api/documents/${doc.id}/${action}`, payload);
    docs = docs.map(item => item.id === latest.id ? latest : item);
    draw();
    tell(messages[action]);
    if (action === 'claim') $('edit-text').focus();
  } catch (error) {
    tell(errorMessage(error), true);
  } finally {
    lock(false);
  }
}

for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    for (const item of document.querySelectorAll('[data-filter]')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
    drawQueue();
  });
}
for (const id of actions) $(id).addEventListener('click', () => act(id));
for (const field of fields) $('edit-' + field).addEventListener('input', () => { dirty = true; });
$('edit-text').addEventListener('input', () => {
  clearTimeout(diffTimer);
  diffTimer = setTimeout(() => {
    const doc = docs.find(item => item.id === selected);
    if (doc) drawDiff(doc, $('edit-text').value);
  }, 170);
});
$('refresh').addEventListener('click', () => {
  if (!pending && discardEdits()) load().then(() => tell('Тізім жаңартылды.')).catch(error => tell(errorMessage(error), true));
});
$('import').addEventListener('click', () => {
  if (!pending && discardEdits()) $('file').click();
});
$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  if (!file) return;
  lock(true);
  try {
    if (file.size > 1_000_000) throw new Error('File too large');
    const input = JSON.parse(await file.text());
    const result = await api('/api/import', { documents: Array.isArray(input) ? input : input.documents });
    await load();
    tell(`Импортталды: ${result.count}.`);
  } catch (error) {
    tell(error.status ? errorMessage(error) : 'JSON файлын оқу мүмкін емес.', true);
  } finally {
    $('file').value = '';
    lock(false);
  }
});
load().catch(error => tell(errorMessage(error), true));
