import { DEFAULT_SETTINGS } from '../core.js';
import { AudioCache } from '../audio.js';
import { attachButtons } from '../dom.js';

const eventNames = ['APP_READY', 'CHARACTER_MESSAGE_RENDERED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MORE_MESSAGES_LOADED', 'CHAT_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED'];
const listeners = new Map();
const eventSource = {
    on(name, callback) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(callback);
    },
    once(name, callback) {
        const once = (...args) => {
            listeners.set(name, listeners.get(name).filter(item => item !== once));
            return callback(...args);
        };
        this.on(name, once);
    },
    async emit(name, ...args) { for (const listener of [...(listeners.get(name) || [])]) await listener(...args); },
};
const original = '她说：“别**担心**，我在这里。”又说：「你好👋。」最后重复：“你好👋。”';
const llmCalls = [];
let malformedEmotion = false;
let llmDelay = 0;
const ctx = {
    eventSource, eventTypes: Object.fromEntries(eventNames.map(name => [name, name])),
    extensionSettings: { 'ste-voice': { ...structuredClone(DEFAULT_SETTINGS), voiceId: 'fixtureVoice' } },
    characters: [{ avatar: 'test.png' }], characterId: 0, groupId: null, name2: '小雨', chatId: 'fixture-chat',
    getCurrentChatId: () => ctx.chatId,
    saveSettingsDebounced() {},
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    chat: [{ mes: original, name: '小雨', is_user: false, swipe_id: 0 }],
    async generateRaw(params) {
        const input = JSON.parse(params.prompt);
        llmCalls.push(input);
        if (llmDelay) await delay(llmDelay);
        if (malformedEmotion) return 'not JSON from LLM';
        return JSON.stringify({ segments: input.dialogues.map(({ id }, index) => ({ id, tags: index ? [] : [{ offset: 0, tag: 'whispers' }] })) });
    },
};
window.SillyTavern = { getContext: () => ctx };
const markdown = new showdown.Converter();
function render(displayText = text => text) {
    document.querySelector('#chat').innerHTML = ctx.chat.map((message, id) => `<div class="mes" mesid="${id}"><b>${message.name}</b><div class="mes_text">${markdown.makeHtml(displayText(message.mes))}</div></div>`).join('');
}
render();
// Background tabs may throttle polling past the entire short WAV playback.
// Observe state transitions so a completed playback still counts as started.
const playbackCounts = new WeakMap();
new MutationObserver(records => {
    for (const record of records) {
        if (record.oldValue === 'playing' || record.target.dataset.state === 'playing') {
            playbackCounts.set(record.target, (playbackCounts.get(record.target) || 0) + 1);
        }
    }
}).observe(document.querySelector('#chat'), { attributes: true, subtree: true, attributeOldValue: true, attributeFilter: ['data-state'] });
await import('../index.js');
await eventSource.emit('APP_READY');

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function until(check, name) {
    const end = Date.now() + 6000;
    while (!check()) {
        if (Date.now() > end) throw new Error(`Timeout: ${name}`);
        await delay(20);
    }
}
function assert(condition, description) { if (!condition) throw new Error(description); }
const results = [];
function passed(description) {
    results.push(`PASS ${description}`);
    document.querySelector('#test-result').textContent = results.join('\n');
}
const root = () => document.querySelector('#ste-voice-settings');
const field = name => root().querySelector(`[name="${name}"]`);
const buttons = () => [...document.querySelectorAll('#chat .ste-voice-play')];
async function action(name) {
    root().querySelector(`[data-action="${name}"]`).click();
    await delay(60);
}
async function save() {
    const previousButton = buttons()[0];
    await action('save');
    assert(root().querySelector('[data-error]').hidden, root().querySelector('[data-error]').textContent);
    await until(() => buttons().length === 3 && buttons()[0] !== previousButton, 'fresh dialogue controls after save');
}
async function requests() { return (await (await fetch('/test-requests')).json()).filter(item => item.path.endsWith('/synthesize')); }
async function playAndFinish(index = 0) {
    const button = buttons()[index];
    const previous = playbackCounts.get(button) || 0;
    button.click();
    await until(() => (playbackCounts.get(button) || 0) > previous || button.dataset.state === 'error', 'audio started');
    assert(buttons()[index].dataset.state !== 'error', document.querySelector('.ste-voice-error')?.textContent);
    await until(() => buttons()[index]?.dataset.state === 'idle', 'audio ended');
}

async function checkSilencePlayer() {
    const option = field('silencePlayerCompatibility');
    assert(option instanceof HTMLInputElement && !option.checked, 'Silence Player compatibility defaults to off');
    const silence = new Audio('/scripts/extensions/third-party/Extension-Silence/silence.m4a');
    silence.loop = true;
    document.body.append(silence);
    const playback = HTMLMediaElement.prototype.play;
    let pauses = 0;
    silence.addEventListener('pause', () => pauses++);
    const handingOff = index => buttons()[index].dataset.state === 'playing' && silence.paused;
    try {
        await silence.play();
        await playAndFinish();
        assert(pauses === 0, 'Compatibility off leaves Silence Player alone');

        option.checked = true;
        field('overrides').value = '{"seed":702}';
        await save();
        assert(localStorage.getItem('ste-voice:silence-player-compatibility') === 'true', 'Preference saved locally');
        assert(!Object.hasOwn(ctx.extensionSettings['ste-voice'], option.name), 'Preference stays out of account settings');
        buttons()[0].click();
        await until(() => buttons()[0].dataset.state === 'generating', 'uncached speech is generating');
        assert(!silence.paused, 'Silence Player keeps playing during synthesis');
        await until(() => handingOff(0), 'speech takes over from Silence Player');
        await until(() => buttons()[0].dataset.state === 'idle' && !silence.paused, 'natural end restores Silence Player');

        buttons()[0].click();
        await until(() => handingOff(0), 'first speech takes over');
        buttons()[1].click();
        assert(!silence.paused, 'Switching speech returns the player while waiting for the next clip');
        await until(() => handingOff(1), 'replacement speech takes over');
        await action('stop');
        assert(!silence.paused, 'Manual stop restores Silence Player');

        buttons()[0].click();
        await until(() => handingOff(0), 'speech before chat switch');
        const beforeChatSwitch = buttons()[0];
        await eventSource.emit('CHAT_CHANGED');
        await until(() => buttons()[0] !== beforeChatSwitch && buttons().every(button => button.dataset.state === 'idle'), 'chat switch stops speech');
        assert(!silence.paused, 'Chat switch restores Silence Player');

        const voiceError = new DOMException('Fixture denied Voice playback', 'NotAllowedError');
        HTMLMediaElement.prototype.play = function () {
            return this.src.startsWith('blob:') ? Promise.reject(voiceError) : playback.call(this);
        };
        buttons()[0].click();
        await until(() => buttons()[0].dataset.state === 'error', 'Voice playback fails');
        assert(!silence.paused, 'Rejected Voice playback restores Silence Player');
        HTMLMediaElement.prototype.play = playback;

        buttons()[0].click();
        await until(() => handingOff(0), 'speech before manual Silence Player controls');
        await silence.play();
        silence.pause();
        await action('stop');
        assert(silence.paused, 'Manual play and pause during speech take precedence over automatic restore');

        silence.pause();
        await playAndFinish();
        assert(silence.paused, 'A previously paused Silence Player stays paused');

        await silence.play();
        buttons()[0].click();
        await until(() => handingOff(0), 'speech before blocked restoration');
        const warnings = [];
        const originalToastr = window.toastr;
        let hidden = true;
        let attempts = 0;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        window.toastr = { warning: message => warnings.push(message) };
        silence.play = () => {
            attempts++;
            return Promise.reject(new DOMException('Fixture denied Silence Player playback', 'NotAllowedError'));
        };
        try {
            await action('stop');
            assert(attempts === 1 && warnings.length === 0, 'Blocked restore is attempted once and defers the warning while hidden');
            hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            assert(warnings.length === 1 && warnings[0].includes('Silence Player'), 'Returning to the foreground shows the recovery instruction');
        } finally {
            delete silence.play;
            window.toastr = originalToastr;
            delete document.hidden;
        }
    } finally {
        HTMLMediaElement.prototype.play = playback;
        option.checked = false;
        await action('save');
        silence.pause();
        silence.remove();
    }
}

document.querySelector('#run-tests').addEventListener('click', async () => {
    document.querySelector('#run-tests').disabled = true;
    try {
        await fetch('/test-reset', { method: 'POST' });
        await until(() => buttons().length === 3, 'initial dialogue controls');
        assert(field('voiceChoice') instanceof HTMLSelectElement, 'Default voice must be a real single-select dropdown');
        assert(field('model') instanceof HTMLSelectElement, 'Model must be a real single-select dropdown');
        await action('clear-cache');
        assert((await requests()).length === 0 && llmCalls.length === 0, 'No requests before click');
        assert(document.querySelector('#chat strong').textContent === '担心', 'Markdown node preserved');
        assert(document.querySelectorAll('#chat q').length === 0, 'Fixture remains original Markdown DOM');
        assert(buttons().map(button => button.previousSibling.textContent.at(-1)).join('') === '”」”', 'Buttons follow closing quotes');
        const quoted = document.createElement('p');
        quoted.innerHTML = '<q>“别<strong>担心</strong>。”</q>';
        attachButtons(quoted, '“别**担心**。”', [{ id: 0, speaker: '小雨', text: '别担心。', start: 1, end: 9 }], () => {});
        assert(quoted.lastElementChild.matches('q + .ste-voice-play'), 'Button sits outside the host quote element');
        passed('收到消息仅提取台词；Markdown 节点保留；重复台词分别挂载');

        ctx.chat.push({ mes: '她刚走到门口。\n\n她说：<q>「 **走** 」</q>\n\n她想走近一点。\n\n又说：「走」', name: '小雨', is_user: false, swipe_id: 0 });
        render();
        await eventSource.emit('CHARACTER_MESSAGE_RENDERED');
        await until(() => buttons().length === 5, 'short dialogue controls');
        const paragraphs = [...document.querySelectorAll('.mes[mesid="1"] .mes_text p')];
        assert(!paragraphs[0].querySelector('.ste-voice-play') && !paragraphs[2].querySelector('.ste-voice-play'), 'Short dialogue buttons must skip identical words in narration');
        assert(paragraphs[1].querySelector('q + .ste-voice-play') && paragraphs[3].querySelector('.ste-voice-play')?.previousSibling.textContent.endsWith('」'), 'Repeated short dialogue buttons follow both quotes');
        ctx.chat.pop();
        render();
        await eventSource.emit('MESSAGE_DELETED');
        await until(() => buttons().length === 3, 'original dialogue controls restored');
        passed('单字台词与旁白重字时，按钮跟随各处台词');

        assert(!root().querySelector('[data-action="models"]'), 'Model selector needs no model catalog endpoint');
        assert(field('model').options.length === 9 && field('model').value === 'eleven_v3', 'Built-in models keep configured selection');
        assert(field('model').querySelector('option[value="eleven_v4"]').textContent === 'Eleven v4 · eleven_v4', 'Model label shows name and ID');
        field('model').value = 'eleven_v4';
        await save();
        assert(ctx.extensionSettings['ste-voice'].model === 'eleven_v4', 'Selected model is saved');
        await action('preview');
        assert(JSON.parse(root().querySelector('[data-preview]').textContent)[0].body.request.model_id === 'eleven_v4', 'Selected model reaches final request');
        field('model').value = 'eleven_v3';
        await save();
        passed('模型原生单选、内置列表、保留选择、保存后进入请求；无需服务端配套');

        await playAndFinish();
        const first = await requests();
        assert(first.length === 1, 'First click issues one request');
        assert(first[0].body.request.text === '别担心，我在这里。', 'Markdown removed from speech');
        await playAndFinish();
        assert((await requests()).length === 1, 'Replay used IndexedDB');
        passed('首次点击合成，重复点击播放缓存；合成文字去除 Markdown');

        const tagged = '等一下。\n\n她说：<q>“[curious] 等一下[clears throat]。”</q>\n\n又说：“[whispers]等一下[clears throat]。”\n\n最后说：“请看[附件]。”';
        ctx.chat.push({ mes: tagged, name: '小雨', is_user: false, swipe_id: 0 });
        render(text => text.replace(/\[(?:curious|clears throat)\]/g, ''));
        await eventSource.emit('CHARACTER_MESSAGE_RENDERED');
        const taggedRoot = document.querySelector('.mes[mesid="1"] .mes_text');
        await until(() => taggedRoot.querySelector('.ste-voice-error') || buttons().length === 6, 'tagged dialogue controls');
        assert(!taggedRoot.querySelector('.ste-voice-error'), taggedRoot.querySelector('.ste-voice-error')?.textContent);
        const taggedParagraphs = [...taggedRoot.querySelectorAll('p')];
        assert(!taggedParagraphs[0].querySelector('.ste-voice-play'), 'A hidden tag does not move the button to narration');
        const hiddenTagButton = taggedParagraphs[1].querySelector('q + .ste-voice-play');
        assert(hiddenTagButton && !hiddenTagButton.title.includes('[curious]'), 'Button follows the quote and keeps the tags hidden');
        assert(taggedParagraphs[2].querySelector('.ste-voice-play')?.dataset.segment === '1', 'Button follows the next quote with a visible tag');
        assert(taggedParagraphs[3].textContent.includes('[附件]') && taggedParagraphs[3].querySelector('.ste-voice-play'), 'Ordinary brackets still match');
        await playAndFinish(3);
        assert((await requests()).at(-1).body.request.text === '[curious] 等一下[clears throat]。', 'Original audio tags reach synthesis');
        assert(ctx.chat[1].mes === tagged, 'Original tagged dialogue stays in the chat record');
        ctx.chat.pop();
        render();
        await eventSource.emit('MESSAGE_DELETED');
        await until(() => buttons().length === 3, 'original controls after tagged dialogue');
        passed('显示正则隐藏标签后，播放按钮仍跟随台词，语音请求保留原始标签');

        field('overrides').value = '{"voice_id":"globalVoice","seed":7,"voice_settings":{"stability":0.5,"similarity_boost":0.8}}';
        field('speakers').value = '{"小雨":{"voice_id":"speakerVoice","voice_settings":{"stability":1}}}';
        await save();
        await playAndFinish();
        const overridden = (await requests()).at(-1).body;
        assert(overridden.voiceId === 'speakerVoice' && overridden.request.seed === 7 && overridden.request.voice_settings.similarity_boost === .8 && overridden.request.voice_settings.stability === 1, 'Override precedence and nested merge');
        assert(!Object.hasOwn(overridden.request, 'voice_id'), 'Path voice omitted from upstream body');
        passed('全局/角色 JSON 深合并；音色使用路径参数；改参数生成新缓存');

        field('emotion').checked = true;
        await save();
        await playAndFinish();
        assert(llmCalls.length === 1, 'One analysis request');
        assert((await requests()).at(-1).body.request.text === '[whispers] 别担心，我在这里。', 'Audio tags applied');
        await playAndFinish(1);
        assert(llmCalls.length === 1, 'Other sentence reuses same analysis');
        assert(ctx.chat[0].mes === original, 'Original source remains unchanged');
        passed('情感开启后才请求 LLM；整条消息只分析一次；聊天原文未变');

        field('overrides').value = '{bad JSON';
        await action('save');
        assert(!root().querySelector('[data-error]').hidden && root().querySelector('[data-error]').textContent.includes('SyntaxError'), 'Raw JSON parse error');
        field('overrides').value = '{}';
        field('speakers').value = '{"小雨":{"voice_id":"errorVoice"}}';
        field('emotion').checked = false;
        await save();
        buttons()[0].click();
        await until(() => buttons()[0]?.dataset.state === 'error', 'raw HTTP error');
        const upstreamError = document.querySelector('.ste-voice-error pre');
        assert(upstreamError.textContent.includes('HTTP 422') && upstreamError.textContent.includes('original upstream error <b>not HTML</b>') && upstreamError.children.length === 0, 'Exact upstream error as text');
        passed('JSON 原始异常及 HTTP 状态/响应原样可见，错误内容不解释成 HTML');

        field('speakers').value = '{}';
        field('emotion').checked = true;
        await save();
        malformedEmotion = true;
        const beforeEmotionReset = buttons()[0];
        await eventSource.emit('CHAT_CHANGED');
        await until(() => buttons().length === 3 && buttons()[0] !== beforeEmotionReset, 'fresh chat controls restored');
        buttons()[0].click();
        await until(() => document.querySelector('.ste-voice-error button'), 'manual plain retry');
        assert(document.querySelector('.ste-voice-error pre').textContent.includes('SyntaxError'), 'Raw LLM parse error');
        const plainButton = buttons()[0];
        const beforePlainPlayback = playbackCounts.get(plainButton) || 0;
        document.querySelector('.ste-voice-error button').click();
        await until(() => (playbackCounts.get(plainButton) || 0) > beforePlainPlayback, 'plain retry starts');
        await action('stop');
        malformedEmotion = false;
        passed('LLM 格式错误暴露；可明确跳过情感标注朗读原文');

        field('emotion').checked = false;
        field('overrides').value = '{"seed":99}';
        await save();
        const before = (await requests()).length;
        buttons()[0].click();
        await delay(50);
        await action('stop');
        const pendingButton = buttons()[0];
        const previousPlayback = playbackCounts.get(pendingButton) || 0;
        buttons()[0].click();
        await until(() => (playbackCounts.get(pendingButton) || 0) > previousPlayback, 'shared in-flight speech');
        await action('stop');
        assert((await requests()).length === before + 1, 'Concurrent same request deduplicated');
        passed('生成中停止再点复用进行中的同一请求，不重复合成');

        field('overrides').value = '{"seed":100}';
        await save();
        buttons()[0].click();
        await delay(80);
        ctx.chat[0].mes = '换了版本：“新的台词。”';
        ctx.chat[0].swipe_id++;
        render();
        await eventSource.emit('MESSAGE_SWIPED');
        await until(() => buttons().length === 1 && buttons()[0].dataset.state === 'idle', 'swipe renders replacement controls');
        assert(buttons().length === 1 && buttons()[0].dataset.state === 'idle', 'Swipe invalidates pending playback');
        ctx.chat[0].mes = original;
        render();
        await eventSource.emit('MESSAGE_EDITED');
        await until(() => buttons().length === 3, 'edit regenerates controls');
        passed('重 roll 时旧请求不串音；编辑后重新识别台词');

        field('emotion').checked = true;
        await save();
        const beforeAnalysisReset = buttons()[0];
        await eventSource.emit('CHAT_CHANGED');
        await until(() => buttons()[0] !== beforeAnalysisReset, 'fresh controls for pending analysis');
        llmDelay = 300;
        buttons()[0].click();
        await delay(50);
        ctx.chatId = 'another-chat';
        await eventSource.emit('CHAT_CHANGED');
        await delay(500);
        assert(buttons().every(button => button.dataset.state === 'idle'), 'Switch during analysis prevents speech');
        llmDelay = 0;
        passed('LLM 分析过程中切换聊天，旧分析不触发语音');

        field('ruleScope').value = 'card';
        field('ruleScope').dispatchEvent(new Event('change', { bubbles: true }));
        field('pattern').value = '“([^”]+)”';
        field('textGroup').value = '1';
        await action('save');
        await until(() => buttons().length === 2, 'card extraction override');
        assert(ctx.extensionSettings['ste-voice'].cardRules['character:test.png'].textGroup === '1', 'Card rules persist');
        await action('inherit-rules');
        await until(() => buttons().length === 3, 'inherit global extraction');
        passed('角色卡单独保存提取规则，可恢复跟随全局');

        const smallCache = new AudioCache('ste-voice-test-eviction', 6);
        await smallCache.clear();
        await smallCache.put('a', new Blob(['aaaa']));
        await delay(5);
        await smallCache.put('b', new Blob(['bbbb']));
        assert(await smallCache.get('a') === undefined && (await smallCache.get('b')).size === 4, 'Bounded cache eviction');
        await smallCache.clear();
        passed('IndexedDB 缓存容量上限及旧音频清理');

        field('emotion').checked = false;
        field('previewText').value = '小雨说：“预览这句。”';
        await action('preview');
        const preview = JSON.parse(root().querySelector('[data-preview]').textContent);
        assert(preview[0].body.request.text === '预览这句。', 'Final request preview');
        const loadVoicesButton = root().querySelector('[data-action="voices"]');
        loadVoicesButton.click();
        assert(loadVoicesButton.disabled && root().querySelector('[data-status]').textContent === '正在读取音色列表…', 'Voice request exposes pending state and prevents duplicate clicks');
        await until(() => field('voiceChoice').querySelector('option[value="fixtureVoice"]')?.textContent.includes('测试音色'), 'voice list loaded');
        assert(!loadVoicesButton.disabled, 'Voice selector request completes and unlocks refresh');
        assert(field('voiceChoice').querySelector('option[value="fixtureVoice"]').textContent.includes('fixtureVoice'), 'Voice label includes name and ID');
        passed('最终请求预览及音色列表读取');

        field('voiceChoice').value = 'otherFixtureVoice';
        field('voiceChoice').dispatchEvent(new Event('change', { bubbles: true }));
        assert(field('voiceId').value === 'otherFixtureVoice', 'Dropdown selection updates actual request voice');
        assert(root().querySelector('[data-manual-voice]').hidden, 'Manual ID hidden for listed selection');
        await save();
        assert(ctx.extensionSettings['ste-voice'].voiceId === 'otherFixtureVoice', 'Selected dropdown voice saved');
        field('voiceChoice').value = '@manual';
        field('voiceChoice').dispatchEvent(new Event('change', { bubbles: true }));
        assert(!root().querySelector('[data-manual-voice]').hidden, 'Manual ID entry explicitly selectable');
        field('voiceId').value = 'manualFixtureVoice';
        await save();
        await action('voices');
        await until(() => root().querySelector('[data-status]').textContent.includes('个音色已载入'), 'refresh voice options');
        assert(field('voiceChoice').value === '@manual' && field('voiceId').value === 'manualFixtureVoice', 'Refreshing voices preserves manual choice and ID');
        passed('音色使用原生单选下拉框；选择正确保存；手动 ID 在刷新列表后保留');

        await checkSilencePlayer();
        passed('Silence Player 开关仅在本机生效，朗读结束、停止、切换和播放失败均归还播放器');

        document.querySelector('#test-result').textContent += `\n\n${results.length} / ${results.length} PASS · 模拟接口，未调用真实 LLM 或付费语音服务`;
        document.title = `STE Voice — ${results.length} tests passed`;
        document.querySelector('#test-result').dataset.done = 'true';
    } catch (error) {
        document.querySelector('#test-result').textContent += `\nFAIL ${error.stack}`;
        document.title = 'STE Voice — TEST FAILED';
        console.error(error);
    }
});
