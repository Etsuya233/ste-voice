import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const requests = [];
function wav() {
    const samples = 16000;
    const data = Buffer.alloc(44 + samples * 2);
    data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
    data.write('data', 36); data.writeUInt32LE(samples * 2, 40);
    return data;
}
const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/test-reset' && req.method === 'POST') {
            requests.length = 0; res.end('OK'); return;
        }
        if (url.pathname === '/lib.js') {
            res.setHeader('Content-Type', 'text/javascript'); res.end('export const showdown = window.showdown;'); return;
        }
        if (url.pathname === '/test-showdown.js') {
            const hostRoot = process.env.ST_ROOT || resolve(root, '../../SillyTavern');
            res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(resolve(hostRoot, 'node_modules/showdown/dist/showdown.js'))); return;
        }
        if (url.pathname === '/test-requests') {
            res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(requests)); return;
        }
        if (url.pathname === '/scripts/extensions/third-party/Extension-Silence/silence.m4a') {
            res.setHeader('Content-Type', 'audio/wav'); res.end(wav()); return;
        }
        if (url.pathname.startsWith('/api/speech/elevenlabs/')) {
            let body = '';
            for await (const part of req) body += part;
            const data = JSON.parse(body);
            requests.push({ path: url.pathname, body: data });
            if (url.pathname.endsWith('/voices')) {
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ voices: [{ voice_id: 'fixtureVoice', name: '测试音色' }, { voice_id: 'otherFixtureVoice', name: '另一音色' }] })); return;
            }
            if (data.voiceId === 'errorVoice') {
                res.writeHead(422, { 'Content-Type': 'application/json' });
                res.end('{"detail":{"status":"invalid_voice_settings","message":"original upstream error <b>not HTML</b>"}}'); return;
            }
            await new Promise(resolve => setTimeout(resolve, 350));
            res.setHeader('Content-Type', 'audio/wav'); res.end(wav()); return;
        }
        const path = resolve(root, `.${url.pathname === '/' ? '/tests/fixture.html' : decodeURIComponent(url.pathname)}`);
        if (!path.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error('Invalid file path');
        const content = await readFile(path);
        res.setHeader('Content-Type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }[extname(path)] || 'text/plain; charset=utf-8');
        res.end(content);
    } catch (error) { res.writeHead(500); res.end(String(error)); }
});
server.listen(18746, '127.0.0.1', () => process.stdout.write('STE Voice fixture: http://127.0.0.1:18746\n'));
