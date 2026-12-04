const SKIP = 'pre, code, script, style, iframe, textarea, button, details, .ste-voice-error, [hidden], [aria-hidden="true"]';
const CLOSING_QUOTES = { '“': '”', '「': '」', '『': '』', '"': '"', '«': '»', '＂': '＂' };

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

function findDialogueEnd(text, needle, cursor, sourceQuote) {
    if (!needle) return -1;
    const closingQuote = CLOSING_QUOTES[sourceQuote];
    for (let start = text.indexOf(needle, cursor); start >= 0; start = text.indexOf(needle, start + 1)) {
        const end = start + needle.length;
        if (!closingQuote) return end;
        const before = text[start - 1] === ' ' ? start - 2 : start - 1;
        const after = text[end] === ' ' ? end + 1 : end;
        // A quoted line may also occur as plain text earlier in the narration.
        if (text[before] === sourceQuote && text[after] === closingQuote) return end;
    }
    return -1;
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
        const end = findDialogueEnd(text, needle, cursor, sourceQuote);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ste-voice-play';
        button.dataset.segment = String(segment.id);
        button.dataset.state = 'idle';
        button.textContent = '▶';
        button.title = `${segment.speaker} · ${segment.text}`;
        button.setAttribute('aria-label', `朗读 ${segment.speaker}：${segment.text}`);
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            onPlay(segment, button);
        });
        if (end >= 0) {
            placements.push({ point: points[end - 1], button });
            cursor = end;
        } else throw new Error(`Dialogue ${segment.id} not found in rendered message: ${segment.text}`);
    }
    // Split text nodes from right to left, preserving all earlier offsets.
    for (const { point, button } of placements.reverse()) {
        const range = document.createRange();
        range.setStart(point.node, point.offset);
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

