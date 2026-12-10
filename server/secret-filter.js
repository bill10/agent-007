// The office's secret filter (docs/office-spec.md section 8.4): text in, the
// same text with secrets replaced by HIDDEN out. Used on whatever leaves the
// app for the office (status line, side answers, Live frames); nothing else.
//
// It is a net, not a wall. It catches (1) exact known values the caller
// passes in, and (2) well-known shapes. A secret with neither passes through.
//
// Every pattern here is bounded or anchored so a long line stays linear: no
// nested quantifiers, no unbounded scan that can restart at every position.

export const HIDDEN = '[hidden]';

// Shorter known values are skipped: matching "3000" or "true" everywhere would
// shred the text and hides nothing worth hiding.
const MIN_KNOWN = 8;

const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

// The values of env vars whose names look secret (the spec's process-env source).
export function secretEnvValues(env = process.env) {
  return Object.entries(env).filter(([k, v]) => SECRET_ENV_NAME.test(k) && v).map(([, v]) => v);
}

// CSI, OSC (BEL or ST terminated, or cut off) and two-byte escapes. Stripped
// first, so a colour code in the middle of a secret cannot hide it.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]?/g;

const SHAPES = [
  // PEM private keys, from BEGIN to END, or to the end of the text when cut off.
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----(?:(?!-----END )[\s\S])*(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g,
  // Provider keys and the app's own tokens. (?<![A-Za-z0-9]) rather than \b,
  // so a key glued on by "_" (MY_KEY_sk-...) is still caught.
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g,
  /(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/g,
  /(?<![A-Za-z0-9])a007[ao]_[A-Za-z0-9_-]{20,}/g,
  // JWT: header.payload.signature, both JSON parts base64url of "{".
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g,
];

// Authorization headers: keep the scheme, hide the credential. Prose like
// "Basic usage" or "Bearer authentication" has no digit or symbol and is short.
// After an Authorization header name the credential is hidden whatever it
// looks like; the optional scheme word (Bearer, Basic, ...) stays.
const AUTH_HEADER = /\b((?:Proxy-)?Authorization["']?[ \t]*[:=][ \t]*["']?(?:[A-Za-z][\w-]{0,20}[ \t]+)?)([^\s"'\\]{1,2000})/gi;
// Elsewhere, in prose, only what looks like a credential.
const AUTH = /\b(Bearer|Basic|Token)([ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;
const looksLikeCredential = (v) => v.length >= 24 || /[0-9+/=]/.test(v);

// scheme://user:password@host: hide the password.
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,200}:)([^\s/@]{1,200})@/gi;

// NAME=value, NAME: value, "name": "value", ?name=value&, where the name looks
// secret. Hides the value only.
const ASSIGNMENT = /([A-Za-z_][\w.-]{0,80})(["']?[ \t]*[:=][ \t]*)("(?:[^"\\\r\n]|\\.){1,500}"|'[^'\r\n]{1,500}'|[^\s"'`,;&}<>]{1,500})/g;
const SECRET_WORDS = new Set(['key', 'apikey', 'token', 'secret', 'secrets', 'password', 'passwd', 'pwd', 'credential', 'credentials', 'passphrase']);
// The secret word must end the name (SECRET_KEY_BASE aside), so tokenCount,
// token_count and keyboard are left alone.
const secretName = (name) => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_.-]+/).filter(Boolean);
  if (['base', 'value'].includes(words.at(-1))) words.pop();
  return SECRET_WORDS.has(words.at(-1));
};
// A value that is only a reference, not a secret: $VAR, ${...}, $(cmd), <placeholder>.
// Anything else is hidden, even if it has ( [ { in it: a password can.
const REFERENCE = /^(?:\$(?:[A-Z_][A-Z0-9_]*|\{[^{}]*\}|\([^()]*\))|<[^<>]*>)$/;
// A bare value is cut at whitespace, so "$(gh auth token)" arrives as "$(gh".
// It is code only when the whole of it is a call: getToken(), a.b.get().
const BARE_CODE = /^(?:\$[({]|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([^()]*\)$)/;
const notAValue = (v, quoted) => v.length < 6 || v === HIDDEN || REFERENCE.test(v) || (!quoted && BARE_CODE.test(v));

function hideKnown(text, known, hide) {
  const forms = new Set();
  for (const v of known) {
    if (typeof v !== 'string' || v.length < MIN_KNOWN) continue;
    // Raw, as a URL carries it, and as a JSON string carries it.
    forms.add(v);
    forms.add(encodeURIComponent(v));
    forms.add(JSON.stringify(v).slice(1, -1));
  }
  // Longest first, so a value that contains another is hidden whole.
  for (const f of [...forms].sort((a, b) => b.length - a.length)) text = text.split(f).join(hide(f));
  return text;
}

// filterSecrets(text, known): known is a list of exact secret values (the .env
// files' values, the app's tokens, secretEnvValues()). Never throws: on any
// failure the whole text is hidden.
//
// With `mask` (one character) every hidden character becomes that character
// instead of the whole match becoming HIDDEN, so the text keeps its length
// and the caller can tell which characters went. That is how Live blanks
// cells on a screen without moving the rest. It is for text with no escape
// codes in it (a screen's cells): any there, and everything is hidden.
export function filterSecrets(text, known = [], { mask = '' } = {}) {
  const hide = mask ? (s) => mask.repeat(s.length) : () => HIDDEN;
  let all = HIDDEN;
  try {
    const input = typeof text === 'string' ? text : String(text ?? '');
    if (mask) all = mask.repeat(input.length);
    let out = input;
    if (mask && out.includes('\x1b')) return all;
    out = out.replace(ANSI, '');
    // Hiding a known value first can break a shape it is part of (a known
    // "sk-proj-" in front of the rest of a key). With a mask the two are done
    // apart and what either hides is hidden (unit by unit: split, not spread).
    const shapes = mask && Array.isArray(known) && known.length ? filterSecrets(out, [], { mask }) : '';
    out = hideKnown(out, Array.isArray(known) ? known : [], hide);
    if (shapes) return shapes.length !== input.length || out.length !== input.length ? all : out.split('').map((c, i) => (shapes[i] === mask ? mask : c)).join('');
    for (const re of SHAPES) out = out.replace(re, (m) => hide(m));
    out = out.replace(AUTH_HEADER, (m, head, cred) => head + hide(cred));
    out = out.replace(AUTH, (m, scheme, gap, cred) => (looksLikeCredential(cred) ? scheme + gap + hide(cred) : m));
    out = out.replace(URL_PASSWORD, (m, head, password) => `${head}${hide(password)}@`);
    out = out.replace(ASSIGNMENT, (m, name, sep, value) => {
      const q = value[0] === '"' || value[0] === "'" ? value[0] : '';
      const bare = q ? value.slice(1, -1) : value;
      return secretName(name) && !notAValue(bare, Boolean(q)) ? name + sep + q + hide(bare) + q : m;
    });
    return mask && out.length !== input.length ? all : out;
  } catch {
    return all;
  }
}
