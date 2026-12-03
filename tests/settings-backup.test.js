import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../core.js';
import { createBackup, readBackup } from '../settings-backup.js';

test('backup round-trips saved settings and original rule keys with an optional secret', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.cache = false;
    settings.cardRules['character:测试.头像.png'] = { ...settings.rules, flags: 'g' };
    settings.cardRules['group:42'] = { ...settings.rules, pattern: '(test)' };
    const backup = createBackup(settings);
    assert.equal(Object.hasOwn(backup, 'elevenLabsKey'), false);
    assert.deepEqual(readBackup(JSON.stringify(backup)).settings, settings);
    assert.deepEqual(readBackup(JSON.stringify(createBackup(settings, 'fixture-secret'))), {
        settings, elevenLabsKey: 'fixture-secret',
    });
});

test('backup rejects foreign formats, versions, malformed settings and invalid rules', () => {
    const cases = [
        [backup => { backup.format = 'other'; }, /备份/],
        [backup => { backup.version++; }, /版本/],
        [backup => { delete backup.settings.cache; }, /cache/],
        [backup => { backup.settings.enabled = 'true'; }, /enabled/],
        [backup => { backup.settings.cardRules = []; }, /cardRules/],
        [backup => { backup.settings.cardRules['group:42'] = { ...backup.settings.rules, flags: false }; }, /flags/],
        [backup => { backup.elevenLabsKey = ' '; }, /密钥/],
        [backup => { backup.settings.overrides = '[]'; }, /JSON object/],
        [backup => { backup.settings.rules.pattern = '['; }, /regular expression/i],
    ];
    for (const [change, expectedError] of cases) {
        const backup = createBackup(structuredClone(DEFAULT_SETTINGS));
        change(backup);
        assert.throws(() => readBackup(JSON.stringify(backup)), expectedError);
    }
});
