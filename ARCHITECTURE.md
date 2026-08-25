# Pipeline — AI-Powered CRM Assistant
### Architecture Notes

## 0. File layout
```
index.html   markup + <script> tags (data.js then script.js, in order)
style.css    theme, layout, animated background layers
script.js    NLU pipeline, CRM tool functions, chat/UI wiring
data.js      const CRM_DATA = { customers, deals, notes, salespersons, meta }
```
`data.js` defines one global `const CRM_DATA`; `script.js` reads it at load
time (`const RAW = CRM_DATA;`). No bundler, no fetch, no build step —
opening `index.html` runs the whole thing.

## 1. Data Layer
A single JS object (`CRM_DATA` in `data.js`) with three linked collections:

- **`customers`** (5,000 records) — id, name, company, city, phone, email
- **`deals`** (5,000 records, one active deal per customer) — id, customer_id, product, amount, status (`New` / `Contacted` / `Won` / `Lost`), assigned_to, created_date, last_updated
- **`notes`** (~3,500 records) — id, customer_id, deal_id, text, date, author

On load, `script.js` builds in-memory indices (`Map`s keyed by ID and by
lowercase full name) so every lookup — count, filter, or name search
across 5,000 records — resolves in O(1)–O(n) with no perceptible lag.

## 2. How the agent decides which action/tool to call
There's no black-box LLM guessing here — every user message goes through a **deterministic intent → tool pipeline**:

1. **Intent classification** (pattern/keyword rules): the message is checked in priority order — action verbs first (*move/update/mark* → status change, *add note* → note tool, *assign* → reassignment tool), then question patterns (*how many*, *worth over $X*, *summarize*, *at risk*, *suggest*).
2. **Entity extraction**: regex pulls out amounts (`$10,000`, `over 5000`), durations (`2 weeks` → 14 days), statuses, and customer IDs (`CUST00123`). Customer **names** are resolved by scanning 2–4 word windows of the message against the name index — this correctly handles full names embedded in free-form sentences like *"Move Priya Raj's deal to Won."*
3. **Tool execution**: each intent maps to one pure function — `toolCountByStatus`, `toolFilterDeals`, `toolHistory`, `toolUpdateDealStatus`, `toolAddNote`, `toolAssignLead`, `toolColdDeals`, `toolSuggestAction`. These are the *only* things allowed to touch the data — the response text is always built from a tool's return value, never invented.
4. **Conversation memory**: a `lastCustomerId` variable lets the agent resolve references like *"assign **this lead** to Karthik"* to whichever customer was last discussed.

## 3. Preventing hallucination & wrong-record actions
This was treated as the most important constraint, given real CRMs are edited, not just queried:

- **No free-text generation of facts.** All numbers, statuses, and history shown to the user come straight from a tool call's return value — the "AI" layer only decides *which* tool to call and phrases the result, it never fabricates data.
- **Explicit not-found handling.** If a name/ID doesn't match any record, the assistant says so directly ("I couldn't find that customer... I won't make up data") instead of guessing.
- **Disambiguation before any write.** With 5,000 customers drawn from a shared name pool, duplicate names are common (e.g. multiple "Murugan Murugan" records). Before any mutating action (status change, assignment), the resolver checks for multiple matches — if found, it **refuses to act** and instead shows a table of candidates asking for the exact customer ID. This directly prevents the "accidentally closed the wrong deal" failure mode called out in the brief.
- **Confirmations in the response.** Every action reply states exactly what changed (old value → new value, deal ID) so mistakes are immediately visible and auditable.

## 4. Bonus "smart" features included
- **Deals-at-risk flagging** — deals stuck in `Contacted` for 14+ days surface via "which deals are at risk of going cold?"
- **Next-best-action suggestions** — heuristic per deal status/age (e.g. cold >21 days → re-engagement nudge; `Won` → suggest onboarding + referral ask).
- **Auto-summarized customer history** — pulls and formats all notes + deal state for a customer in one grounded response.

## 5. Why rule-based NLU instead of an LLM API call
The interface is plain static files so it can be opened directly by anyone
(e.g. a recruiter) with no server, API key, or install step. A production
version would swap the intent layer for a real LLM **tool-use loop** (e.g.
Claude with function calling): define the same tool functions as the
API's tool schema, let the model choose + call them, and keep the exact
same grounding rule — *the model only ever reports what a tool returned,
and any mutating tool requires an exact-match record before executing.*
The rule-based version here is intentionally built so that swap is a
drop-in change (same tool functions, same disambiguation/not-found
guarantees) — only the "which tool do I call" step would move from regex
to model-driven tool selection.

## 6. Tech stack & UI polish
Vanilla HTML/CSS/JS, zero dependencies, zero build step. All 5,000+3,500
records live in `data.js` (~2.6MB), indexed on load. Chat UI includes
typing indicators, live pipeline stats, and a layered animated
background — an aurora gradient shift, floating blurred glow orbs, a
slowly drifting grid mesh, and the original marigold-petal particle
animation — as a nod to the Tamil Nadu sales-team context. All of it is
CSS/canvas-free DOM animation, so there are no external image assets to
manage or that could fail to load.
