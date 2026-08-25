/* =========================================================
   Pipeline — AI CRM Assistant
   Grounded NLU engine + chat UI
   ========================================================= */

const RAW = CRM_DATA; // loaded from data.js (see /data.js)
const STATE = {
  customers: RAW.customers,
  deals: RAW.deals,
  notes: RAW.notes,
  salespersons: RAW.salespersons,
  lastCustomerId: null,   // conversation memory for "this lead"
  lastDealId: null
};

/* ---------------- indices for fast, grounded lookups ---------------- */
const custById = new Map(STATE.customers.map(c => [c.id, c]));
const dealById = new Map(STATE.deals.map(d => [d.id, d]));
const dealsByCust = new Map();
STATE.deals.forEach(d => {
  if (!dealsByCust.has(d.customer_id)) dealsByCust.set(d.customer_id, []);
  dealsByCust.get(d.customer_id).push(d);
});
const notesByCust = new Map();
STATE.notes.forEach(n => {
  if (!notesByCust.has(n.customer_id)) notesByCust.set(n.customer_id, []);
  notesByCust.get(n.customer_id).push(n);
});
const nameIndex = new Map(); // lowercase full name -> [customer,...]
STATE.customers.forEach(c => {
  const key = c.name.toLowerCase();
  if (!nameIndex.has(key)) nameIndex.set(key, []);
  nameIndex.get(key).push(c);
});

/* ---------------- utility helpers ---------------- */
function fmtMoney(n){ return '$' + n.toLocaleString('en-US'); }
function daysBetween(dateStr){
  const d = new Date(dateStr + 'T00:00:00');
  const now = new Date('2026-08-25T00:00:00');
  return Math.round((now - d) / 86400000);
}
function statusEmoji(s){ return {New:'🆕', Contacted:'📞', Won:'✅', Lost:'❌'}[s] || '•'; }
function tag(s){ return `<span class="tag ${s}">${statusEmoji(s)} ${s}</span>`; }
function esc(s){ return String(s).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }

/* ---------------- entity extraction ---------------- */
function findCustomerIdInText(text){
  const m = text.match(/CUST\d{4,6}/i);
  return m ? m[0].toUpperCase() : null;
}
function findDealIdInText(text){
  const m = text.match(/DEAL\d{4,6}/i);
  return m ? m[0].toUpperCase() : null;
}

// scan n-grams (4,3,2 words) of the raw text against the name index
function findCustomerMatchesByName(text){
  const cleaned = text.replace(/[’']s\b/gi, '').replace(/[.,!?:;]/g, ' ');
  const words = cleaned.split(/\s+/).filter(Boolean);
  const candidates = [];
  for (let n = 4; n >= 2; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const phrase = words.slice(i, i + n).join(' ').toLowerCase();
      if (nameIndex.has(phrase)) candidates.push(...nameIndex.get(phrase));
    }
  }
  if (candidates.length) {
    const seen = new Set();
    return candidates.filter(c => !seen.has(c.id) && seen.add(c.id));
  }
  // fallback: single-word first-name-only fuzzy contains (looser match)
  const loose = [];
  for (const w of words) {
    if (w.length < 3) continue;
    const wl = w.toLowerCase();
    for (const c of STATE.customers) {
      if (c.name.toLowerCase().startsWith(wl + ' ') || c.name.toLowerCase() === wl) {
        loose.push(c);
      }
    }
    if (loose.length) break;
  }
  const seen = new Set();
  return loose.filter(c => !seen.has(c.id) && seen.add(c.id));
}

function findSalespersonInText(text){
  const low = text.toLowerCase();
  let best = null;
  for (const sp of STATE.salespersons) {
    if (low.includes(sp.toLowerCase())) return sp;
  }
  // try first-name only
  for (const sp of STATE.salespersons) {
    const first = sp.split(' ')[0].toLowerCase();
    if (low.includes(first)) { best = sp; }
  }
  return best;
}

function extractAmount(text){
  const m = text.match(/\$?\s?([\d,]+(?:\.\d+)?)\s?(k|000)?/i);
  // more targeted: look for "over $X" / "above X" patterns first
  const m2 = text.match(/(?:over|above|more than|greater than)\s*\$?\s?([\d,]+)/i);
  if (m2) return parseFloat(m2[1].replace(/,/g, ''));
  const m3 = text.match(/\$\s?([\d,]+)/);
  if (m3) return parseFloat(m3[1].replace(/,/g, ''));
  return null;
}

function extractDays(text){
  const wk = text.match(/(\d+)\s*week/i);
  if (wk) return parseInt(wk[1]) * 7;
  const dy = text.match(/(\d+)\s*day/i);
  if (dy) return parseInt(dy[1]);
  if (/two weeks|2 weeks/i.test(text)) return 14;
  return null;
}

function extractStatus(text){
  const m = text.match(/\b(new|contacted|won|lost)\b/i);
  if (!m) return null;
  const s = m[1].toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ---------------- disambiguation helper ---------------- */
function resolveCustomer(text){
  const idHit = findCustomerIdInText(text);
  if (idHit) {
    const c = custById.get(idHit);
    return c ? { status: 'found', customer: c } : { status: 'notfound', query: idHit };
  }
  const matches = findCustomerMatchesByName(text);
  if (matches.length === 0) return { status: 'notfound' };
  if (matches.length === 1) return { status: 'found', customer: matches[0] };
  return { status: 'ambiguous', matches };
}

function ambiguousReply(matches){
  const top = matches.slice(0, 6);
  let html = `⚠️ I found <b>${matches.length}</b> customers that match — I won't guess which one to avoid touching the wrong record. Please tell me the exact ID:\n\n`;
  html += '<table><tr><th>ID</th><th>Name</th><th>Company</th><th>City</th></tr>';
  top.forEach(c => { html += `<tr><td>${c.id}</td><td>${esc(c.name)}</td><td>${esc(c.company)}</td><td>${esc(c.city)}</td></tr>`; });
  html += '</table>';
  if (matches.length > top.length) html += `<br><span style="color:var(--text-dim)">…and ${matches.length - top.length} more.</span>`;
  return html;
}

function notFoundReply(label){
  return `🤔 I couldn't find ${label || 'that customer'} in the CRM. I won't make up data — could you double-check the spelling, or give me the customer ID (e.g. CUST00123)?`;
}

/* ---------------- grounded CRM tool functions ---------------- */
function toolCountByStatus(status){
  const list = STATE.deals.filter(d => d.status === status);
  return { count: list.length, list };
}

function toolFilterDeals({minAmount, staleDays}){
  return STATE.deals.filter(d => {
    if (minAmount != null && !(d.amount > minAmount)) return false;
    if (staleDays != null && !(daysBetween(d.last_updated) >= staleDays)) return false;
    return true;
  });
}

function toolHistory(customerId){
  const c = custById.get(customerId);
  const deals = dealsByCust.get(customerId) || [];
  const notes = (notesByCust.get(customerId) || []).slice().sort((a,b)=>a.date.localeCompare(b.date));
  return { customer: c, deals, notes };
}

function toolUpdateDealStatus(customerId, newStatus){
  const deals = dealsByCust.get(customerId) || [];
  if (!deals.length) return { ok:false, reason:'no-deal' };
  const deal = deals[0]; // one active deal per customer in this dataset
  const prev = deal.status;
  deal.status = newStatus;
  deal.last_updated = '2026-08-25';
  STATE.lastCustomerId = customerId;
  STATE.lastDealId = deal.id;
  return { ok:true, deal, prev };
}

function toolAddNote(customerId, text){
  const note = {
    id: 'NOTE' + String(STATE.notes.length + 1).padStart(5,'0'),
    customer_id: customerId,
    deal_id: (dealsByCust.get(customerId)||[{id:null}])[0].id,
    text, date: '2026-08-25', author: 'You'
  };
  STATE.notes.push(note);
  if (!notesByCust.has(customerId)) notesByCust.set(customerId, []);
  notesByCust.get(customerId).push(note);
  STATE.lastCustomerId = customerId;
  return note;
}

function toolAssignLead(customerId, salesperson){
  const deals = dealsByCust.get(customerId) || [];
  if (!deals.length) return { ok:false };
  const deal = deals[0];
  const prev = deal.assigned_to;
  deal.assigned_to = salesperson;
  STATE.lastCustomerId = customerId;
  STATE.lastDealId = deal.id;
  return { ok:true, deal, prev };
}

function toolColdDeals(){
  return STATE.deals.filter(d => d.status === 'Contacted' && daysBetween(d.last_updated) >= 14)
    .sort((a,b)=> daysBetween(b.last_updated) - daysBetween(a.last_updated));
}

function toolSuggestAction(deal){
  const age = daysBetween(deal.last_updated);
  if (deal.status === 'New') return `Reach out with an intro call/email — this lead hasn't been contacted yet.`;
  if (deal.status === 'Contacted' && age >= 21) return `⚠️ Cold for ${age} days — try a re-engagement call, or offer a limited-time incentive before deprioritizing.`;
  if (deal.status === 'Contacted' && age >= 14) return `Follow up soon — no activity in ${age} days. A short check-in call is recommended.`;
  if (deal.status === 'Contacted') return `Recently contacted (${age}d ago) — send the proposal/pricing to keep momentum.`;
  if (deal.status === 'Won') return `Deal won 🎉 — good time for an onboarding call and to ask for a referral.`;
  if (deal.status === 'Lost') return `Deal lost — log the reason and revisit in 3–6 months if circumstances may change.`;
  return `Review deal details and plan next touchpoint.`;
}

/* ---------------- render helpers for responses ---------------- */
function dealRow(d){
  return `<tr><td>${d.id}</td><td>${esc(d.customer_name)}</td><td>${fmtMoney(d.amount)}</td><td>${tag(d.status)}</td><td>${d.last_updated} (${daysBetween(d.last_updated)}d ago)</td><td>${esc(d.assigned_to)}</td></tr>`;
}
function dealsTable(list, limit=15){
  if (!list.length) return '<i>No matching deals found.</i>';
  let html = '<table><tr><th>Deal</th><th>Customer</th><th>Amount</th><th>Status</th><th>Last updated</th><th>Owner</th></tr>';
  list.slice(0, limit).forEach(d => html += dealRow(d));
  html += '</table>';
  if (list.length > limit) html += `<br><span style="color:var(--text-dim)">…and ${list.length - limit} more (${list.length} total).</span>`;
  return html;
}

/* ---------------- intent parsing & handling ---------------- */
function handleMessage(raw){
  const text = raw.trim();
  const low = text.toLowerCase();

  /* ---- ACTION: move/update deal status ---- */
  if (/(move|update|set|mark|change)\b.*\b(deal|lead)?\s*(to|as)?\s*(new|contacted|won|lost)\b/i.test(text) ||
      /\b(won|lost)\b.*(deal|it)?$/i.test(text) && /(move|mark|set|update|change)/i.test(text)) {
    const status = extractStatus(text);
    if (!status) return `I can move a deal to <b>New / Contacted / Won / Lost</b> — which status did you mean?`;
    const res = resolveCustomer(text);
    if (res.status === 'notfound') return notFoundReply();
    if (res.status === 'ambiguous') return ambiguousReply(res.matches);
    const r = toolUpdateDealStatus(res.customer.id, status);
    if (!r.ok) return `${esc(res.customer.name)} (${res.customer.id}) doesn't have an active deal to update.`;
    return `✅ Done! <b>${esc(res.customer.name)}</b>'s deal <b>${r.deal.id}</b> moved from ${tag(r.prev)} → ${tag(status)}.`;
  }

  /* ---- ACTION: add note ---- */
  if (/add (a )?note/i.test(text)) {
    const res = resolveCustomer(text);
    if (res.status === 'notfound') return notFoundReply();
    if (res.status === 'ambiguous') return ambiguousReply(res.matches);
    let noteText = text;
    const colonIdx = text.indexOf(':');
    if (colonIdx > -1) noteText = text.slice(colonIdx + 1).trim();
    else {
      const m = text.match(/add (?:a )?note (?:to|for) [\w\s]+?\s(?:that|saying|:)?\s*(.+)/i);
      noteText = m ? m[1].trim() : text.replace(/add (a )?note (to|for)?/i, '').trim();
    }
    if (!noteText) return `What should the note say? e.g. "Add a note to Priya Raj: follow up next Monday"`;
    const note = toolAddNote(res.customer.id, noteText);
    return `📝 Note added to <b>${esc(res.customer.name)}</b> (${res.customer.id}):\n"${esc(noteText)}"`;
  }

  /* ---- ACTION: assign lead ---- */
  if (/assign/i.test(text)) {
    let custId = null;
    if (/this (lead|deal|customer)/i.test(text) && STATE.lastCustomerId) {
      custId = STATE.lastCustomerId;
    }
    let customer = custId ? custById.get(custId) : null;
    if (!customer) {
      const res = resolveCustomer(text);
      if (res.status === 'notfound') return notFoundReply();
      if (res.status === 'ambiguous') return ambiguousReply(res.matches);
      customer = res.customer;
    }
    const sp = findSalespersonInText(text);
    if (!sp) return `Who should I assign this to? Our team: ${STATE.salespersons.join(', ')}.`;
    const r = toolAssignLead(customer.id, sp);
    if (!r.ok) return `${esc(customer.name)} doesn't have an active deal to assign.`;
    return `👤 Assigned! <b>${esc(customer.name)}</b>'s deal <b>${r.deal.id}</b> is now owned by <b>${esc(sp)}</b> (was ${esc(r.prev)}).`;
  }

  /* ---- Q&A: count by status ---- */
  if (/how many/i.test(text) && /(lead|deal)/i.test(text)) {
    const status = extractStatus(text);
    if (status) {
      const { count } = toolCountByStatus(status);
      return `📊 There ${count===1?'is':'are'} <b>${count}</b> ${status === 'New' ? 'lead' : 'deal'}${count===1?'':'s'} currently in ${tag(status)} status.`;
    }
  }

  /* ---- Q&A: filter deals by amount + staleness ---- */
  if (/(deal|lead)s?\b.*\b(worth|over|above|more than)\b/i.test(text) || (extractAmount(text) && /(deal|lead)/i.test(text))) {
    const minAmount = extractAmount(text);
    const staleDays = extractDays(text);
    const list = toolFilterDeals({minAmount, staleDays});
    let label = 'Deals';
    if (minAmount) label += ` worth over ${fmtMoney(minAmount)}`;
    if (staleDays) label += ` not updated in ${staleDays >= 7 && staleDays % 7 === 0 ? (staleDays/7 + ' week' + (staleDays/7>1?'s':'')) : staleDays + ' days'}`;
    return `🔎 ${label}:<br><br>${dealsTable(list)}`;
  }

  /* ---- Q&A: cold / at-risk deals (bonus) ---- */
  if (/(cold|at risk|going cold|stale)/i.test(text)) {
    const list = toolColdDeals();
    return `❄️ Deals at risk of going cold (Contacted, 14+ days no activity):<br><br>${dealsTable(list)}`;
  }

  /* ---- Q&A: suggest next best action (bonus) ---- */
  if (/(next best action|suggest|what should i do|next step)/i.test(text)) {
    const res = resolveCustomer(text);
    if (res.status === 'notfound') return notFoundReply();
    if (res.status === 'ambiguous') return ambiguousReply(res.matches);
    const deals = dealsByCust.get(res.customer.id) || [];
    if (!deals.length) return `${esc(res.customer.name)} has no active deal to advise on.`;
    STATE.lastCustomerId = res.customer.id;
    return `💡 Next best action for <b>${esc(res.customer.name)}</b> (${deals[0].id}, ${tag(deals[0].status)}):<br>${toolSuggestAction(deals[0])}`;
  }

  /* ---- Q&A: summarize history ---- */
  if (/(summar|conversation history|history with|notes for)/i.test(text)) {
    const res = resolveCustomer(text);
    if (res.status === 'notfound') return notFoundReply();
    if (res.status === 'ambiguous') return ambiguousReply(res.matches);
    const { customer, deals, notes } = toolHistory(res.customer.id);
    STATE.lastCustomerId = customer.id;
    let html = `🧾 Summary for <b>${esc(customer.name)}</b> (${customer.id}, ${esc(customer.company)}, ${esc(customer.city)}):<br><br>`;
    if (deals.length) html += `Deal ${deals[0].id}: ${fmtMoney(deals[0].amount)} · ${tag(deals[0].status)} · owned by ${esc(deals[0].assigned_to)} · last updated ${deals[0].last_updated}<br><br>`;
    if (!notes.length) {
      html += `<i>No notes/conversation history logged yet for this customer.</i>`;
    } else {
      html += `<b>${notes.length} note${notes.length>1?'s':''} on file:</b><ul style="margin:6px 0 0;padding-left:18px;">`;
      notes.forEach(n => html += `<li>${n.date} — ${esc(n.text)} <span style="color:var(--text-dim)">(${esc(n.author)})</span></li>`);
      html += '</ul>';
    }
    return html;
  }

  /* ---- fallback: plain customer lookup ---- */
  const res = resolveCustomer(text);
  if (res.status === 'found') {
    const { customer, deals, notes } = toolHistory(res.customer.id);
    STATE.lastCustomerId = customer.id;
    let html = `👤 <b>${esc(customer.name)}</b> (${customer.id})<br>${esc(customer.company)} · ${esc(customer.city)}<br>${esc(customer.email)} · ${esc(customer.phone)}<br><br>`;
    if (deals.length) html += `Deal ${deals[0].id}: ${fmtMoney(deals[0].amount)} · ${tag(deals[0].status)} · owned by ${esc(deals[0].assigned_to)}<br>`;
    html += `${notes.length} note${notes.length===1?'':'s'} on file.`;
    return html;
  }
  if (res.status === 'ambiguous') return ambiguousReply(res.matches);

  // if the message looks like it's referring to a person/ID that just isn't in our data, say so clearly
  const looksLikeNameOrId = /([A-Z][a-z]+\s+){1,3}[A-Z][a-z]+/.test(text) || /CUST\d+|DEAL\d+/i.test(text);
  if (looksLikeNameOrId) return notFoundReply();

  return `🙋 I didn't quite catch that. I can answer questions like <i>"How many leads are in Contacted status?"</i> or take actions like <i>"Move Priya Raj's deal to Won"</i>. Try one of the suggestions below the chat!`;
}

/* =========================================================
   UI wiring
   ========================================================= */
const messagesEl = document.getElementById('messages');
const inputEl = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');

function addMessage(role, html){
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + role;
  wrap.innerHTML = `<div class="avatar">${role === 'user' ? '🙂' : '🌼'}</div><div class="bubble">${html}</div>`;
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return wrap;
}

function showTyping(){
  const wrap = document.createElement('div');
  wrap.className = 'msg bot';
  wrap.id = 'typingIndicator';
  wrap.innerHTML = `<div class="avatar">🌼</div><div class="bubble"><div class="typing"><span></span><span></span><span></span></div></div>`;
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}
function hideTyping(){
  const el = document.getElementById('typingIndicator');
  if (el) el.remove();
}

function sendMessage(text){
  if (!text || !text.trim()) return;
  addMessage('user', esc(text));
  inputEl.value = '';
  showTyping();
  setTimeout(() => {
    let reply;
    try { reply = handleMessage(text); }
    catch(e){ reply = `⚠️ Something went wrong processing that: ${esc(e.message)}`; }
    hideTyping();
    addMessage('bot', reply);
    refreshStats();
  }, 480 + Math.random()*420);
}

sendBtn.addEventListener('click', () => sendMessage(inputEl.value));
inputEl.addEventListener('keydown', e => { if (e.key === 'Enter') sendMessage(inputEl.value); });

/* ---- quick chips & sidebar examples ---- */
const EXAMPLES = [
  "How many leads are currently in Contacted status?",
  "Show me all deals worth over $10000 that haven't been updated in 2 weeks",
  "Which deals are at risk of going cold?",
  "Suggest the next best action for CUST00001",
];
const QUICK_CHIPS = [
  "🆕 New leads count",
  "❄️ Deals at risk",
  "💰 Deals over $20,000",
  "🏆 Won deals this month",
];
function wireExampleClicks(){
  document.getElementById('exampleList').innerHTML = EXAMPLES.map(e => `<div class="example-item">${esc(e)}</div>`).join('');
  document.querySelectorAll('.example-item').forEach((el, i) => el.addEventListener('click', () => sendMessage(EXAMPLES[i])));

  const quickMap = {
    "🆕 New leads count": "How many leads are currently in New status?",
    "❄️ Deals at risk": "Which deals are at risk of going cold?",
    "💰 Deals over $20,000": "Show me all deals worth over $20000",
    "🏆 Won deals this month": "How many deals are in Won status?"
  };
  document.getElementById('quickRow').innerHTML = QUICK_CHIPS.map(c => `<div class="chip">${c}</div>`).join('');
  document.querySelectorAll('.chip').forEach(el => el.addEventListener('click', () => sendMessage(quickMap[el.textContent])));
}

/* ---- stats ---- */
function refreshStats(){
  const counts = { New:0, Contacted:0, Won:0, Lost:0 };
  STATE.deals.forEach(d => counts[d.status]++);
  const total = STATE.deals.length;
  const colors = { New:'var(--sky)', Contacted:'var(--marigold)', Won:'var(--emerald)', Lost:'var(--coral)' };

  document.getElementById('statStrip').innerHTML = `
    <div class="stat-pill"><span class="dot" style="background:var(--sky)"></span>New <b>${counts.New}</b></div>
    <div class="stat-pill"><span class="dot" style="background:var(--marigold)"></span>Contacted <b>${counts.Contacted}</b></div>
    <div class="stat-pill"><span class="dot" style="background:var(--emerald)"></span>Won <b>${counts.Won}</b></div>
    <div class="stat-pill"><span class="dot" style="background:var(--coral)"></span>Lost <b>${counts.Lost}</b></div>
  `;

  document.getElementById('pipelineBreakdown').innerHTML = Object.entries(counts).map(([k,v]) =>
    `<div class="status-row"><span class="lbl"><span class="dot" style="background:${colors[k]}"></span>${k}</span><span>${v} <span style="color:var(--text-dim)">(${((v/total)*100).toFixed(1)}%)</span></span></div>`
  ).join('');

  document.getElementById('pipelineBar').innerHTML = Object.entries(counts).map(([k,v]) =>
    `<div class="bar-seg" style="width:${(v/total)*100}%;background:${colors[k]}"></div>`
  ).join('');
}

/* ---- ambient animated background orbs (image-like blurred blobs) ---- */
function spawnOrbs(){
  const container = document.getElementById('bgOrbs');
  const palette = ['var(--marigold)','var(--coral)','var(--sky)','#7A6CFF','var(--emerald)'];
  for (let i = 0; i < 7; i++) {
    const o = document.createElement('div');
    o.className = 'bg-orb';
    const size = 180 + Math.random()*260;
    o.style.width = size + 'px';
    o.style.height = size + 'px';
    o.style.left = (Math.random()*100) + 'vw';
    o.style.top = (Math.random()*100) + 'vh';
    o.style.background = palette[i % palette.length];
    o.style.animationDuration = (18 + Math.random()*16) + 's';
    o.style.animationDelay = (Math.random()*-20) + 's';
    container.appendChild(o);
  }
}

/* ---- ambient marigold petals ---- */
function spawnPetals(){
  const container = document.getElementById('petals');
  const colors = ['#FFB238','#FF8A3D','#FFD166','#FF5D6C'];
  for (let i = 0; i < 22; i++) {
    const p = document.createElement('div');
    p.className = 'petal';
    const size = 6 + Math.random()*10;
    p.style.width = size + 'px';
    p.style.height = size + 'px';
    p.style.left = (Math.random()*100) + 'vw';
    p.style.background = colors[Math.floor(Math.random()*colors.length)];
    p.style.setProperty('--drift-x', (Math.random()*140-70) + 'px');
    p.style.animationDuration = (14 + Math.random()*14) + 's';
    p.style.animationDelay = (Math.random()*-20) + 's';
    container.appendChild(p);
  }
}

/* ---- boot ---- */
function boot(){
  spawnOrbs();
  spawnPetals();
  wireExampleClicks();
  refreshStats();
  addMessage('bot', `Hi there! 👋 I'm <b>Pipeline</b>, your AI CRM assistant. I'm grounded in <b>${STATE.customers.length.toLocaleString()}</b> customers and <b>${STATE.deals.length.toLocaleString()}</b> deals — I'll never make up an answer. Ask me a question or tell me to update something!`);
}
boot();