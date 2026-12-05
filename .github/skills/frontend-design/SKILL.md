---
name: frontend-design
description: Design and layout standards for NovariumAI's v2 web interface (three-column desktop, mobile-first bottom bar, design tokens, zero rainbow/gradients, zero clipped menus).
---

# NovariumAI Frontend Design Skill

Use this skill whenever creating or modifying any UI, CSS, HTML, or lazy module in `public/`.

## 1. Visual System (Zero Rainbow, Zero Gradients)
- Use ONLY the design tokens defined in `public/app-v2.css` (`--v2-bg`, `--v2-surface`, `--v2-surface-2`, `--v2-text`, `--v2-muted`, `--v2-border`, `--v2-accent`, `--v2-danger`).
- NEVER add CSS `gradient(...)` or hardcoded `#hex`/`rgb()` colours outside the top token block of `public/app-v2.css`.
- Every rule in `public/app-v2.css` MUST be scoped under `html[data-ui="v2"]` and keep the file under 30 KB.
- Support all 4 themes (`cosmos`, `day`, `gold`, `minimal`) and `data-senior-mode="true"` (minimum 56px tap targets, ×1.25 typography, high contrast).

## 2. Layout & Ergonomics
- **Desktop (`>= 901px`) — 3 Columns:**
  1. Left: collapsible sidebar (`#sidebar`) with single vertical scroll — NEVER squish `#sidebarMore` or `.v2-tabbar` into tiny inner scrollboxes (`flex: 0 0 auto; overflow: visible`).
  2. Center: AI Chat + visible Avatar controls.
  3. Right: simultaneous work panel / internal browser (`public/v2/workspace.mjs` + `split-screen.js`) with resizable divider.
- **Mobile (`<= 900px`):**
  - Fixed 4-tab bottom bar (`Чат`, `Моят ден`, `Хора`, `Още`).
  - Every modal, drawer, or overlay MUST reserve bottom clearance `calc(var(--v2-bar-height) + env(safe-area-inset-bottom, 0px))` so the bottom bar NEVER covers inputs or lists.
  - Never create nested vertical scrollbars side by side.

## 3. Safety & Performance Rules
- Lazy-load feature modules (`public/v2/*.mjs`, `public/modules/*.js`) only when first opened.
- Never use `innerHTML` with unescaped content; build DOM nodes with `document.createElement` and `textContent`.
- NEVER delete server-imported files (`public/manuscript-split.mjs`, `public/tv-source.mjs`, `public/data/live-tv-catalog.json`) or alter Google OAuth verification pages (`/privacy`, `/terms`, `/help`, `/partners`) without explicit owner approval.
- Always run `node --test tests/appV2Ui.test.js tests/v2Specialists.test.js tests/appV2Workspace.test.js` and `git diff --check` before pushing.
