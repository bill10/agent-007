import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { agents, setActiveSession, setSelf } from '../public/modules/state.js';
import {
  normalizeTranscript, deliverToActivePty, encodeWav,
  mediaErrorMessage, appendTranscript, stopVoice, voiceTarget,
} from '../public/modules/voice.js';

describe('normalizeTranscript (voice input)', () => {
  it('trims and appends a single separating space', () => {
    expect(normalizeTranscript('fix the login bug')).toBe('fix the login bug ');
    expect(normalizeTranscript('  fix the login bug  ')).toBe('fix the login bug ');
  });

  it('collapses internal whitespace and newlines', () => {
    expect(normalizeTranscript('run  the\n tests')).toBe('run the tests ');
  });

  it('returns empty string for blank input (nothing sent to the pty)', () => {
    expect(normalizeTranscript('')).toBe('');
    expect(normalizeTranscript('   \n ')).toBe('');
  });
});

describe('encodeWav (what whisper.cpp is sent)', () => {
  it('writes 16 kHz 16-bit mono WAV', () => {
    const buf = encodeWav(new Float32Array([0, 1, -1]));
    const v = new DataView(buf);
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe('RIFF');
    expect([v.getUint32(24, true), v.getUint16(22, true), v.getUint16(34, true)]).toEqual([16000, 1, 16]);
    expect([v.getInt16(46, true), v.getInt16(48, true)]).toEqual([32767, -32768]);
  });
});

describe('mediaErrorMessage (getUserMedia rejection → guidance)', () => {
  it('maps missing hardware to "no microphone"', () => {
    expect(mediaErrorMessage('NotFoundError')).toBe('No microphone found');
    expect(mediaErrorMessage('DevicesNotFoundError')).toBe('No microphone found');
  });

  it('maps a busy device to "in use", not a permission complaint', () => {
    expect(mediaErrorMessage('NotReadableError')).toMatch(/in use by another app/);
    expect(mediaErrorMessage('TrackStartError')).toMatch(/in use by another app/);
  });

  it('maps transient and policy failures away from the settings advice', () => {
    expect(mediaErrorMessage('AbortError')).toMatch(/try again/);
    expect(mediaErrorMessage('SecurityError')).toMatch(/policy/);
  });

  it('treats true denials — including nameless rejections — as denial', () => {
    expect(mediaErrorMessage('NotAllowedError')).toMatch(/access denied/);
    expect(mediaErrorMessage(undefined)).toMatch(/access denied/);
  });
});

describe('deliverToActivePty (voice → pty wiring)', () => {
  beforeEach(() => {
    agents.clear();
    setActiveSession(null);
    setSelf(null, false);
    send.mockClear();
    send.mockReturnValue(true);
  });

  it('sends the finalized transcript as pty-input to the active session', () => {
    agents.set('s1', { ownerId: null });
    setActiveSession('s1');
    expect(deliverToActivePty('fix the bug ')).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: 'pty-input', sessionId: 's1', data: 'fix the bug ' });
  });

  it('sends nothing when no session is active', () => {
    expect(deliverToActivePty('hello ')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when the active session has no agent entry', () => {
    setActiveSession('gone');
    expect(deliverToActivePty('hello ')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing for a view-only agent (auth on, owned by someone else)', () => {
    setSelf('u_a', true);
    agents.set('s2', { ownerId: 'u_b' });
    setActiveSession('s2');
    expect(deliverToActivePty('rm -rf tmp ')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing to an ended (DISCONNECTED) session — mirrors the server exited-drop', () => {
    agents.set('s1', { ownerId: null, state: 'DISCONNECTED' });
    setActiveSession('s1');
    expect(deliverToActivePty('hello ')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('reports delivery failure when the socket is down', () => {
    agents.set('s1', { ownerId: null });
    setActiveSession('s1');
    send.mockReturnValue(false);
    expect(deliverToActivePty('hello ')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('appendTranscript (dictation into a text box)', () => {
  it('appends to an empty box as is', () => {
    expect(appendTranscript('', 'yes ship it ')).toBe('yes ship it ');
  });

  it('puts one space between typed text and the dictated chunk', () => {
    expect(appendTranscript('Done', 'and merge ')).toBe('Done and merge ');
    expect(appendTranscript('Done ', 'and merge ')).toBe('Done and merge ');
    expect(appendTranscript('Done\n', 'and merge ')).toBe('Done\nand merge ');
  });

  it('leaves the box alone for an empty chunk', () => {
    expect(appendTranscript('Done', '')).toBe('Done');
    expect(appendTranscript(undefined, 'hi ')).toBe('hi ');
  });
});

describe('stopVoice({ only }) (one mic, several targets)', () => {
  it('is a no-op when the mic is off, whatever the target', () => {
    expect(voiceTarget()).toBeNull();
    expect(() => stopVoice({ only: 'terminal' })).not.toThrow();
    expect(() => stopVoice({ only: 'chat' })).not.toThrow();
    expect(voiceTarget()).toBeNull();
  });
});
