import { describe, it, expect } from 'vitest';
import { filterSecrets, secretEnvValues, HIDDEN } from '../server/secret-filter.js';

// Every fixture is fake and built from parts at runtime, so no secret scanner
// sees a whole token in the source.
const j = (...p) => p.join('');
const FAKE = 'FAKEfake0000FAKEfake0000FAKEfake00';
const SHAPES = {
  anthropic: j('sk', '-ant-api03-', FAKE),
  openai: j('sk', '-proj-', FAKE),
  ghp: j('gh', 'p_', FAKE),
  gho: j('gh', 'o_', FAKE),
  githubPat: j('github', '_pat_', '11FAKE0000_', FAKE),
  slack: j('xo', 'xb-', '0000000000-0000000000-', 'FAKEfakeFAKE'),
  aws: j('AK', 'IA', 'FAKEFAKEFAKE0000'),
  agentToken: j('a007', 'a_', FAKE),
  officeToken: j('a007', 'o_', FAKE),
  stripe: j('sk', '_live_', FAKE),
  google: j('AI', 'za', 'FAKEfake0000FAKEfake0000FAKEfake000'),
  npm: j('np', 'm_', 'FAKEfake0000FAKEfake0000FAKEfake0000'),
  jwt: j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiJmYWtlIn0', '.', 'FAKEsignatureFAKE'),
};
const PEM_HEAD = (kind = '') => j('-----BEG', 'IN ', kind, 'PRIVATE', ' KEY-----');
const ESC = '\x1b';
const red = `${ESC}[31m`, reset = `${ESC}[0m`;
const splitByColour = (s) => s.slice(0, 6) + red + s.slice(6, 12) + reset + s.slice(12);

describe('filterSecrets: known shapes', () => {
  for (const [kind, secret] of Object.entries(SHAPES)) {
    describe(kind, () => {
      const hides = (text) => {
        const out = filterSecrets(text);
        expect(out).not.toContain(secret);
        expect(out).not.toContain(secret.slice(8, 24));
        expect(out).toContain(HIDDEN);
        return out;
      };
      it('in the middle of a line', () => {
        expect(hides(`using ${secret} for the call`)).toBe(`using ${HIDDEN} for the call`);
      });
      it('split by ANSI colour codes', () => hides(`key ${splitByColour(secret)} done`));
      it('in a URL', () => hides(`GET https://api.example.test/v1?x=1&auth=${secret}&y=2`));
      it('in an env-style assignment', () => hides(`EXPORTED_VALUE=${secret}`));
      it('in JSON', () => hides(JSON.stringify({ value: secret, other: 1 })));
      it('glued on by an underscore', () => hides(`MY_VALUE_${secret}`));
      it('at the very start and end of the text', () => {
        expect(filterSecrets(secret)).toBe(HIDDEN);
      });
    });
  }
});

describe('filterSecrets: headers, URLs, PEM, assignments', () => {
  const cred = j('FAKE', 'cred', '0123456789', 'abcdef');
  it('hides a Bearer token and keeps the scheme', () => {
    expect(filterSecrets(`Authorization: Bearer ${cred}`)).toBe(`Authorization: Bearer ${HIDDEN}`);
    expect(filterSecrets(`curl -H "authorization: bearer ${cred}" x`)).toBe(`curl -H "authorization: bearer ${HIDDEN}" x`);
  });
  it('hides a Basic credential', () => {
    const basic = Buffer.from('fakeuser:fakepass').toString('base64');
    expect(filterSecrets(`Authorization: Basic ${basic}`)).toBe(`Authorization: Basic ${HIDDEN}`);
    expect(filterSecrets(JSON.stringify({ Authorization: `Basic ${basic}` }))).not.toContain(basic);
  });
  it('hides the password in a URL and keeps the rest', () => {
    const pw = j('fake', 'Pass', 'word99');
    expect(filterSecrets(`postgres://admin:${pw}@db.example.test:5432/app`))
      .toBe(`postgres://admin:${HIDDEN}@db.example.test:5432/app`);
    expect(filterSecrets(`remote: https://user:${pw}@git.example.test/r.git`)).not.toContain(pw);
    expect(filterSecrets(`https://x:${pw.slice(0, 4)}${red}${pw.slice(4)}@h.test`)).not.toContain('word99');
  });
  it('hides a whole PEM private key, and one cut off at the end of a screen', () => {
    const label = j('RSA PRIVATE', ' KEY');
    const body = 'MIIFAKEfakeFAKEfake\nFAKEfakeFAKEfake==';
    const pem = `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----`;
    expect(filterSecrets(`before\n${pem}\nafter`)).toBe(`before\n${HIDDEN}\nafter`);
    expect(filterSecrets(`cat id\n${PEM_HEAD('OPENSSH ')}\n${body}`)).toBe(`cat id\n${HIDDEN}`);
  });
  it('hides values of secret-looking names in env, shell, YAML, JSON and query strings', () => {
    const v = j('fake', 'Value', '12345');
    for (const line of [
      `OPENAI_API_KEY=${v}`,
      `export GITHUB_TOKEN="${v}"`,
      `DB_PASSWORD='${v}'`,
      `client_secret: ${v}`,
      `{"apiKey":"${v}","n":1}`,
      `{ "aws_secret_access_key": "${v}" }`,
      `https://h.test/cb?code=1&access_token=${v}&state=2`,
      `x-api-key: ${v}`,
      `MY_CREDENTIALS=${v}`,
    ]) {
      const out = filterSecrets(line);
      expect(out, line).not.toContain(v);
      expect(out, line).toContain(HIDDEN);
    }
    expect(filterSecrets(`GITHUB_TOKEN=${v} npm test`)).toBe(`GITHUB_TOKEN=${HIDDEN} npm test`);
    expect(filterSecrets(`{"apiKey":"${v}"}`)).toBe(`{"apiKey":"${HIDDEN}"}`);
    expect(filterSecrets(`SECRET_KEY_BASE=${v}`)).toBe(`SECRET_KEY_BASE=${HIDDEN}`);
  });
  it('hides values with code-like characters in them (a password can have them)', () => {
    for (const [line, out] of [
      [j('password=Pa(ss', 'w0rd!xyz'), `password=${HIDDEN}`],
      [j('"password": "my(pass', 'word99"'), `"password": "${HIDDEN}"`],
      [j('password=[abc', '123456'), `password=${HIDDEN}`],
      [j('"token": "{abc', '123456}"'), `"token": "${HIDDEN}"`],
      [j('"apiKey": "getFake', 'Value()"'), `"apiKey": "${HIDDEN}"`],
    ]) expect(filterSecrets(line), line).toBe(out);
  });
  it('hides a passphrase', () => {
    expect(filterSecrets(j('passphrase: correct', 'horsebattery9'))).toBe(`passphrase: ${HIDDEN}`);
  });
  it('hides any credential after an Authorization header name', () => {
    const letters = j('abcdefgh', 'ijklmnop');
    expect(filterSecrets(`Authorization: Bearer ${letters}`)).toBe(`Authorization: Bearer ${HIDDEN}`);
    expect(filterSecrets(`Proxy-Authorization: Basic ${letters}`)).toBe(`Proxy-Authorization: Basic ${HIDDEN}`);
    expect(filterSecrets(`authorization: ${letters}`)).toBe(`authorization: ${HIDDEN}`);
    expect(filterSecrets(JSON.stringify({ Authorization: `Bearer ${letters}` }))).toBe(`{"Authorization":"Bearer ${HIDDEN}"}`);
    expect(filterSecrets(`curl -H 'Authorization: token ${letters}' x`)).toBe(`curl -H 'Authorization: token ${HIDDEN}' x`);
    // In prose, a short all-letter word after Bearer is still left alone.
    expect(filterSecrets('Bearer authentication is in RFC 6750.')).toBe('Bearer authentication is in RFC 6750.');
  });
  it('hides a JSON value with escaped quotes whole', () => {
    const raw = JSON.stringify({ password: j('ab', '"', 'cdefghij') });
    expect(filterSecrets(raw)).toBe(`{"password":"${HIDDEN}"}`);
  });
  it('hides a value that starts with $ but is not an upper-case variable', () => {
    expect(filterSecrets(`API_KEY=$${j('ecret', 'Pass1')}`)).toBe(`API_KEY=${HIDDEN}`);
  });
});

describe('filterSecrets: known values', () => {
  const known = j('plain', 'looking', 'value', '42');
  it('hides an exact known value anywhere, in any form', () => {
    expect(filterSecrets(`a ${known} b`, [known])).toBe(`a ${HIDDEN} b`);
    expect(filterSecrets(`plain${red}looking${reset}value42`, [known])).toBe(HIDDEN);
    expect(filterSecrets(`x${known}y`, [known])).toBe(`x${HIDDEN}y`);
  });
  it('hides the URL-encoded and JSON-escaped forms', () => {
    const odd = j('fake:', 'with/', 'slash"quote');
    expect(filterSecrets(`?t=${encodeURIComponent(odd)}`, [odd])).not.toContain(encodeURIComponent(odd));
    expect(filterSecrets(JSON.stringify({ v: odd }), [odd])).toBe(`{"v":"${HIDDEN}"}`);
  });
  it('hides the longer of two overlapping values whole', () => {
    expect(filterSecrets('abcdefgh12345678', ['abcdefgh', 'abcdefgh12345678'])).toBe(HIDDEN);
  });
  it('ignores short and non-string known values', () => {
    expect(filterSecrets('port 3000 is true', ['3000', 'true', null, 7, undefined, {}])).toBe('port 3000 is true');
    expect(filterSecrets('ok', 'not-an-array')).toBe('ok');
  });
});

describe('secretEnvValues', () => {
  it('takes values of env vars whose names look secret, and only those', () => {
    const env = {
      ANTHROPIC_API_KEY: 'k1', GH_TOKEN: 't1', CLIENT_SECRET: 's1', DB_PASSWORD: 'p1',
      GOOGLE_APPLICATION_CREDENTIALS: 'c1', telegram_bot_token: 't2', EMPTY_TOKEN: '',
      PATH: '/usr/bin', HOME: '/home/fake', PORT: '3000',
    };
    expect(secretEnvValues(env).sort()).toEqual(['c1', 'k1', 'p1', 's1', 't1', 't2']);
  });
  it('defaults to the process environment', () => {
    expect(Array.isArray(secretEnvValues())).toBe(true);
  });
});

describe('filterSecrets: near-misses stay as they are', () => {
  const same = (t) => expect(filterSecrets(t)).toBe(t);
  it('git hashes', () => {
    same('commit 4b825dc642cb6eb9a060e54bf8d69288fbee4904 (HEAD -> main)');
    same('c71586d v0.93.5.1 release: design spec');
    same('git show 975fbb3e1d2c4a5b6c7d8e9f0a1b2c3d4e5f6a7b');
  });
  it('UUIDs in ordinary output', () => {
    same('session 123e4567-e89b-12d3-a456-426614174000 started');
    same('{"id":"123e4567-e89b-12d3-a456-426614174000","ok":true}');
    same('request_id=123e4567-e89b-12d3-a456-426614174000');
  });
  it('long words and ordinary prose', () => {
    same('pneumonoultramicroscopicsilicovolcanoconiosis '.repeat(3));
    same('a'.repeat(500));
    same('Basic usage: run the task-list and the risk-assessment-for-the-quarterly-review');
    same('Bearer authentication is described in RFC 6750.');
    same('the monkey=banana keyboard: qwerty');
    same('max_tokens: 4096, input_tokens: 1234567, tokenCount: 12');
    same('tokenCount: 1234567, token_count=7654321, keyId: abcdef123, password_hash: abcdef123');
  });
  it('code that names a secret without holding one', () => {
    same('const token = getToken();');
    same('API_KEY=${API_KEY}');
    same('password: <your password>');
    same('export GH_TOKEN=$(gh auth token)');
  });
  it('URLs without a password, and an email address', () => {
    same('https://github.com/example/repo/pull/308');
    same('git@github.com:example/repo.git');
    same('ssh://git@host.test:22/repo');
    same(j('mail someone', '@', 'example.test'));
  });
  it('keeps newlines, tabs and unicode', () => {
    same('line one\n\tline two ✓ 日本語\r\nline three');
  });
});

describe('filterSecrets: hostile and odd input', () => {
  it('never throws, whatever it is given', () => {
    const weird = [
      undefined, null, 0, 1n, NaN, true, {}, [], Symbol('s'), Object.create(null),
      { toString() { throw new Error('boom'); } }, () => 1, '\ud800', '\x1b', '\x1b]0;title',
      '\x1b[', PEM_HEAD(), 'a://b:c@', '"key":"', 'Bearer ', '\0'.repeat(1000),
    ];
    for (const w of weird) {
      expect(() => filterSecrets(w)).not.toThrow();
      expect(typeof filterSecrets(w)).toBe('string');
      expect(() => filterSecrets('x', w)).not.toThrow();
    }
  });
  it('fails closed: input it cannot read comes back hidden', () => {
    expect(filterSecrets({ toString() { throw new Error('boom'); } })).toBe(HIDDEN);
    expect(filterSecrets(null)).toBe('');
  });
  it('strips escape codes so a hostile host cannot script a viewer', () => {
    expect(filterSecrets(`${ESC}]0;title${ESC}\\${red}hi${reset}${ESC}c${ESC}(B`)).toBe('hi');
  });
});

describe('filterSecrets: long input stays fast', () => {
  const MB = 1 << 20;
  const fill = (unit) => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
  const cases = {
    'one long word': fill('a'),
    'hex': fill('0123456789abcdef'),
    'dotted words': fill('a.'),
    'dashed words': fill('a-'),
    'spaces': fill(' '),
    'equals signs': fill('a='),
    'unterminated URLs': fill('a://b:c'),
    'secret-named assignments': fill('token='),
    'repeated BEGIN with no END': fill(PEM_HEAD()),
    'Bearer words': fill('Bearer '),
    'JWT heads': fill('eyJaaaa.'),
    'escape starts': fill('\x1b]\x1b['),
    'prefix starts': fill('sk-ghp_xoxb-AKIA'),
    'quotes and colons': fill('"key":"'),
    'Authorization headers': fill('Authorization: Bearer '),
    'secret-named calls': fill('token=a.b.c('),
    'a real secret every 100 chars': fill(`${'x'.repeat(60)} ${SHAPES.ghp} `),
  };
  for (const [name, text] of Object.entries(cases)) {
    it(`1 MB of ${name}`, () => {
      const known = [j('known', 'Value', '0001'), j('known', 'Value', '0002')];
      const t0 = performance.now();
      const out = filterSecrets(text, known);
      const ms = performance.now() - t0;
      expect(typeof out).toBe('string');
      expect(ms).toBeLessThan(2000);
    });
  }
});

describe('mask mode with a known value and a shape', () => {
  it('hides both, unit by unit, whatever comes before', async () => {
    const { filterSecrets } = await import('../server/secret-filter.js');
    const key = 'sk-' + 'AbCdEf12'.repeat(5);
    for (const lead of ['', 'x ', '\u{1F600}', '\u{1F600}\u{1F600} \u00e9 ']) {
      for (const known of [['dummy-known-value-123'], ['sk-AbCdEf'], []]) {
        const text = `${lead}${key} and dummy-known-value-123 end`;
        const out = filterSecrets(text, known, { mask: '\ue000' });
        expect(out.length).toBe(text.length);
        expect(out.slice(lead.length, lead.length + key.length)).toBe('\ue000'.repeat(key.length));
        expect(out.startsWith(lead)).toBe(true);
        expect(out.endsWith(' end')).toBe(true);
      }
    }
  });
});
