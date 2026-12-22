<p align="center">
  <img src="docs/assets/petpilot-banner.svg" alt="PetPilot — Dogathon '26 Winner" width="100%">
</p>

**Shelter observations, routed to the people who need to know.**

Shelter software has a field for everything that fits in a form and nothing for what staff actually notice. A volunteer sees a dog pee purple, or notices it was lethargic on a short walk, and there is nowhere structured to put that. It ends up in a group text, or nowhere. Even when it is written down, there is no clear rule for who should hear about it: sometimes the vet team, sometimes behavior, sometimes facilities. The shelter staff we talked to said there is no one clear-cut way to decide.

PetPilot is a shelter management front end with two ways in for those observations. A **remarks router** takes what a person noticed in plain English, classifies it, routes it to the right teams, and sends the alert. A **Truth Queue** takes what a camera flagged and holds it for a human to confirm before it becomes part of the dog's record.

**Winner, AI Valley Dogathon 2026.** Built in 5 hours by a team of 4.

![PetPilot foster roster: summary counts, search, and the animal roster with per-dog records](docs/assets/screenshots/foster-roster.png)

[Live version](https://dog-os-dogathon-1.replit.app/) · [Remarks router internals](remarks-router/README.md) · [DogOS spec](CLAUDE.md)

## What it does

| Where | What happens | Why it matters |
| --- | --- | --- |
| **Foster roster** | Every dog with placement, status, location, and one click to health, location, remarks, and camera history | One place to see who is where and what is open |
| **Remarks** | Type an observation, hit **Classify & route**. Claude labels it, a routing table picks the teams, Arcade sends the Slack alert | The weird stuff finally lands with someone who can act on it |
| **Truth Queue** | Camera observations wait for a person to **Confirm**, **Edit**, or **Pass** | A camera guess never becomes a medical fact on its own |
| **Active cases** | Every alert stays open until someone says "I'm on it". Failed alerts are shown and retried; unanswered ones go to managers | Sending a message isn't the same as someone acting on it |
| **Medical** | Month calendar of treatments, with overdue and due items marked | Rechecks and boosters stop slipping |
| **Intake & outcomes** | Month-to-date intake by source, outcomes, and recent movement | The numbers a coordinator gets asked for |

![Remarks drawer with the dog's history and the Classify & route box](docs/assets/screenshots/remarks-drawer.png)

## How it works

### Remarks: free text in, the right teams alerted

```mermaid
flowchart LR
  A["Volunteer types a remark<br/><i>peed purple this morning</i>"] --> S["Saved to the<br/>dog's record"]
  S --> B["Claude classifies<br/>one of six labels"]
  B --> C["Routing table<br/>label → teams"]
  C --> D["Case opened,<br/>Slack alert via Arcade"]
  D -- failed --> R["Shown as not delivered,<br/>retried"]
  D -- "no answer in time" --> E["Managers alerted"]
  D -- "I'm on it" --> F["Acknowledged"] --> G["Resolved"]
```

Routing is a lookup table, not a model decision. That keeps it inspectable: you can read exactly why an alert went where it went, which matters more than sophistication when a vet is the one being paged.

| Label | Teams alerted | Time to acknowledge |
| --- | --- | --- |
| `medical_urgent` | medical, managers | 15 min |
| `medical_routine` | medical | 4 hours |
| `behavior` | behavior | 1 hour |
| `facility` | operations | 1 hour |
| `enrichment` | enrichment | none, information only |
| `unclear` | managers (when in doubt, a human triages) | 1 hour, or 15 min if classification failed |

Each team's Slack channel is set in the shelter record (`routing` in `backend/seed/seed.js`). The times are starting guesses; set them with `ACK_MINUTES_HIGH`, `_MEDIUM` and `_LOW`. Managers are alerted up to three times per case. If classification fails, the remark still goes to managers.

Arcade handles the authenticated send, so per-user Slack tokens stay out of this codebase.

### Truth Queue: a human confirms before anything becomes fact

```mermaid
flowchart LR
  A["Camera flags an observation<br/><i>missed feeding, pacing,<br/>location conflict</i>"] --> B["Truth Queue<br/>pending review"]
  B -- Pass --> X["Dismissed<br/>kept for audit"]
  B -- "Confirm / Edit" --> C["Deterministic triage<br/>route + priority"]
  C --> D["Case opened"]
  D --> E["Slack alert<br/>to the routed team"]
  D -- "shelter medicine" --> F["Calendar recheck<br/>in 24 hours"]
```

Triage is a small set of rules, not a model. It never produces a diagnosis, only a route (shelter medicine, behavior, operations, volunteer review) and a priority. A medical lean only applies when the dog has recent medical history, such as a feeding change right after a procedure.

![Truth Queue with camera evidence and Confirm, Edit, and Pass actions](docs/assets/screenshots/truth-queue.png)

## A closer look

| Medical calendar | Intake & outcomes |
| --- | --- |
| ![Treatment calendar for August 2026 with overdue and due items](docs/assets/screenshots/medical-calendar.png) | ![Month-to-date intake by source, outcomes, and recent movement](docs/assets/screenshots/intake-outcomes.png) |

<p align="center">
  <img src="docs/assets/screenshots/mobile.png" alt="PetPilot foster roster on a phone" width="300">
</p>

## Running locally

You need **Node.js**, **Python** and **Docker** (for MongoDB). Each service runs in its own terminal.

### 1. Front end

From the repo root:

```bash
python -m http.server 8000
```

Open <http://localhost:8000/Foster%20Board.dc.html>. The page must be **served**, not opened as a file; double-clicking the HTML leaves every `{{ value }}` unresolved because the runtime cannot boot.

### 2. Backend (port 4000)

```bash
cd backend
cp .env.example .env
docker compose up -d     # MongoDB on :27017
npm install
npm run seed             # WIPES the database, then adds 15 dogs and 3 pending observations
npm start                # prints "DogOS backend listening on :4000"
```

| Variable | Needed for |
| --- | --- |
| `ANTHROPIC_API_KEY` | Classifying remarks. Without it, every remark goes to managers |
| `ARCADE_API_KEY` / `ARCADE_USER_ID` | Real Slack and Calendar actions. Without them alerts are only logged, and the app says they were not sent |

Run the tests with `npm test`. They use an in-memory MongoDB (a large download the first time) and never contact Slack or Claude.

To point the page at a deployed backend, open it with `?api=https://your-backend/api`; the choice is remembered in the browser.

`.env` files are git-ignored. Never commit them.

> **Windows:** if `npm` fails with "running scripts is disabled," use Command Prompt instead of PowerShell, or run once:
> `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`

### Try it

Open a dog's **Remarks**, type an observation, hit **Classify & route**. A new row appears with a label chip and whether the alert was delivered. Then open **Active cases** to acknowledge and resolve it.

Then open **Truth Queue** and confirm one of the seeded observations to see the case it opens.

## Where things live

| Path | What |
| --- | --- |
| `Foster Board.dc.html` | The whole front end: roster, Truth Queue, medical calendar, intake and outcomes, and the record drawer. Single-file Design Component app, React via CDN |
| `support.js` | The Design Component runtime the page loads |
| `_ds/` | Design system bundle the page loads |
| `vendor/liquid-glass/` | The header's glass effect, from [liquid-glass](https://github.com/samasante/liquid-glass) (MIT) |
| `remarks-router/` | The original hackathon router. The page no longer uses it; `backend/` does this now |
| `backend/` | DogOS backend (Node/Express + MongoDB): dogs, remarks, observations, review queue, cases, alert retries and escalation, care events, Arcade actions |
| `CLAUDE.md` | The DogOS product and build spec |
| `docs/assets/` | Banner and screenshots for this README |
| `.replit` | Replit run config for the deployed backend |

The front end calls the backend at `http://localhost:4000/api` (`API_BASE`), set near the bottom of `Foster Board.dc.html`.

## Honest limits

Built in one 5-hour session, so:

- All shelter data is synthetic. There is no real PetPoint integration; PetPilot is designed as a layer that sits alongside a shelter's system of record, not a replacement for it.
- Remarks routing is a fixed table, not learned from a shelter's own history of who got alerted for what. That is the obvious next step, and the reason to want real data.
- Six labels is a starting taxonomy, not a validated one.
- Truth Queue triage is hand-written rules over six observation types. The camera observations are seeded; there is no live vision pipeline in this repo.
- There is no login. Names are typed in, not verified, and anyone who can reach the API can use it. Do not put real shelter data in it yet.
- Cases are acknowledged in PetPilot. Replying in Slack does not acknowledge a case.
- The roster, medical calendar and intake pages still show sample data built into the page.

## What this would unlock

The router has to touch every system a shelter already runs, which makes it a reasonable wedge for the things the shelter staff asked for and we could not build in five hours: syncing to electronic health records so an adopted animal arriving at a hospital does not need manual re-entry, keeping Salesforce and the shelter system consistent instead of diverging, inter-shelter transfer requests with tracking, and quarantine history that is currently hard to retrieve at all.

## Team

- Pranav Balachander, [pruhnav](https://github.com/pruhnav)
- Kiran Oguri, [kiran172](https://github.com/kiran172)
- Arshia Bhattacharyya, [arshiabyya](https://github.com/arshiabyya)
- Trisha Moorkoth, [tprofessional](https://github.com/tprofessional)
