import { showdown } from '/lib.js';
import { DEFAULT_SETTINGS, EMOTION_PROMPT, applyAnnotations, buildSpeechRequest, extractDialogue, formatError, stableStringify, validateSettings } from './core.js';
import { AudioCache, AudioPlayer } from './audio.js';
import { attachButtons, showMessageError } from './dom.js';
import { cardKey, mountSettings } from './settings.js';
import { createVoiceApi } from './voice-api.js';

const context = () => SillyTavern.getContext();
const ELEVENLABS_SECRET = 'api_key_elevenlabs';
const cache = new AudioCache();
const player = new AudioPlayer();
const messages = new Map();
const syntheses = new Map();
const analyses = new Map();
const markdown = new showdown.Converter({ strikethrough: true });
let settings;
let panel;
let active = null;
let generation = 0;
let scheduled = false;
let composing = false;
let analysisRunning = false;
let settingsValid = false;

async function post(path, body, signal) {
    const response = await fetch(path, {
        method: 'POST', headers: context().getRequestHeaders(),
        body: JSON.stringify(body), signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}\n${await response.text()}`);
    return response;
}

function setButton(button, state) {
    button.dataset.state = state;
    button.textContent = { idle: '▶', analysis: '…', generating: '…', playing: '■', error: '!' }[state];
    button.setAttribute('aria-busy', String(state === 'analysis' || state === 'generating'));
    button.title = `${button.dataset.label} · ${{ idle: '朗读', analysis: '分析中，点击停止', generating: '生成中，点击停止', playing: '播放中，点击停止', error: '点击重试' }[state]}`;
}

function stop() {
    generation++;
    player.stop();
    if (active) setButton(active.button, 'idle');
    active = null;
}

function current(record) {
    const ctx = context();
    const message = ctx.chat[record.id];
    return record.chatId === ctx.getCurrentChatId() && record.card === cardKey(ctx)
        && message?.mes === record.source && message?.swipe_id === record.swipe
        && record.root.isConnected && !record.root.closest('.mes')?.querySelector('.edit_textarea');
}

function plainDialogue(text) {
    const template = document.createElement('template');
    template.innerHTML = markdown.makeHtml(text);
    const element = template.content;
    element.querySelectorAll('script, style, iframe, pre, code').forEach(node => node.remove());
    element.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
    return element.textContent.trim();
}

function prepareSegments(source, rules, speaker, id) {
    return extractDialogue(source, rules, speaker).map(segment => ({
        ...segment, text: plainDialogue(segment.text),
    })).filter(segment => segment.text.length).map((segment, id) => ({ ...segment, id }));
}

async function annotate(record) {
    const key = stableStringify({ source: record.source, segments: record.segments, prompt: EMOTION_PROMPT });
    if (analyses.has(key)) return analyses.get(key);
    const job = (async () => {
        if (composing || analysisRunning) throw new Error('LLM generation is already running');
        analysisRunning = true;
        try {
            const raw = await context().generateRaw({
                systemPrompt: EMOTION_PROMPT,
                prompt: JSON.stringify({ context: record.source, dialogues: record.segments.map(({ id, text, speaker }) => ({ id, text, speaker })) }),
                trimNames: false,
            });
            return applyAnnotations(raw, record.segments);
        } finally {
            analysisRunning = false;
        }
    })();
    analyses.set(key, job);
    // Only retain successful analysis; the next click can retry a failed request.
    try {
        const result = await job;
        if (analyses.size > 100) analyses.delete(analyses.keys().next().value);
        return result;
    } catch (error) {
        if (analyses.get(key) === job) analyses.delete(key);
        throw error;
    }
}

async function getAudio(request, useCache) {
    const key = stableStringify(request);
    if (syntheses.has(key)) return syntheses.get(key);
    const job = (async () => {
        if (useCache) {
            const stored = await cache.get(key);
            if (stored) return stored;
        }
        const response = await post('/api/speech/elevenlabs/synthesize', request);
        const blob = await response.blob();
        if (!blob.size || !blob.type.startsWith('audio/')) {
            throw new Error(`Unexpected synthesis response: ${blob.type}\n${await blob.text()}`);
        }
        if (useCache) await cache.put(key, blob);
        return blob;
    })();
    syntheses.set(key, job);
    try {
        return await job;
    } finally {
        if (syntheses.get(key) === job) syntheses.delete(key);
    }
}

async function play(record, segment, button, plain = false) {
    if (active?.button === button && !plain) {
        stop();
        return;
    }
    stop();
    if (!current(record)) return;
    const ticket = generation;
    const snapshot = structuredClone(settings);
    active = { button, record };
    record.root.querySelector('.ste-voice-error')?.remove();
    const alive = () => ticket === generation && current(record) && settings.enabled;
    let analyzing = false;
    try {
        const initialRequest = buildSpeechRequest(snapshot, segment.speaker, segment.text);
        if (snapshot.emotion && !plain && !['eleven_v3', 'eleven_v4'].includes(initialRequest.request.model_id)) {
            throw new TypeError(`Audio tags require eleven_v3 or eleven_v4; model_id=${initialRequest.request.model_id}`);
        }
        let text = segment.text;
        if (snapshot.emotion && !plain) {
            analyzing = true;
            setButton(button, 'analysis');
            const annotated = await annotate(record);
            if (!alive()) return;
            text = annotated[segment.id];
        }
        analyzing = false;
        const request = buildSpeechRequest(snapshot, segment.speaker, text);
        if (!alive()) return;
        setButton(button, 'generating');
        const blob = await getAudio(request, snapshot.cache);
        if (!alive()) return;
        setButton(button, 'playing');
        await player.play(blob, () => {
            if (alive()) { setButton(button, 'idle'); active = null; }
        }, error => {
            if (alive()) { setButton(button, 'error'); showMessageError(record.root, error); active = null; }
        });
    } catch (error) {
        if (!alive()) return;
        player.stop();
        active = null;
        setButton(button, 'error');
        showMessageError(record.root, error, analyzing ? () => play(record, segment, button, true) : null);
        console.error('[ste-voice]', error);
    }
}

function scan() {
    scheduled = false;
    if (!settingsValid) return;
    const ctx = context();
    if (ctx.streamingProcessor && !ctx.streamingProcessor.isFinished && !ctx.streamingProcessor.isStopped) return;
    const card = cardKey(ctx);
    const rules = Object.hasOwn(settings.cardRules, card) ? settings.cardRules[card] : settings.rules;
    const signature = stableStringify(rules);
    for (const element of document.querySelectorAll('#chat .mes[mesid]')) {
        const id = Number(element.getAttribute('mesid'));
        const message = ctx.chat[id];
        const root = element.querySelector('.mes_text');
        if (!root) continue;
        const old = messages.get(id);
        if (element.querySelector('.edit_textarea')) {
            if (active?.record.id === id) stop();
            continue;
        }
        if (!settings.enabled || !message || message.is_user || message.is_system) {
            root.querySelectorAll('.ste-voice-play, .ste-voice-error').forEach(node => node.remove());
            messages.delete(id);
            continue;
        }
        if (old && old.source === message.mes && old.signature === signature && old.swipe === message.swipe_id
            && old.root === root && current(old) && old.segments.length === root.querySelectorAll('.ste-voice-play').length) continue;
        if (active?.record.id === id) stop();
        const record = { id, source: message.mes, signature, swipe: message.swipe_id, root,
            chatId: ctx.getCurrentChatId(), card, segments: [] };
        messages.set(id, record);
        try {
            record.segments = prepareSegments(message.mes, rules, message.name, id);
            attachButtons(root, record.source, record.segments, (segment, button) => play(record, segment, button));
            for (const button of root.querySelectorAll('.ste-voice-play')) button.dataset.label = button.title;
        } catch (error) {
            showMessageError(root, error);
        }
    }
    for (const [id, record] of messages) {
        if (!current(record)) { if (active?.record === record) stop(); messages.delete(id); }
    }
}

function scheduleScan() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(scan);
}

async function init() {
    const ctx = context();
    if (!ctx.extensionSettings['ste-voice']) ctx.extensionSettings['ste-voice'] = structuredClone(DEFAULT_SETTINGS);
    settings = ctx.extensionSettings['ste-voice'];
    panel = await mountSettings({
        getSettings: () => settings,
        save: draft => {
            stop();
            settings = draft;
            settingsValid = true;
            context().extensionSettings['ste-voice'] = draft;
            context().saveSettingsDebounced();
            messages.clear();
            scheduleScan();
            window.dispatchEvent(new Event('ste-voice:changed'));
        },
        stop,
        clearCache: async () => {
            // Wait for already-issued requests before clearing so late writes cannot refill it.
            await Promise.allSettled([...syntheses.values()]);
            await cache.clear();
        },
        loadVoices: async () => {
            const response = await post('/api/speech/elevenlabs/voices', {});
            const data = await response.json();
            if (!Array.isArray(data.voices)) throw new TypeError('Expected voices array');
            return data.voices;
        },
        readKey: async () => {
            const { findSecret } = await import('/scripts/secrets.js');
            return findSecret(ELEVENLABS_SECRET);
        },
        writeKey: async value => {
            try {
                const { writeSecret } = await import('/scripts/secrets.js');
                if (await writeSecret(ELEVENLABS_SECRET, value, 'STE Voice 导入')) return;
            } catch {
                // Avoid exposing details from the secret write in the settings panel.
            }
            throw new Error('无法确认 ElevenLabs 密钥已保存，请检查酒馆的密钥管理。STE Voice 设置未导入。');
        },
        previewSegments: prepareSegments,
    });
    try {
        validateSettings(settings);
        settingsValid = true;
    } catch (error) {
        const errorPanel = panel.root.querySelector('[data-error]');
        errorPanel.textContent = formatError(error);
        errorPanel.hidden = false;
    }
    const events = ctx.eventTypes;
    for (const event of [events.CHARACTER_MESSAGE_RENDERED, events.MESSAGE_EDITED, events.MESSAGE_UPDATED,
        events.MESSAGE_SWIPED, events.MESSAGE_DELETED, events.MORE_MESSAGES_LOADED]) {
        ctx.eventSource.on(event, () => {
            if (active && !current(active.record)) stop();
            scheduleScan();
        });
    }
    ctx.eventSource.on(events.CHAT_CHANGED, () => {
        stop();
        messages.clear();
        analyses.clear();
        panel.refreshRules();
        scheduleScan();
    });
    ctx.eventSource.on(events.GENERATION_STARTED, () => { composing = true; });
    for (const event of [events.GENERATION_ENDED, events.GENERATION_STOPPED]) {
        ctx.eventSource.on(event, () => { composing = false; scheduleScan(); });
    }
    // Rendering-only changes (themes, display regex, editing) do not always emit
    // a message event. Observe the chat, ignore mutations to our own controls.
    new MutationObserver(records => {
        const external = records.some(record => {
            if (record.target.parentElement?.closest('.ste-voice-play, .ste-voice-error')) return false;
            if (record.target.nodeType === Node.ELEMENT_NODE && record.target.matches('.ste-voice-play, .ste-voice-error')) return false;
            return [...record.addedNodes, ...record.removedNodes].some(node =>
                node.nodeType !== Node.ELEMENT_NODE || !node.matches('.ste-voice-play, .ste-voice-error'));
        });
        if (external) scheduleScan();
    }).observe(document.querySelector('#chat'), { childList: true, subtree: true, characterData: true });
    scheduleScan();
    window.STE_VOICE_API = createVoiceApi(() => settingsValid ? settings : undefined, getAudio);
    window.dispatchEvent(new Event('ste-voice:changed'));
}

const startup = () => init().catch(error => {
    console.error('[ste-voice]', error);
    const panel = document.createElement('pre');
    panel.className = 'ste-voice-settings-error';
    panel.textContent = formatError(error);
    document.querySelector('#extensions_settings2').append(panel);
});

// SillyTavern replays APP_READY for extensions loaded after startup as well.
context().eventSource.once(context().eventTypes.APP_READY, startup);
