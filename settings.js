import { DEFAULT_RULES, buildSpeechRequest, formatError, validateSettings } from './core.js';
import { createBackup, hasElevenLabsKey, readBackup } from './settings-backup.js';
import { getSilencePlayerCompatibility, saveSilencePlayerCompatibility } from './silence-player.js';

export function cardKey(context) {
    if (context.groupId != null) return `group:${context.groupId}`;
    if (context.characterId != null) return `character:${context.characters[context.characterId].avatar}`;
    return null;
}

export async function mountSettings({ getSettings, save, stop, clearCache, loadVoices, previewSegments, readKey, writeKey }) {
    const response = await fetch(new URL('./settings.html', import.meta.url));
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}\n${await response.text()}`);
    const template = document.createElement('template');
    template.innerHTML = await response.text();
    const root = template.content.firstElementChild;
    document.querySelector('#extensions_settings2').append(root);
    const field = name => root.querySelector(`[name="${name}"]`);
    const errorPanel = root.querySelector('[data-error]');
    const status = root.querySelector('[data-status]');
    const importDialog = root.querySelector('.ste-voice-import-dialog');
    importDialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    let editingCard = cardKey(SillyTavern.getContext());
    const ruleFields = Object.keys(DEFAULT_RULES);
    let voices = [];
    let voiceListVersion = 0;
    let transferring = false;
    const backupButtons = root.querySelectorAll('[data-action="export-settings"], [data-action="import-settings"], [data-action="save"], [data-action="inherit-rules"]');

    async function transferSettings(operation) {
        if (transferring) return;
        transferring = true;
        for (const button of backupButtons) button.disabled = true;
        status.textContent = '';
        errorPanel.hidden = true;
        try {
            await operation();
        } catch (error) {
            errorPanel.textContent = formatError(error);
            errorPanel.hidden = false;
        } finally {
            transferring = false;
            for (const button of backupButtons) button.disabled = false;
        }
    }

    async function exportSettings() {
        const saved = structuredClone(getSettings());
        let key;
        if (field('includeElevenLabsKey').checked) {
            try {
                key = await readKey();
            } catch {
                // Export the settings even if the host rejects the key lookup.
            }
            if (!hasElevenLabsKey(key)) {
                toastr.warning('无法读取当前 ElevenLabs 密钥，导出的文件仅包含设置。');
            }
        }
        const backup = createBackup(saved, key);
        const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'ste-voice-settings.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.textContent = '已导出设置';
    }

    async function confirmImport(hasKey) {
        const keyOption = field('importElevenLabsKey');
        importDialog.querySelector('[data-import-key]').hidden = !hasKey;
        keyOption.checked = hasKey;
        importDialog.returnValue = '';
        importDialog.showModal();
        await new Promise(resolve => importDialog.addEventListener('close', resolve, { once: true }));
        return { confirmed: importDialog.returnValue === 'import', importKey: keyOption.checked };
    }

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
        field('silencePlayerCompatibility').checked = getSilencePlayerCompatibility();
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
        if (event.target === field('settingsFile')) {
            const [file] = event.target.files;
            event.target.value = '';
            if (file) void transferSettings(async () => {
                const { settings, elevenLabsKey } = readBackup(await file.text());
                const { confirmed, importKey } = await confirmImport(hasElevenLabsKey(elevenLabsKey));
                if (!confirmed) return;
                if (importKey) {
                    await writeKey(elevenLabsKey);
                    voiceListVersion++;
                    voices = [];
                }
                save(settings);
                refresh();
                status.textContent = importKey ? '已导入设置并启用 ElevenLabs 密钥' : '已导入设置';
            });
        }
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
        if (action === 'import-settings') {
            if (!transferring) field('settingsFile').click();
            return;
        }
        if (action === 'export-settings') {
            await transferSettings(exportSettings);
            return;
        }
        if (transferring && ['save', 'inherit-rules'].includes(action)) return;
        errorPanel.hidden = true;
        status.textContent = '';
        try {
            switch (action) {
                case 'save': {
                    const draft = readDraft();
                    saveSilencePlayerCompatibility(field('silencePlayerCompatibility').checked);
                    save(draft);
                    status.textContent = '已保存';
                    break;
                }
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
                    const version = voiceListVersion;
                    button.disabled = true;
                    status.textContent = '正在读取音色列表…';
                    try {
                        const loadedVoices = await loadVoices();
                        if (version !== voiceListVersion) break;
                        voices = loadedVoices;
                        renderVoiceChoices();
                        status.textContent = `${voices.length} 个音色已载入，请在「默认音色」中选择`;
                    } catch (error) {
                        if (version === voiceListVersion) throw error;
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
