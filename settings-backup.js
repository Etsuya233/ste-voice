import { DEFAULT_RULES, DEFAULT_SETTINGS, parseObject, validateSettings } from './core.js';

const FORMAT = 'ste-voice-settings';
const VERSION = 1;

export function hasElevenLabsKey(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

export function createBackup(settings, elevenLabsKey) {
    const backup = {
        format: FORMAT,
        version: VERSION,
        settings: Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => [key, settings[key] ?? fallback])),
    };
    if (hasElevenLabsKey(elevenLabsKey)) backup.elevenLabsKey = elevenLabsKey;
    return backup;
}

function readFields(value, defaults, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} 必须是对象`);
    return Object.fromEntries(Object.entries(defaults).map(([key, example]) => {
        const field = value[key];
        if (!Object.hasOwn(value, key) || typeof field !== typeof example) throw new TypeError(`${label}.${key} 缺失或类型错误`);
        return [key, field];
    }));
}

export function readBackup(text) {
    let backup;
    try {
        backup = parseObject(text);
    } catch {
        throw new TypeError('请选择包含 JSON 对象的 STE Voice 备份文件');
    }
    if (backup.format !== FORMAT) throw new TypeError('文件不是 STE Voice 设置备份');
    if (backup.version !== VERSION) throw new TypeError('不支持此 STE Voice 设置备份版本');

    const settings = readFields(backup.settings, DEFAULT_SETTINGS, 'settings');
    settings.rules = readFields(settings.rules, DEFAULT_RULES, 'settings.rules');
    if (!settings.cardRules || Array.isArray(settings.cardRules)) throw new TypeError('settings.cardRules 必须是对象');
    settings.cardRules = Object.fromEntries(Object.entries(settings.cardRules).map(([key, rules]) => {
        if (!/^(character|group):.+$/s.test(key)) throw new TypeError('角色卡或群聊规则键无效');
        return [key, readFields(rules, DEFAULT_RULES, 'settings.cardRules')];
    }));
    if (Object.hasOwn(backup, 'elevenLabsKey') && !hasElevenLabsKey(backup.elevenLabsKey)) {
        throw new TypeError('ElevenLabs 密钥必须是非空字符串');
    }
    validateSettings(settings);
    return { settings, elevenLabsKey: backup.elevenLabsKey };
}
