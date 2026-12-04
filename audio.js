import { pauseSilencePlayer } from './silence-player.js';

export class AudioCache {
    constructor(name = 'ste-voice-audio', maxBytes = 100 * 1024 * 1024) {
        this.name = name;
        this.maxBytes = maxBytes;
        this.connection = null;
    }

    open() {
        if (!this.connection) {
            this.connection = new Promise((resolve, reject) => {
                const request = indexedDB.open(this.name, 1);
                request.onupgradeneeded = () => request.result.createObjectStore('audio', { keyPath: 'key' });
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        }
        return this.connection;
    }

    async get(key) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('audio', 'readonly');
            const request = tx.objectStore('audio').get(key);
            tx.oncomplete = () => resolve(request.result?.blob);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }

    async put(key, blob) {
        if (blob.size > this.maxBytes) throw new RangeError(`Audio exceeds cache limit (${this.maxBytes} bytes)`);
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('audio', 'readwrite');
            const store = tx.objectStore('audio');
            store.put({ key, blob, bytes: blob.size, time: Date.now() });
            const entries = [];
            let total = 0;
            const cursor = store.openCursor();
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (row) {
                    entries.push({ key: row.key, bytes: row.value.bytes, time: row.value.time });
                    total += row.value.bytes;
                    row.continue();
                    return;
                }
                for (const entry of entries.sort((a, b) => a.time - b.time)) {
                    if (total <= this.maxBytes) break;
                    if (entry.key === key) continue;
                    store.delete(entry.key);
                    total -= entry.bytes;
                }
            };
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }

    async clear() {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('audio', 'readwrite');
            tx.objectStore('audio').clear();
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }
}

export class AudioPlayer {
    constructor() {
        this.audio = null;
        this.url = null;
        this.resumeSilencePlayer = null;
    }

    stop() {
        const resume = this.resumeSilencePlayer;
        this.resumeSilencePlayer = null;
        if (this.audio) {
            this.audio.pause();
            this.audio.removeAttribute('src');
            this.audio.load();
            this.audio = null;
        }
        if (this.url) URL.revokeObjectURL(this.url);
        this.url = null;
        void resume?.();
    }

    async play(blob, onEnded, onError) {
        this.stop();
        this.url = URL.createObjectURL(blob);
        const audio = new Audio(this.url);
        this.audio = audio;
        audio.onended = () => {
            if (this.audio !== audio) return;
            this.stop();
            onEnded();
        };
        audio.onerror = () => {
            if (this.audio !== audio) return;
            const error = audio.error;
            this.stop();
            onError(error);
        };
        try {
            this.resumeSilencePlayer = pauseSilencePlayer();
            await audio.play();
        } catch (error) {
            if (this.audio === audio) this.stop();
            throw error;
        }
    }
}
