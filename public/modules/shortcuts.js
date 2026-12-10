// Keyboard shortcuts
import { agents, waitingActive, billionTermOn } from './state.js';
import { switchToSession } from './terminal.js';
import { toggleExplorer } from './explorer.js';
import { toggleVoice } from './voice.js';
import { toggleChatVoice } from './waiting.js';

// Single source of truth for Cmd+<key> global shortcuts. terminal.js uses the
// same predicate so xterm passes exactly the chords the document handler acts
// on — an asymmetric filter would create dead keystrokes (blocked by xterm,
// ignored here). Add a new shortcut to the key list and the handler below,
// nowhere else. Shift chords are excluded naturally: e.key is 'E', not 'e'.
export const GLOBAL_SHORTCUT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'e', 'n', 'd'];

export function isGlobalShortcut(e) {
  return e.metaKey && !e.ctrlKey && !e.altKey && GLOBAL_SHORTCUT_KEYS.includes(e.key);
}

export function setupShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!isGlobalShortcut(e) || e.repeat) return;

    // Cmd+1..9: switch to agent N
    if (e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      const idx = parseInt(e.key) - 1;
      // The agents in their own order (Agent007's session has no tab): Cmd+1
      // is the one just right of Agent007, Cmd+2 just left, and so on outward.
      const sessionIds = [...agents].filter(([, a]) => !a.isBillion).map(([id]) => id);
      if (idx < sessionIds.length) {
        switchToSession(sessionIds[idx]);
      }
      return;
    }

    // Cmd+E: toggle explorer (disabled below 900px; in the office, where the
    // panel can be reopened down to phone width, below 700px)
    if (e.key === 'e') {
      e.preventDefault();
      if (window.innerWidth > (document.body.classList.contains('in-office') ? 700 : 900)) toggleExplorer();
      return;
    }

    // Cmd+N: open spawn form
    if (e.key === 'n') {
      e.preventDefault();
      document.getElementById('btn-new-agent').click();
      return;
    }

    // Cmd+D: toggle voice input (into the Agent007 tab's box while its chat
    // or briefing shows; under its Terminal pill, into Agent007's terminal)
    if (e.key === 'd') {
      e.preventDefault();
      if (waitingActive && !billionTermOn) toggleChatVoice();
      else toggleVoice();
      return;
    }
  });
}
