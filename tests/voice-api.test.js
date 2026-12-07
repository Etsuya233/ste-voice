import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { DEFAULT_SETTINGS } from '../core.js';
import { createVoiceApi } from '../voice-api.js';

test('public voice API uses saved global overrides, typed text, and the existing cache option', async () => {
    let settings = {
        ...structuredClone(DEFAULT_SETTINGS),
        voiceId: 'default-voice',
        emotion: true,
        overrides: '{"voice_id":"effective-voice","model_id":"eleven_v4","text":"chat-only","voice_settings":{"stability":0.5}}',
        speakers: '{"null":{"voice_id":"speaker-voice"}}',
    };
    const calls = [];
    const audio = new Blob(['ID3'], { type: 'audio/mpeg' });
    const api = createVoiceApi(() => settings, async (...args) => {
        calls.push(args);
        return audio;
    });

    assert.equal(api.apiVersion, 1);
    assert.deepEqual(api.getStatus(), { available: true, voiceId: 'effective-voice', model: 'eleven_v4' });
    assert.equal(await api.synthesize('[whispers] 手动输入'), audio);
    assert.deepEqual(calls[0], [{
        voiceId: 'effective-voice',
        request: { model_id: 'eleven_v4', text: '[whispers] 手动输入', voice_settings: { stability: 0.5 } },
    }, true]);

    settings = { ...settings, overrides: '{}', voiceId: 'new-voice', cache: false };
    assert.deepEqual(api.getStatus(), { available: true, voiceId: 'new-voice', model: 'eleven_v3' });
    await api.synthesize('新设置');
    assert.equal(calls[1][0].voiceId, 'new-voice');
    assert.equal(calls[1][1], false);
    await assert.rejects(api.synthesize(' '), /text must be a non-empty string/);
    assert.equal(calls.length, 2);
});

test('stopping one public request does not stop shared synthesis or start a pre-cancelled request', async () => {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), voiceId: 'voice' };
    const { promise, resolve } = Promise.withResolvers();
    let waits = 0;
    const api = createVoiceApi(() => settings, () => {
        waits++;
        return promise;
    });
    const controller = new AbortController();
    const first = api.synthesize('输入', controller.signal);
    const second = api.synthesize('输入');
    controller.abort();
    await assert.rejects(first, { name: 'AbortError' });
    await assert.rejects(api.synthesize('输入', controller.signal), { name: 'AbortError' });
    const audio = new Blob(['ID3']);
    resolve(audio);
    assert.equal(await second, audio);
    assert.equal(waits, 2);
});

test('public status explains missing or invalid configuration without making a request', async () => {
    const getAudio = () => assert.fail('Unexpected synthesis');
    const unavailable = createVoiceApi(() => undefined, getAudio);
    assert.match(unavailable.getStatus().message, /设置无效/);
    const incomplete = createVoiceApi(() => DEFAULT_SETTINGS, getAudio);
    assert.equal(incomplete.getStatus().available, false);
    await assert.rejects(incomplete.synthesize('输入'), /voice_id/);
});

test('public synthesis identity comes from the same effective request as its audio', async () => {
    const firstSettings = {
        ...structuredClone(DEFAULT_SETTINGS),
        voiceId: 'voice',
        overrides: '{"voice_settings":{"stability":0.5,"similarity_boost":0.7},"language_code":"zh"}',
    };
    let settings = firstSettings;
    const calls = [];
    const { promise, resolve } = Promise.withResolvers();
    const hash = value => createHash('sha256').update(value).digest('hex');
    const api = createVoiceApi(() => settings, (request, useCache) => {
        calls.push({ request, useCache });
        return promise;
    }, hash);

    const lookup = api.getCacheKey();
    assert.match(lookup, /^ste-voice-v1:[0-9a-f]{64}$/);
    settings = {
        ...firstSettings,
        cache: false,
        emotion: true,
        overrides: '{"language_code":"zh","text":"ignored","voice_settings":{"similarity_boost":0.7,"stability":0.5}}',
    };
    assert.equal(api.getCacheKey(), lookup);
    settings = { ...settings, overrides: '{"voice_settings":{"stability":0.8}}' };
    const changedKey = api.getCacheKey();
    assert.notEqual(changedKey, lookup);
    const synthesis = api.synthesizeWithCacheKey('要朗读的原文');
    settings = firstSettings;
    assert.equal(api.getCacheKey(), lookup);
    assert.equal(createVoiceApi(() => settings, () => assert.fail('Unexpected synthesis'), hash).getCacheKey(), lookup);

    const audio = new Blob(['ID3'], { type: 'audio/mpeg' });
    resolve(audio);
    assert.deepEqual(await synthesis, { audio, cacheKey: changedKey });
    assert.deepEqual(calls, [{
        request: {
            voiceId: 'voice',
            request: { model_id: 'eleven_v3', text: '要朗读的原文', voice_settings: { stability: 0.8 } },
        },
        useCache: false,
    }]);
});
