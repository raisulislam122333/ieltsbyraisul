import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadLexisEngine() {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script id="pure-logic">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Could not find <script id="pure-logic"> in index.html');
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox);
  return sandbox.LexisEngine as any;
}

const E = loadLexisEngine();

test('starter word bank has 1,120 unique Common and IELTS words across all 10 topics with valid sentences', () => {
  const bank = E.buildStarterWordBank();
  assert.equal(bank.length, 1120, `Expected 1120 built-in words, got ${bank.length}`);

  const common = bank.filter((w: any) => w.category === 'Common');
  const ielts = bank.filter((w: any) => w.category === 'IELTS');
  assert.equal(common.length, 560, `Expected 560 Common words, got ${common.length}`);
  assert.equal(ielts.length, 560, `Expected 560 IELTS words, got ${ielts.length}`);

  const seen = new Set<string>();
  const topics = new Set<string>();
  for (const item of bank) {
    assert.ok(item.word.length > 0);
    assert.ok(item.topic.length > 0);
    const key = item.word.toLowerCase();
    assert.equal(seen.has(key), false, `Duplicate word found: ${item.word}`);
    seen.add(key);
    topics.add(item.topic);

    const wordRegex = new RegExp(`\\b${item.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    assert.ok(
      wordRegex.test(item.sentence),
      `Sentence for "${item.word}" does not contain the exact word: "${item.sentence}"`
    );
  }

  for (const requiredTopic of ['Education', 'Environment', 'Health', 'Technology', 'Society', 'Work', 'Travel', 'Government', 'Culture', 'Science']) {
    assert.ok(topics.has(requiredTopic), `Missing topic: ${requiredTopic}`);
  }
});

test('British and American spelling conversion transforms word and sentence accurately', () => {
  assert.equal(E.toVariantWord('organisation', 'US'), 'organization');
  assert.equal(E.toVariantWord('organization', 'UK'), 'organisation');
  assert.equal(E.toVariantWord('Behaviour', 'US'), 'Behavior');

  const entry = {
    word: 'organisation',
    category: 'IELTS',
    topic: 'Work',
    sentence: 'An international aid organisation coordinated emergency shelter supplies.'
  };
  const usEntry = E.getVariantEntry(entry, 'US');
  assert.equal(usEntry.displayWord, 'organization');
  assert.ok(usEntry.sentence.includes('organization'));
  assert.equal(
    E.maskWordInSentence(usEntry.sentence, usEntry.displayWord),
    'An international aid ________ coordinated emergency shelter supplies.'
  );
});

test('alignSpelling aligns missing, extra, and substituted letters accurately', () => {
  const exact = E.alignSpelling('accommodation', 'accommodation');
  assert.equal(exact.isExact, true);
  assert.equal(exact.distance, 0);

  // Missing one 'c': remaining letters must still align as 'ok'
  const missingC = E.alignSpelling('accommodation', 'acommodation');
  assert.equal(missingC.isExact, false);
  assert.equal(missingC.distance, 1);
  const badInExpected = missingC.expectedTokens.filter((t: any) => t.status !== 'ok');
  const okInExpected = missingC.expectedTokens.filter((t: any) => t.status === 'ok');
  assert.equal(badInExpected.length, 1);
  assert.equal(okInExpected.length, 12);
});

test('parseImportedWords supports CSV with quoted commas, JSON, and 12,000+ words scale', () => {
  const csv = [
    'word,category,topic,sentence',
    'resilient,IELTS,Society,"Resilient, adaptive communities recover faster."',
    'schedule,Common,Work,Check the morning schedule.'
  ].join('\n');

  const csvRes = E.parseImportedWords(csv);
  assert.equal(csvRes.error, null);
  assert.equal(csvRes.entries.length, 2);
  assert.equal(csvRes.entries[0].sentence, 'Resilient, adaptive communities recover faster.');

  const jsonRes = E.parseImportedWords(JSON.stringify([
    { word: 'mitigation', category: 'IELTS', topic: 'Environment', sentence: 'Flood mitigation saves lives.' }
  ]));
  assert.equal(jsonRes.error, null);
  assert.equal(jsonRes.entries.length, 1);

  // Stress test: 12,500 words merge & session build
  const largeCustom = [];
  for (let i = 0; i < 12500; i++) {
    largeCustom.push({
      word: `vocabword${i}`,
      category: i % 2 === 0 ? 'IELTS' : 'Common',
      topic: 'Technology',
      sentence: `The word vocabword${i} is used in this example.`,
      isCustom: true
    });
  }
  const merged = E.mergeWordBanks(E.buildStarterWordBank(), largeCustom);
  assert.ok(merged.length >= 12500);

  const session = E.buildPracticeSession(merged, {}, { mode: 'listen', category: 'IELTS', topic: 'Technology', size: 50 });
  assert.equal(session.length, 50);
});

test('spaced repetition prioritizes wrong words and lowers weight after 3 consecutive correct answers', () => {
  const now = 1_700_000_000_000;
  let mistakes: Record<string, any> = {};
  mistakes = E.updateMistakeRecord(mistakes, 'accommodation', false, now);
  assert.equal(mistakes['accommodation'].wrongCount, 1);
  assert.equal(mistakes['accommodation'].correctStreak, 0);

  const wrongWeight = E.computeWordWeight({ word: 'accommodation' }, mistakes, now);
  assert.ok(wrongWeight > 5);

  // 3 consecutive right answers -> mastered, weight drops below 1.0
  mistakes = E.updateMistakeRecord(mistakes, 'accommodation', true, now + 1000);
  mistakes = E.updateMistakeRecord(mistakes, 'accommodation', true, now + 2000);
  mistakes = E.updateMistakeRecord(mistakes, 'accommodation', true, now + 3000);
  assert.equal(mistakes['accommodation'].correctStreak, 3);
  assert.equal(mistakes['accommodation'].mastered, true);

  const masteredWeight = E.computeWordWeight({ word: 'accommodation' }, mistakes, now + 4000);
  assert.ok(masteredWeight < 0.5);

  const mistakeSession = E.buildPracticeSession(
    E.buildStarterWordBank(),
    mistakes,
    { mode: 'mistakes', category: 'Both', topic: 'All', size: 10 },
    now + 4000
  );
  assert.equal(mistakeSession.length, 1);
  assert.equal(mistakeSession[0].word, 'accommodation');
});

test('daily streak, today count, and top mistakes ranking work properly', () => {
  let stats = { totalAttempts: 0, totalCorrect: 0, todayDate: '', todayCount: 0, lastPracticeDate: '', streak: 0 };
  stats = E.recordPracticeAttempt(stats, true, '2026-12-07');
  stats = E.recordPracticeAttempt(stats, false, '2026-12-07');
  stats = E.recordPracticeAttempt(stats, true, '2026-12-08');

  assert.equal(E.getDisplayTodayCount(stats, '2026-12-08'), 1);
  assert.equal(E.getDisplayStreak(stats, '2026-12-08'), 2);
  assert.equal(stats.totalCorrect, 2);
  assert.equal(stats.totalAttempts, 3);

  // If user skips a day, streak resets to 0 on display
  assert.equal(E.getDisplayStreak(stats, '2026-12-10'), 0);

  const top = E.getTopMistakes({
    alpha: { word: 'alpha', wrongCount: 2, correctStreak: 0 },
    beta: { word: 'beta', wrongCount: 5, correctStreak: 1 },
    gamma: { word: 'gamma', wrongCount: 3, correctStreak: 0 }
  }, 10);
  assert.deepEqual(Array.from(top.map((x: any) => x.word)), ['beta', 'gamma', 'alpha']);
});

test('all 1,120 starter words include Bengali meanings and getBanglaMeaning resolves cache & variants', () => {
  const bank = E.buildStarterWordBank();
  assert.equal(Object.keys(E.BANGLA_DICT).length, 1120);
  for (const item of bank) {
    assert.ok(item.bangla && /[\u0980-\u09FF]/.test(item.bangla), `Missing Bangla meaning for starter word: ${item.word}`);
  }

  // Variant fallback (organization <-> organisation)
  const usBangla = E.getBanglaMeaning('organization');
  assert.ok(/[\u0980-\u09FF]/.test(usBangla));

  // Runtime cache override for newly imported words
  const cache = { serendipity: 'দৈবযোগ' };
  assert.equal(E.getBanglaMeaning('serendipity', cache), 'দৈবযোগ');
  const vEntry = E.getVariantEntry({ word: 'serendipity', category: 'IELTS', topic: 'Society', sentence: 'Serendipity sparked their meeting.' }, 'UK', cache);
  assert.equal(vEntry.bangla, 'দৈবযোগ');
});

test('parseImportedWords supports bare single words, word+bangla pairs, 5-column CSV, and JSON Bangla fields', () => {
  const singleRes = E.parseImportedWords('serendipity\nephemereal');
  assert.equal(singleRes.error, null);
  assert.equal(singleRes.entries.length, 2);
  assert.equal(singleRes.entries[0].word, 'serendipity');
  assert.equal(singleRes.entries[0].category, 'IELTS');
  assert.ok(singleRes.entries[0].sentence.includes('serendipity'));

  const pairRes = E.parseImportedWords('ubiquitous,সর্বত্র বিদ্যমান');
  assert.equal(pairRes.error, null);
  assert.equal(pairRes.entries.length, 1);
  assert.equal(pairRes.entries[0].bangla, 'সর্বত্র বিদ্যমান');

  const fiveColRes = E.parseImportedWords(
    'word,category,topic,sentence,bangla\n' +
    'meticulous,IELTS,Education,"Meticulous editing catches mistakes.",অত্যন্ত যত্নশীল'
  );
  assert.equal(fiveColRes.error, null);
  assert.equal(fiveColRes.entries.length, 1);
  assert.equal(fiveColRes.entries[0].bangla, 'অত্যন্ত যত্নশীল');
  assert.equal(fiveColRes.entries[0].sentence, 'Meticulous editing catches mistakes.');

  const jsonRes = E.parseImportedWords(JSON.stringify([
    'eloquent',
    { word: 'pragmatic', category: 'IELTS', topic: 'Society', sentence: 'Pragmatic policies work best.', bangla: 'বাস্তবসম্মত' }
  ]));
  assert.equal(jsonRes.error, null);
  assert.equal(jsonRes.entries.length, 2);
  assert.equal(jsonRes.entries[0].word, 'eloquent');
  assert.equal(jsonRes.entries[1].bangla, 'বাস্তবসম্মত');
});

test('Netlify deployment config and self-contained index.html structure are intact', () => {
  const toml = fs.readFileSync(path.resolve(process.cwd(), 'netlify.toml'), 'utf8');
  assert.match(toml, /command\s*=\s*"npm run build"/);
  assert.match(toml, /publish\s*=\s*"dist"/);
  assert.match(toml, /NODE_VERSION\s*=\s*"22"/);
  assert.match(toml, /to\s*=\s*"\/index\.html"/);

  const redirects = fs.readFileSync(path.resolve(process.cwd(), 'public/_redirects'), 'utf8');
  assert.match(redirects, /\/\*\s+\/index\.html\s+200/);

  const headers = fs.readFileSync(path.resolve(process.cwd(), 'public/_headers'), 'utf8');
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);

  const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.ok(html.includes('rel="icon"'), 'Expected inline data-URI favicon in index.html');
  assert.ok(html.includes('resolveInitialWebView'), 'Expected Netlify route helper in index.html');
});


