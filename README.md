# StartupTracker 🚀
> Collaborative Founder Idea & Validation Matrix for Friends & Early-Stage Teams

A modern, responsive web application for brainstorming, structuring, and systematically validating startup ideas with friends. Built with semantic HTML5, TailwindCSS, vanilla modular JavaScript, and powered by **Supabase PostgreSQL & Auth** with real-time multi-device synchronization.

---

## 🌟 Key Features

### 1. Authentication & Shared Team Workspace
- **Supabase Auth Integration**: Seamless sign-up and sign-in with automatic profile creation.
- **Multi-Device Real-Time Sync**: Changes to ideas, customer evidence, sprint updates, or peer reviews sync instantly across all friends' browsers using Supabase Realtime channels.
- **Team-Wide Visibility**: Every authenticated member can view the full startup pipeline, browse research dossiers, and track progress together.

### 2. Standardized 5-Module Research Dossier
Every startup idea is structured into 5 institutional validation modules:
1. **Customer & Problem Discovery**: Target user vs. economic buyer profile, pain classification (**Painkiller** vs. **Vitamin**), current alternatives/workarounds, and switching friction.
2. **Market & Distribution**: Bottom-up **TAM**, **SAM**, and **SOM** dollar inputs, *"Why Now?"* market catalysts with clickable research source URLs, and primary Go-To-Market (GTM) acquisition channels.
3. **Competition & Moat**: Selectable institutional moat classifications (*Network Effects*, *Proprietary Tech/IP*, *Switching Costs*, *Scale/Supply Chain*, *Brand/Distribution*) plus a dynamic competitor table (*Direct/Indirect, pricing, strengths, and exploitable gap*).
4. **Business Model & Unit Economics**: Revenue mechanism selector, ARPU/Price ($), Cost to Deliver (COGS $), **auto-calculated Gross Margin %**, and estimated **LTV vs. CAC** with real-time efficiency ratio (*e.g., 3.5x*).
5. **Execution & Feasibility**: First Version (V1) core MVP scope, estimated launch window in weeks, upfront capital needed ($), and operational/regulatory risks.

### 3. Evidence & Assumption Tracker (Proof of Work)
- **Primary Evidence Log**: Log real-world customer touchpoints (*1-on-1 Interview, Field Observation, Survey, Landing Page Test, LOI/Pre-order*), respondent profile, key takeaways, and tangible commitment signals (*e.g., signed letters of intent, deposits, warm intros*).
- **Hypothesis Board**: Formulate core startup assumptions and track them through states: `Untested` ⏳, `Validated` ✅, and `Invalidated` ❌ with supporting proof notes.

### 4. Weekly Accountability & Progress Dashboard
- **Team Overview Dashboard**: Aggregated high-level metrics (*Total Ideas, Customer Touchpoints, Validated Assumptions, Strong Commitments Secured*) and side-by-side idea cards showing live counters and section completeness percentage.
- **Weekly Sprint Logs**: Chronological accountability feed per idea to log research summaries, blockers, and next week's deliverables.

### 5. End-of-Break Peer Scoring & Comparison Matrix
- **Weighted Peer Review System**: Team members rate each idea on a 1–10 scale across 5 weighted criteria:
  - **Customer Demand** (30%)
  - **Market Potential** (20%)
  - **Unit Economics** (20%)
  - **Team-Idea Fit & Speed** (20%)
  - **Defensibility / Moat** (10%)
- **Ranked Leaderboard & Podium**: Gold, Silver, and Bronze badges for highest conviction ideas.
- **Full Benchmark Matrix**: Side-by-side comparison table showing weighted scores, SOM, Gross Margins, LTV:CAC, V1 Timeline, and Evidence count.

---

## 🛠️ Tech Stack

- **Frontend**: Semantic HTML5, TailwindCSS (via CDN), Lucide Icons, Canvas Confetti.
- **JavaScript**: Modular vanilla ES6+ (no complex bundler or npm build step required).
- **Backend & Database**: Supabase PostgreSQL database (`earflvjlifrshjuyyqld`) with Row-Level Security (RLS) policies and Realtime publications.
- **Authentication**: Supabase Auth (`@supabase/supabase-js` v2).

---

## 🚀 How to Run Locally

Because this project is built with clean vanilla web standards, you can run it with any static HTTP server:

### Option A: Using Python (Recommended)
Open a terminal in this directory and run:
```bash
python -m http.server 3000
```
Then open your browser at **[http://localhost:3000](http://localhost:3000)**.

### Option B: Using Node.js `npx serve`
```bash
npx serve .
```

### Option C: Direct Browser Opening
You can also directly open `index.html` in Chrome, Edge, Safari, or Firefox.

---

## 📂 File Structure

```
StartupTracker/
├── index.html        # Main SPA shell, view containers, and responsive modals
├── config.js         # Supabase project URL and anon public API key
├── app.js            # Core application state, Supabase client, CRUD, calculations
├── styles.css        # Glassmorphic UI styling, custom sliders, scrollbars
└── README.md         # Documentation & guide
```

---

## 🔒 Supabase Schema & Security

The database migration was applied directly to your project **"StartupTracker"** via Supabase MCP:
- `public.profiles`: User profiles linked to `auth.users`.
- `public.ideas`: 5-module standardized startup idea profiles.
- `public.idea_competitors`: Incumbents & exploitable gap mappings.
- `public.evidence_logs`: Customer touchpoints and tangible commitment signals.
- `public.hypotheses`: Testable assumptions with validation states.
- `public.sprint_logs`: Weekly founder progress updates.
- `public.peer_reviews`: 5-criteria weighted peer ratings with auto-computed scores.
- **Row-Level Security (RLS)**: Authenticated users can read all records (team collaboration) and modify their own records.
- **Realtime Publications**: Enabled on all core tables for instant sync.
