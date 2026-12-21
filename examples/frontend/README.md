# Hark — frontend

The web interface for the Astra backend: chat with your agents, organise
chats into **projects**, search everything, connect tool servers, and see what
you've used — over a drifting sky that follows your local weather.

React 19 · TypeScript · Vite · Tailwind v4 · TanStack Query · React Router · Zustand · Radix UI.
No server of its own: it talks straight to the Astra REST API.

## Run it

```bash
npm install
cp .env.example .env     # only if your backend isn't at http://localhost:8000
npm run dev              # http://localhost:5173
```

The backend must allow the page's origin (`ASTRA_CORS_ORIGINS`, default `*`).
For production, `npm run build` and serve `dist/` from any static host **with a
fallback to `index.html`** — the app uses real URLs (`/projects/…`), so a refresh
on one must still load the app.

## What's in it

| Screen | What it does | Backend |
|---|---|---|
| **Chat** | Streaming replies, tool/thought activity, regenerate, answer the agent's questions, per-chat model, rename, export, move to a project | `/chat/stream`, `/sessions/*` |
| **Home panels** | Weather (opt-in; the sky follows it), recent chats, group chats, tool connections, usage. Reorder, remove, add. "Needs you" rows for a run waiting on your answer or a tool server whose login expired | `/sessions`, `/mcp/servers`, `/usage` |
| **Projects** | Group chats, give them shared instructions, start a chat inside one, move chats between projects, delete a project (keep or delete its chats) | `/projects/*`, `PATCH /sessions/*` |
| **Search** (`⌘/Ctrl K`) | Chats (title and message text, with highlighted snippets), group chats, projects | `/search` |
| **Group chats** | Several agents and you in one thread; `@mentions`, per-agent colours | `/groups/*`, `/agents/*` |
| **Account** | Model & API key (live model lists per provider), Agents, Connections (add MCP servers incl. OAuth sign-in), Usage, Appearance, About | `/config`, `/providers/*`, `/agents`, `/mcp/*`, `/usage`, `/health` |

Features that need backend support the backend doesn't have yet are absent
rather than faked (file attachments, scheduled tasks, login). The Hark mock this
is based on showed sample data for those; here every number on screen is real.

## How it's organised

```
src/
  app/          App shell wiring: providers, error boundary, UI store
  features/     One folder per feature, each owning its components, hooks and tests
    chat/ projects/ sessions/ search/ groups/ agents/ mcp/ panels/
    weather/ sky/ usage/ account/ settings/ shell/ location/
  components/ui/  Small design-system primitives (Dialog, Button, Field, …)
  lib/          api client, query keys, shared types, brand
  test/         Test setup, a mocked backend, render helpers
```

Principles worth knowing before changing things:

- **The URL is the source of truth** for where you are: `/` (a new chat),
  `/?c=<chat>`, `/?g=<group>`, `/projects`, `/projects/<id>` (`features/location`,
  `features/shell/use-chat-sync.ts`). Refresh and Back work.
- **Server state lives in TanStack Query** (`keys` in `lib/query.ts`); mutations
  invalidate the lists that show the thing they changed. The open chat's stream
  is a reducer (`features/chat/use-chat.ts`), kept separate because a stream is
  not a cache.
- **Nothing hard-coded in components**: colours, glass and type come from the
  tokens in `src/styles.css`. The sky (`features/sky`) is pure functions plus a
  thin canvas component; it pauses when the tab is hidden and respects
  *reduced motion*.
- **Opt-in location**: nothing asks for it until you press "Share your
  location"; a rounded position goes to Open-Meteo (weather) and BigDataCloud (place
  name) and is stored only in this browser.
- **Accessible by construction**: labelled fields (`Field`), real buttons and
  roles, keyboard-operable search/menus/dialogs, a skip link. An automated axe audit
  of the main screens runs with the tests.

## Test it

```bash
npm run lint && npm run typecheck && npm test      # unit + whole-app tests, mocked backend
HARK_API_URL=http://127.0.0.1:8000 npm run test:contract   # the real API client against a LIVE backend
npm run build
```

The whole-app tests render the real UI against a mocked backend (`src/test/mock-api.ts`)
and click through chat, projects, search, account and panels. The **contract** test
catches the frontend and backend drifting apart; point it at a throwaway backend
(it creates and deletes data).

## Backend requirements

The Astra backend from the same release (`examples/api/main.py`): chat and
sessions, `/projects`, `/search`, `/usage`, `/groups`, `/agents`, `/mcp/*`,
`/providers/*`. Older backends degrade gracefully (a panel says what's missing)
instead of breaking.

## Configuration

| Variable | Default | |
|---|---|---|
| `VITE_ASTRA_API_URL` | `http://localhost:8000` | Backend origin, baked in at build time |
