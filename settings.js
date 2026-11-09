import { DEFAULT_RULES, buildSpeechRequest, formatError, validateSettings } from './core.js';

export function cardKey(context) {
    if (context.groupId != null) return `group:${context.groupId}`;
    if (context.characterId != null) return `character:${context.characters[context.characterId].avatar}`;
    return null;
}

export async function mountSettings({ getSettings, save, stop, clearCache, loadVoices, previewSegments }) {
    const response = await fetch(new URL('./settings.html', import.meta.url));
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}\n${await response.text()}`);
    const template = document.createElement('template');
    template.innerHTML = await response.text();
    const root = template.content.firstElementChild;
    document.querySelector('#extensions_settings2').append(root);
    const field = name => root.querySelector(`[name="${name}"]`);
    const errorPanel = root.querySelector('[data-error]');
    const status = root.querySelector('[data-status]');
    let editingCard = cardKey(SillyTavern.getContext());
    const ruleFields = Object.keys(DEFAULT_RULES);
    let voices = [];

    function renderVoiceChoices() {
        const select = field('voiceChoice');
        const manual = select.value === '@manual';
        const voiceId = field('voiceId').value;
        const options = [new Option(voices.length ? '请选择音色' : '先读取音色列表', '')];
        for (const voice of voices) options.push(new Option(`${voice.name} · ${voice.voice_id}`, voice.voice_id));
        if (voiceId && !voices.some(voice => voice.voice_id === voiceId)) {
            options.push(new Option(`当前音色 · ${voiceId}`, voiceId));
        }
        options.push(new Option('手动填写音色 ID', '@manual'));
        select.replaceChildren(...options);
        select.value = manual ? '@manual' : voiceId;
        root.querySelector('[data-manual-voice]').hidden = select.value !== '@manual';
    }

    function showRules() {
        const context = SillyTavern.getContext();
        editingCard = cardKey(context);
        root.querySelector('[data-card-label]').textContent = editingCard ? `${context.name2} · ${editingCard}` : '尚未打开角色卡或群聊';
        const settings = getSettings();
        const rules = field('ruleScope').value === 'card' && Object.hasOwn(settings.cardRules, editingCard)
            ? settings.cardRules[editingCard] : settings.rules;
        for (const key of ruleFields) field(key).value = rules[key];
    }

    function refresh() {
        const settings = getSettings();
        for (const key of ['enabled', 'emotion', 'cache']) field(key).checked = settings[key];
        for (const key of ['voiceId', 'overrides', 'speakers']) field(key).value = settings[key];
        const modelSelect = field('model');
        if (![...modelSelect.options].some(option => option.value === settings.model)) {
            modelSelect.add(new Option(`当前模型 · ${settings.model}`, settings.model));
        }
        modelSelect.value = settings.model;
        renderVoiceChoices();
        showRules();
    }

    function readDraft() {
        const draft = structuredClone(getSettings());
        for (const key of ['enabled', 'emotion', 'cache']) draft[key] = field(key).checked;
        for (const key of ['voiceId', 'model', 'overrides', 'speakers']) draft[key] = field(key).value;
        const rules = Object.fromEntries(ruleFields.map(key => [key, field(key).value]));
        if (field('ruleScope').value === 'card') {
            if (!editingCard) throw new Error('No active character or group');
            if (editingCard !== cardKey(SillyTavern.getContext())) throw new Error('Active character changed; reload extraction rules');
            draft.cardRules[editingCard] = rules;
        } else draft.rules = rules;
        validateSettings(draft);
        return draft;
    }

    root.addEventListener('change', event => {
        if (event.target === field('ruleScope')) showRules();
        if (event.target === field('voiceChoice')) {
            const manual = event.target.value === '@manual';
            if (!manual) field('voiceId').value = event.target.value;
            root.querySelector('[data-manual-voice]').hidden = !manual;
        }
    });
    root.addEventListener('click', async event => {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (!action) return;
        errorPanel.hidden = true;
        status.textContent = '';
        try {
            switch (action) {
                case 'save':
                    save(readDraft());
                    status.textContent = '已保存';
                    break;
                case 'stop':
                    stop();
                    break;
                case 'clear-cache':
                    stop();
                    await clearCache();
                    status.textContent = '语音缓存已清空';
                    break;
                case 'voices': {
                    const button = root.querySelector('[data-action="voices"]');
                    button.disabled = true;
                    status.textContent = '正在读取音色列表…';
                    try {
                        voices = await loadVoices();
                        renderVoiceChoices();
                        status.textContent = `${voices.length} 个音色已载入，请在「默认音色」中选择`;
                    } finally {
                        button.disabled = false;
                    }
                    break;
                }
                case 'reset-rules':
                    for (const key of ruleFields) field(key).value = DEFAULT_RULES[key];
                    status.textContent = '规则已填入，点击保存后生效';
                    break;
                case 'inherit-rules': {
                    const key = cardKey(SillyTavern.getContext());
                    if (!key) throw new Error('No active character or group');
                    const draft = structuredClone(getSettings());
                    delete draft.cardRules[key];
                    save(draft);
                    showRules();
                    status.textContent = '当前角色卡已跟随全局规则';
                    break;
                }
                case 'preview': {
                    const draft = readDraft();
                    const context = SillyTavern.getContext();
                    const source = field('previewText').value || context.chat.findLast(message => !message.is_user && !message.is_system)?.mes || '';
                    const speaker = field('previewSpeaker').value || context.name2;
                    const rules = Object.fromEntries(ruleFields.map(key => [key, field(key).value]));
                    const segments = previewSegments(source, rules, speaker);
                    root.querySelector('[data-preview]').textContent = JSON.stringify(segments.map(segment => ({
                        id: segment.id, speaker: segment.speaker, text: segment.text,
                        endpoint: '/api/speech/elevenlabs/synthesize',
                        body: buildSpeechRequest(draft, segment.speaker, segment.text),
                    })), null, 2);
                    if (!segments.length) status.textContent = '未匹配到台词';
                    else status.textContent = '预览未调用 LLM 或语音 API；情感标签在点击时分析';
                    break;
                }
            }
        } catch (error) {
            status.textContent = '';
            errorPanel.textContent = formatError(error);
            errorPanel.hidden = false;
        }
    });
    refresh();
    return { refreshRules: showRules, readDraft, root };
}
