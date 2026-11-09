import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, DEFAULT_SETTINGS, applyAnnotations, buildSpeechRequest, extractDialogue, mergeObjects, stableStringify, validateSettings } from '../core.js';

test('extract quotes in narrative order, preserve source positions and repeated lines', () => {
    const source = '她说：“你好。”他答：「你好。」又说：『再见👋。』 "I\'m here."';
    const segments = extractDialogue(source, DEFAULT_RULES, '角色');
    assert.deepEqual(segments.map(s => s.text), ['你好。', '你好。', '再见👋。', "I'm here."]);
    for (const segment of segments) assert.equal(source.slice(segment.start, segment.end), segment.text);
});

test('exclude thinking, code, attributes and status without joining artificial quotes', () => {
    const source = '<think>“思考”</think><status>“状态”</status>```js\n"代码"\n``` `"内联"` <span title="属性">“正文”</span> <!--“注释”--> “另一个”';
    assert.deepEqual(extractDialogue(source, DEFAULT_RULES, '甲').map(s => s.text), ['正文', '另一个']);
});

test('custom named speaker/text groups work over multiline dialogues and emoji', () => {
    const source = '小雨：“你好\n👋。”\n小明：“嗯。”';
    const rules = { ...DEFAULT_RULES, pattern: '(?<speaker>[^：\\n]+)：“(?<text>[^”]+)”', textGroup: 'text', speakerGroup: 'speaker' };
    assert.deepEqual(extractDialogue(source, rules, '默认').map(({ speaker, text }) => ({ speaker, text })), [
        { speaker: '小雨', text: '你好\n👋。' }, { speaker: '小明', text: '嗯。' },
    ]);
    const numbered = { ...rules, pattern: '([^：\\n]+)：“([^”]+)”', textGroup: '2', speakerGroup: '1' };
    assert.deepEqual(extractDialogue(source, numbered, '默认'), extractDialogue(source, rules, '默认'));
});

test('invalid regex flags, missing capture groups, empty matches and invalid JSON fail explicitly', () => {
    assert.throws(() => extractDialogue('“hi”', { ...DEFAULT_RULES, pattern: '[' }, '甲'), SyntaxError);
    assert.throws(() => extractDialogue('“hi”', { ...DEFAULT_RULES, flags: 'z' }, '甲'), SyntaxError);
    assert.throws(() => extractDialogue('“hi”', { ...DEFAULT_RULES, flags: 'gg' }, '甲'), SyntaxError);
    assert.throws(() => extractDialogue('“hi”', { ...DEFAULT_RULES, textGroup: '99' }, '甲'), /Missing text capture/);
    assert.throws(() => extractDialogue('“hi”', { ...DEFAULT_RULES, pattern: '()' }, '甲'), /empty string/);
    assert.throws(() => validateSettings({ ...DEFAULT_SETTINGS, overrides: '{broken' }), SyntaxError);
    assert.throws(() => validateSettings({ ...DEFAULT_SETTINGS, speakers: '{"甲":"voice"}' }), /override object/);
});

test('deep request override order includes path voice and preserves explicit arrays, false and null', () => {
    const settings = { ...DEFAULT_SETTINGS, voiceId: 'defaultVoice', overrides: JSON.stringify({
        voice_id: 'globalVoice', model_id: 'eleven_v4', seed: 0,
        voice_settings: { stability: .5, similarity_boost: .8, use_speaker_boost: false },
        pronunciation_dictionary_locators: [{ pronunciation_dictionary_id: 'one' }],
    }), speakers: JSON.stringify({ 小雨: { voice_id: 'rainVoice', voice_settings: { stability: 1 }, pronunciation_dictionary_locators: [], language_code: null } }) };
    const result = buildSpeechRequest(settings, '小雨', '你好');
    assert.equal(result.voiceId, 'rainVoice');
    assert.equal(Object.hasOwn(result.request, 'voice_id'), false);
    assert.equal(result.request.model_id, 'eleven_v4');
    assert.deepEqual(result.request.voice_settings, { stability: 1, similarity_boost: .8, use_speaker_boost: false });
    assert.deepEqual(result.request.pronunciation_dictionary_locators, []);
    assert.equal(result.request.language_code, null);
    assert.equal(result.request.seed, 0);
    assert.equal(buildSpeechRequest(settings, '其他人', '你好').voiceId, 'globalVoice');
});

test('missing voice fails, overriding text is explicit, JSON prototype keys cannot mutate objects', () => {
    assert.throws(() => buildSpeechRequest(DEFAULT_SETTINGS, '甲', 'hello'), /voice_id/);
    assert.equal(buildSpeechRequest({ ...DEFAULT_SETTINGS, voiceId: 'voice1', overrides: '{"text":"override"}' }, '甲', 'hello').request.text, 'override');
    assert.throws(() => mergeObjects({}, JSON.parse('{"__proto__":{"polluted":true}}')), /Forbidden/);
    assert.throws(() => buildSpeechRequest({ ...DEFAULT_SETTINGS, voiceId: 'voice1', overrides: '{"text":null}' }, '甲', 'hello'), /text/);
    assert.equal({}.polluted, undefined);
});

test('emotion annotations only insert valid tags; original Chinese/English/emoji remain intact', () => {
    const segments = [{ id: 0, text: '你好👋，I am here.' }, { id: 1, text: '嗯。' }];
    const result = applyAnnotations(JSON.stringify({ segments: [{ id: 0, tags: [{ offset: 0, tag: 'whispers' }, { offset: 5, tag: 'sighs' }] }, { id: 1, tags: [] }] }), segments);
    assert.equal(result[0].replace(/\[[^\]]+\] /g, ''), segments[0].text);
    assert.equal(result[1], segments[1].text);
    assert.throws(() => applyAnnotations('{"segments":[{"id":0,"tags":[]}]}', segments), /every dialogue/);
    assert.throws(() => applyAnnotations(JSON.stringify({ segments: [{ id: 0, tags: [{ offset: 3, tag: 'whispers' }] }, { id: 1, tags: [] }] }), segments), /surrogate/);
    assert.throws(() => applyAnnotations('{"segments":[{"id":0,"tags":[{"offset":0,"tag":"invented"}]}]}', [segments[0]]), /Invalid audio tag/);
    assert.throws(() => applyAnnotations('```json\n{}\n```', segments), SyntaxError);
});

test('cache identity is deterministic and changes with final model, text, voice or parameters', () => {
    assert.equal(stableStringify({ b: { z: 1, a: 2 }, a: 0 }), stableStringify({ a: 0, b: { a: 2, z: 1 } }));
    const base = buildSpeechRequest({ ...DEFAULT_SETTINGS, voiceId: 'voice1' }, '甲', 'hello');
    for (const patch of [{ voice_id: 'voice2' }, { model_id: 'other' }, { text: 'other' }, { voice_settings: { stability: 0 } }]) {
        assert.notEqual(stableStringify(base), stableStringify(buildSpeechRequest({ ...DEFAULT_SETTINGS, voiceId: 'voice1', overrides: JSON.stringify(patch) }, '甲', 'hello')));
    }
});
