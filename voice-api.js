import { buildSpeechRequest, formatError } from './core.js';

// Public API v1 uses the current saved settings and the same synthesis/cache as chat playback.
export function createVoiceApi(readSettings, getAudio) {
    function prepare(text) {
        const settings = readSettings();
        if (!settings) throw new Error('STE Voice 设置无效，请在酒馆扩展面板中检查设置。');
        return {
            request: buildSpeechRequest(settings, null, text, { preserveText: true }),
            useCache: settings.cache,
        };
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
        async synthesize(text, signal) {
            signal?.throwIfAborted();
            const { request, useCache } = prepare(text);
            const audio = getAudio(request, useCache);
            if (!signal) return audio;

            // A caller can stop waiting without aborting a synthesis shared with other callers.
            return new Promise((resolve, reject) => {
                const abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
                audio.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
            });
        },
    });
}
