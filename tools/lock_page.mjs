#!/usr/bin/env node
// Builds the Observe and Draw case study with its affinity map under password.
//
// The page's source lives in _private/ (git-ignored, never published), next to
// the full-size affinity map. This script copies the page as is, except that
// the affinity map and its Figma link are encrypted into the page, and the
// map's viewer shows a password prompt. The browser decrypts the map only once the right password is
// entered, so the map (participant quotes) never sits on the public site in
// readable form. The rest of the case study is public.
//
// Usage (from the site root):
//   node tools/lock_page.mjs
// It asks for the password; nothing stores it. Re-run after every edit to
// _private/observational_drawing.html.
//
// Encryption: PBKDF2-SHA256 (600k iterations) -> AES-256-GCM, via Web Crypto,
// matching the decryption code written into the public page.

import { readFile, writeFile } from 'node:fs/promises';
import { webcrypto as crypto } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

const SOURCE = '_private/observational_drawing.html';
const OUTPUT = 'observational_drawing.html';
// The Figma board holding the same map: its link is encrypted too.
const FIGMA_URL = 'https://www.figma.com/board/wx6LRQelItrT7HpxZm5Q3G/Belidor-Case-Study-Affinity-Map?node-id=0-1&amp;t=KY689iN6vDcISdac-1';
const MAP = { src: 'observational_drawing/affinity_map_large.jpg', file: '_private/affinity_map_large.jpg', type: 'image/jpeg' };
const ITERATIONS = 600000;
const EMAIL = 'alisaliao45@gmail.com';

const b64 = buf => Buffer.from(buf).toString('base64');

async function askPassword() {
    if (process.env.PAGE_PASSWORD) return process.env.PAGE_PASSWORD;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const pw = await rl.question('Password for the affinity map: ');
    rl.close();
    return pw;
}

async function deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
}

function replaceOnce(html, from, to) {
    const n = html.split(from).length - 1;
    if (n !== 1) throw new Error(`Expected one match, found ${n}: ${from}`);
    return html.replace(from, () => to);
}

// Passwords are compared ignoring case and surrounding spaces (same rule in the page).
const normalize = pw => pw.trim().toLowerCase();
const password = normalize(await askPassword());
if (!password) throw new Error('No password given.');

let html = await readFile(SOURCE, 'utf8');

// 1. Encrypt the map and the Figma link, and store them inside the page.
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await deriveKey(password, salt);
async function sealed(bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const joined = new Uint8Array(iv.length + ct.length);
    joined.set(iv); joined.set(ct, iv.length);
    return b64(joined);
}
const lockedMap = await sealed(await readFile(MAP.file));
const lockedFigma = await sealed(new TextEncoder().encode(FIGMA_URL.replaceAll('&amp;', '&')));

// The Figma link stays hidden, with no address, until the password is entered.
html = replaceOnce(html, `<a href="${FIGMA_URL}"`, '<a hidden data-locked-link');

// 2. The viewer: image without a source, plus the password prompt over it.
html = replaceOnce(html, '<div class="map-viewer-wrap">', '<div class="map-viewer-wrap is-locked" id="map-lock-wrap">');
html = replaceOnce(html, `src="${MAP.src}"`, `data-locked-image data-type="${MAP.type}"`);
html = replaceOnce(html, '                <span class="map-viewer-hint" aria-hidden="true">Drag to explore</span>\n',
`                <span class="map-viewer-hint" aria-hidden="true">Drag to explore</span>
                <!-- Password prompt: the map is encrypted (built by tools/lock_page.mjs) -->
                <form class="map-lock" id="lock-form" aria-labelledby="lock-message">
                    <div class="lock-dialog">
                        <p class="lock-message" id="lock-message">Under password protection for participant privacy purposes.</p>
                        <div class="lock-field">
                            <input type="password" id="lock-password" class="lock-input" autocomplete="current-password" aria-label="Password" required>
                            <button type="submit" class="lock-button">Enter</button>
                        </div>
                        <p class="lock-error" id="lock-error" role="alert"></p>
                        <p class="lock-note">Email me for access: <a href="mailto:${EMAIL}" class="inline-link">${EMAIL}</a></p>
                    </div>
                </form>
`);

const unlockScript = `    <script type="application/octet-stream" id="locked-map">${lockedMap}</script>
    <script type="application/octet-stream" id="locked-figma">${lockedFigma}</script>
    <script>
        // Decrypts the affinity map with the visitor's password (see tools/lock_page.mjs).
        (() => {
            const SALT = '${b64(salt)}';
            const ITERATIONS = ${ITERATIONS};
            const STORE = 'unlock:observational_drawing';
            const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
            const normalize = pw => pw.trim().toLowerCase();

            const wrap = document.getElementById('map-lock-wrap');
            const img = wrap.querySelector('img[data-locked-image]');
            const form = document.getElementById('lock-form');
            const input = document.getElementById('lock-password');
            const error = document.getElementById('lock-error');

            async function unlock(rawPassword) {
                const password = normalize(rawPassword);
                const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
                const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: bytes(SALT), iterations: ITERATIONS, hash: 'SHA-256' },
                    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
                const open = async id => {
                    const buf = bytes(document.getElementById(id).textContent.trim());
                    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
                };
                let data, figma;
                try {
                    [data, figma] = await Promise.all([open('locked-map'), open('locked-figma')]);
                } catch (err) {
                    throw new Error('wrong-password');
                }
                document.querySelectorAll('a[data-locked-link]').forEach(a => {
                    a.href = new TextDecoder().decode(figma);
                    a.hidden = false;
                });
                img.src = URL.createObjectURL(new Blob([data], { type: img.dataset.type }));
                form.remove();
                wrap.classList.remove('is-locked');
                try { sessionStorage.setItem(STORE, password); } catch (e) {}
            }

            form.addEventListener('submit', async e => {
                e.preventDefault();
                error.textContent = '';
                form.classList.add('is-checking');
                try {
                    await unlock(input.value);
                } catch (err) {
                    error.textContent = err.message === 'wrong-password'
                        ? 'That password isn\\u2019t right. Please try again.'
                        : 'Something went wrong opening the map. Please try again, or contact me.';
                    input.select();
                } finally {
                    form.classList.remove('is-checking');
                }
            });

            let saved = null;
            try { saved = sessionStorage.getItem(STORE); } catch (e) {}
            if (saved) unlock(saved).catch(() => { try { sessionStorage.removeItem(STORE); } catch (e) {} });
        })();
    </script>
`;
html = replaceOnce(html, '</body>', unlockScript + '</body>');

await writeFile(OUTPUT, html);
console.log(`Wrote ${OUTPUT} with the affinity map encrypted.`);
