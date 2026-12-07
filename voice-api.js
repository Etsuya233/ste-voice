import { buildSpeechRequest, formatError, stableStringify } from './core.js';

// Public API v1 uses the current saved settings and the same synthesis/cache as chat playback.
export function createVoiceApi(readSettings, getAudio, hash) {
    function prepare(text) {
        const settings = readSettings();
        if (!settings) throw new Error('STE Voice 设置无效，请在酒馆扩展面板中检查设置。');
        return {
            request: buildSpeechRequest(settings, null, text, { preserveText: true }),
            useCache: settings.cache,
        };
    }

    function synthesisKey({ voiceId, request: { text, ...settings } }) {
        // The caller identifies the segment text separately. Hash the effective global override.
        return `ste-voice-v1:${hash(stableStringify({ voiceId, settings }))}`;
    }

    function synthesize({ request, useCache }, signal) {
        const audio = getAudio(request, useCache);
        if (!signal) return audio;

        // A caller can stop waiting without aborting a synthesis shared with other callers.
        return new Promise((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            audio.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
        });
    }

    return Object.freeze({
        apiVersion: 1,
        getStatus() {
            try {
                const { request } = prepare('预览');
                return { available: true, voiceId: request.voiceId, model: request.request.model_id };
            } catch (error) {
                return { available: false, message: formatError(error) };
            }
        },
        getCacheKey() {
            return synthesisKey(prepare('预览').request);
        },
        async synthesize(text, signal) {
            signal?.throwIfAborted();
            return synthesize(prepare(text), signal);
        },
        async synthesizeWithCacheKey(text, signal) {
            signal?.throwIfAborted();
            // The digest and request share one snapshot even if settings change during synthesis.
            const synthesis = prepare(text);
            const cacheKey = synthesisKey(synthesis.request);
            const audio = await synthesize(synthesis, signal);
            return { audio, cacheKey };
        },
    });
}
