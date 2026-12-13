// @vitest-environment happy-dom
// Settings' "Voice" section (public/modules/settings.js renderVoiceSettings):
// whether whisper.cpp and Kokoro are set up on the computer running Agent 007
// (each missing half one line with the setup command), and Kokoro's voice and
// speed for this browser, remembered across a reload, with a sample.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));
import { renderVoiceSettings } from '../public/modules/settings.js';
import { savedVoice, savedSpeed, speakingMessage, _resetReadAloud } from '../public/modules/readaloud.js';

const html = readFileSync('public/index.html', 'utf8');
const section = html.match(/<section[^>]*id="voice-settings"[\s\S]*?<\/section>/)[0];
const box = () => document.getElementById('voice-settings');
const pick = () => document.getElementById('voice-pick');
const speed = () => document.getElementById('voice-speed');
const line = () => document.getElementById('voice-setup-line');
const about = () => document.getElementById('voice-about').textContent;
const VOICES = [
  { id: 'af_heart', name: 'Heart', accent: 'American', gender: 'female' },
  { id: 'bm_george', name: 'George', accent: 'British', gender: 'male' },
];
const READY = { stt: 'whisper', tts: 'kokoro', ttsModel: 'Kokoro-82M fp32', voices: VOICES, defaultVoice: 'af_heart', speeds: [0.9, 1, 1.2], defaultSpeed: 1 };
const STT_LINE = 'Voice input needs whisper.cpp on the computer running Agent 007: run `agent007 start --voice` there.';
const TTS_LINE = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 start --voice` there.';

beforeEach(() => {
  localStorage.clear();
  _resetReadAloud();
  document.body.innerHTML = `<div id="settings-panel">${section}</div>`;
});

describe('the Settings voice section', () => {
  it('sits in the Settings window under "Voice": two selects that are no login fields, and a sample button', () => {
    expect(html.indexOf('id="voice-settings"')).toBeGreaterThan(html.indexOf('id="settings-panel"'));
    expect(html.indexOf('id="voice-settings"')).toBeLessThan(html.indexOf('id="theme-toggle"'));
    expect(box().querySelector('h2').textContent).toBe('Voice');
    expect(pick().closest('label').textContent).toBe('Voice');
    expect(speed().closest('label').textContent).toBe('Speed');
    for (const s of [pick(), speed()]) expect(s.getAttribute('autocomplete')).toBe('off');
    expect(document.getElementById('voice-sample').textContent).toBe('Play sample');
    const css = readFileSync('public/style.css', 'utf8');
    expect(css).toMatch(/@media \(max-width: 700px\) \{ \.settings-voice-pick \{ font-size: 16px;/);
  });

  it('stays hidden until the server has said what is set up', () => {
    renderVoiceSettings(null);
    expect(box().hidden).toBe(true);
  });

  it('with both set up: Kokoro\'s voices and speeds', () => {
    renderVoiceSettings(READY);
    expect(box().hidden).toBe(false);
    expect(line().textContent).toBe('');
    expect(about()).toBe('Heard by whisper.cpp and spoken by Kokoro-82M fp32, both on the computer running Agent 007.');
    expect([...pick().options].map(o => [o.value, o.textContent])).toEqual([
      ['', 'Default · Heart'], ['af_heart', 'Heart · American female'], ['bm_george', 'George · British male'],
    ]);
    expect([...speed().options].map(o => o.textContent)).toEqual(['Default · 1×', '0.9×', '1×', '1.2×']);
  });

  it('each missing half is said with the setup command, once when both are; without Kokoro there is nothing to pick', () => {
    renderVoiceSettings({ stt: null, sttMissing: STT_LINE, tts: null, ttsMissing: TTS_LINE, voices: VOICES });
    expect(line().textContent).toBe('Voice is not set up. Run `agent007 start --voice`.');
    expect(about()).toBe('Voice input needs whisper.cpp, and speaking needs the Kokoro voice model, on the computer running Agent 007: run `agent007 start --voice` there.');
    expect(line().classList.contains('settings-voice-missing')).toBe(true);
    expect(document.getElementById('voice-controls').hidden).toBe(true);
    renderVoiceSettings({ ...READY, stt: null, sttMissing: STT_LINE });
    expect(line().textContent).toBe('Voice input is not set up. Run `agent007 start --voice`.');
    expect(about()).toBe(STT_LINE);
    // Not the setup sentence: shown as it came, not cut down to one that is wrong.
    renderVoiceSettings({ ...READY, stt: null, sttMissing: 'Voice input is off: the model is still loading.' });
    expect(line().textContent).toBe('Voice input is off: the model is still loading.');
    expect(document.getElementById('voice-controls').hidden).toBe(false);
  });

  it('remembers the voice and speed across a reload, and Default forgets them', () => {
    renderVoiceSettings(READY);
    pick().value = 'bm_george';
    pick().onchange();
    speed().value = '1.2';
    speed().onchange();
    expect([savedVoice(), savedSpeed()]).toEqual(['bm_george', 1.2]);
    document.body.innerHTML = `<div id="settings-panel">${section}</div>`;
    renderVoiceSettings(READY);
    expect([pick().value, speed().value]).toEqual(['bm_george', '1.2']);
    pick().value = '';
    pick().onchange();
    speed().value = '';
    speed().onchange();
    expect([savedVoice(), savedSpeed()]).toEqual(['', null]);
  });

  it('Play sample reads a line in the chosen voice, and turns into Stop', () => {
    window.Audio = class { play() { return Promise.resolve(); } pause() {} };
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    renderVoiceSettings(READY);
    const sample = document.getElementById('voice-sample');
    sample.click();
    expect(speakingMessage()).toBe('__voice-sample__');
    renderVoiceSettings(READY);
    expect([sample.textContent, sample.getAttribute('aria-pressed')]).toEqual(['Stop', 'true']);
    sample.click();
    renderVoiceSettings(READY);
    expect(speakingMessage()).toBeNull();
    expect(sample.textContent).toBe('Play sample');
    vi.unstubAllGlobals();
  });
});
