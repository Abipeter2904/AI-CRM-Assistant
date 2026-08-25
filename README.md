# Pipeline — AI-Powered CRM Assistant

A chatbot-driven CRM assistant that answers natural-language questions and
performs CRM actions (status changes, notes, reassignment) — grounded
entirely in a mock dataset, with zero hallucination and zero build step.

## Structure

```
AI-CRM-Assistant/
├── index.html        # markup only — loads style.css, data.js, script.js
├── style.css          # theme, layout, and animated background effects
├── script.js           # NLU pipeline, CRM tool functions, chat UI logic
├── data.js               # mock dataset: 5,000 customers, 5,000 deals, ~3,500 notes
├── README.md               # this file
└── ARCHITECTURE.md          # design notes: data model, tool-routing, anti-hallucination
```

## Run it

No install, no server, no API key. Just open `index.html` in a browser
(double-click it, or `open index.html` / drag it into a browser tab).
`index.html` loads `data.js` and `script.js` as plain `<script>` tags in
order, so it also works straight off a static file host (GitHub Pages,
Netlify, `python3 -m http.server`, etc.) with no build tooling.

## What to try asking

- "How many leads are currently in Contacted status?"
- "Show me all deals worth over $10,000 that haven't been updated in 2 weeks"
- "Summarize my conversation history with Priya Raj"
- "Move Priya Raj's deal to Won"
- "Add a note to Priya Raj: follow up next Monday"
- "Assign this lead to Karthik Raj"
- "Which deals are at risk of going cold?"
- "What's the next best action for CUST00123?"

If a name matches more than one customer, the assistant refuses to guess
and asks for the exact customer ID before taking any action — see
`ARCHITECTURE.md` for why.

## What changed from the single-file prototype

The original submission was one self-contained `.html` file (data +
styles + logic inline) so it could be opened by anyone with zero setup.
This version keeps that "zero setup" property but splits concerns into
the four files above, and adds a layered animated background (aurora
gradient shift, floating glow orbs, a drifting grid mesh, and the
original marigold-petal particles) purely in CSS/JS — no image assets,
so it stays a fully static, dependency-free bundle.
