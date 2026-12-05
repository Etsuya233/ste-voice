const SKIP = 'pre, code, script, style, iframe, textarea, button, details, .ste-voice-error, [hidden], [aria-hidden="true"]';
const CLOSING_QUOTES = { '“': '”', '「': '」', '『': '』', '"': '"', '«': '»', '＂': '＂' };
const SVG_NS = 'http://www.w3.org/2000/svg';
const PROGRESS_ICON = 'M10 2.5a7.5 7.5 0 1 1-7.5 7.5';
const PLAY_BUTTON_STATES = {
    idle: { path: 'M5 2.5 17.5 10 5 17.5Z', action: '朗读' },
    analysis: { path: PROGRESS_ICON, action: '停止等待（分析中）', busy: true },
    generating: { path: PROGRESS_ICON, action: '停止等待（生成中）', busy: true },
    playing: { path: 'M4 4h12v12H4Z', action: '停止播放' },
    error: { path: 'M4 4v5h5M4 9a6.5 6.5 0 1 1 1.6 6.2', action: '重试朗读' },
};

export function setPlayButtonState(button, state) {
    const { path, action, busy = false } = PLAY_BUTTON_STATES[state];
    button.dataset.state = state;
    button.querySelector('path').setAttribute('d', path);
    button.setAttribute('aria-busy', String(busy));
    button.setAttribute('aria-label', `${action} ${button.dataset.label}`);
    button.title = `${button.dataset.label} · ${action}`;
}

// A single text index spans Markdown's inline elements. Inserting a button never
// serializes or replaces the host's HTML, so other extensions retain their nodes.
function textIndex(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode(node) {
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.matches(SKIP)) return NodeFilter.FILTER_REJECT;
                return /^(BR|P|DIV|LI|BLOCKQUOTE|TR)$/.test(node.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            }
            return node.parentElement.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
    });
    const points = [];
    let text = '';
    let node;
    while ((node = walker.nextNode())) {
        if (node.nodeType === Node.ELEMENT_NODE) {
            if (text && !text.endsWith(' ')) {
                text += ' ';
                points.push({ node, offset: 0 });
            }
            continue;
        }
        for (let offset = 0; offset < node.data.length; offset++) {
            const char = node.data[offset];
            if (/\s/.test(char)) {
                if (text.endsWith(' ')) continue;
                text += ' ';
            } else {
                text += char;
            }
            points.push({ node, offset: offset + 1 });
        }
    }
    return { text, points };
}

function escapePattern(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dialoguePattern(needle) {
    const parts = needle.split(/( *(?:\[[^[\]]+\] *)+)/);
    // A display rule can remove any of the source tags and adjacent whitespace.
    // Consume spaces and tags when present so long tag runs do not backtrack.
    const space = '(?: |(?! ))';
    const pattern = parts.map((part, index) => {
        if (index % 2 === 0) return escapePattern(part);
        const tags = Array.from(part.matchAll(/\[[^[\]]+\]/g), ([tag]) => {
            const literal = escapePattern(tag);
            return `(?:${literal}${space}|(?!${literal}))`;
        });
        return space + tags.join('');
    }).join('');
    return new RegExp(pattern, 'g');
}

function findDialogue(text, needle, cursor, sourceQuote) {
    const pattern = dialoguePattern(needle);
    pattern.lastIndex = cursor;
    for (let match; (match = pattern.exec(text));) {
        const start = match.index;
        const end = pattern.lastIndex;
        pattern.lastIndex = start + 1;
        const before = text[start - 1] === ' ' ? start - 2 : start - 1;
        const after = text[end] === ' ' ? end + 1 : end;
        const openingQuote = text[before];
        const closingQuote = CLOSING_QUOTES[openingQuote];
        const quoted = closingQuote && text[after] === closingQuote;
        // A quoted line may also occur as plain text earlier in the narration.
        if (sourceQuote && (!quoted || openingQuote !== sourceQuote)) continue;
        const displayText = match[0].trim();
        if (!displayText && !quoted) continue;
        return { displayText, anchor: quoted ? after + 1 : end };
    }
}

export function attachButtons(root, source, segments, onPlay) {
    root.querySelectorAll('.ste-voice-play, .ste-voice-error').forEach(node => node.remove());
    const { text, points } = textIndex(root);
    const placements = [];
    let cursor = 0;
    for (const segment of segments) {
        const needle = (segment.displayText ?? segment.text).replace(/\s+/g, ' ').trim();
        const openingQuote = source[segment.start - 1];
        const closingQuote = CLOSING_QUOTES[openingQuote];
        const sourceQuote = closingQuote && source[segment.end] === closingQuote ? openingQuote : '';
        const match = needle && findDialogue(text, needle, cursor, sourceQuote);
        if (!match) throw new Error(`Dialogue ${segment.id} not found in rendered message: ${segment.text}`);
        const { displayText, anchor } = match;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ste-voice-play';
        button.dataset.segment = String(segment.id);
        button.dataset.label = `${segment.speaker}：${displayText === needle ? segment.text : displayText}`;
        const icon = document.createElementNS(SVG_NS, 'svg');
        icon.setAttribute('viewBox', '0 0 20 20');
        icon.setAttribute('aria-hidden', 'true');
        icon.append(document.createElementNS(SVG_NS, 'path'));
        button.append(icon);
        setPlayButtonState(button, 'idle');
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            onPlay(segment, button);
        });
        const point = points[anchor - 1];
        const quote = point.node.parentElement.closest('q');
        // Keep the control outside the host's quote styling at the end of a quote.
        const afterQuote = quote && !quote.contains(points[anchor]?.node) ? quote : null;
        placements.push({ point, afterQuote, button });
        cursor = anchor;
    }
    // Split text nodes from right to left, preserving all earlier offsets.
    for (const { point, afterQuote, button } of placements.reverse()) {
        const range = document.createRange();
        if (afterQuote) range.setStartAfter(afterQuote);
        else range.setStart(point.node, point.offset);
        range.collapse(true);
        range.insertNode(button);
    }
}

export function showMessageError(root, error, retryPlain) {
    root.querySelector('.ste-voice-error')?.remove();
    const panel = document.createElement('div');
    panel.className = 'ste-voice-error';
    panel.setAttribute('role', 'alert');
    const details = document.createElement('pre');
    details.textContent = formatError(error);
    panel.append(details);
    if (retryPlain) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'menu_button';
        retry.textContent = '本句跳过情感标注';
        retry.addEventListener('click', retryPlain);
        panel.append(retry);
    }
    root.append(panel);
}
import { formatError } from './core.js';

