const preferenceKey = 'ste-voice:silence-player-compatibility';
const selector = 'audio[src="/scripts/extensions/third-party/Extension-Silence/silence.m4a"]';

export function getSilencePlayerCompatibility() {
    try {
        return localStorage.getItem(preferenceKey) === 'true';
    } catch {
        return false;
    }
}

export function saveSilencePlayerCompatibility(enabled) {
    if (enabled === getSilencePlayerCompatibility()) return;
    localStorage.setItem(preferenceKey, String(enabled));
}

export function pauseSilencePlayer() {
    if (!getSilencePlayerCompatibility()) return null;
    const player = document.querySelector(selector);
    if (!player || player.paused || player.ended) return null;

    player.pause();
    let resumed = false;
    const markResumed = () => { resumed = true; };
    player.addEventListener('play', markResumed, { once: true });
    const canResume = () => !resumed && player.isConnected && player.matches(selector) && player.paused && !player.ended;

    return async () => {
        player.removeEventListener('play', markResumed);
        if (!canResume()) return;
        try {
            await player.play();
        } catch (error) {
            // A newer handoff or a manual pause can interrupt the pending play.
            if (error.name === 'AbortError') return;
            const warn = () => {
                if (canResume()) toastr.warning('Silence Player 未能恢复，请在它的面板中点击播放。');
            };
            if (document.hidden) document.addEventListener('visibilitychange', warn, { once: true });
            else warn();
        }
    };
}
