#!/usr/bin/env node
// Builds a password-protected case study page.
//
// The readable page lives in _private/ (git-ignored, never published). This
// script keeps the page's title block public, encrypts everything else (the
// rest of <main> plus the page's own scripts) and the images listed below, and
// writes the public page with a password prompt. The browser decrypts it only
// once the right password is entered, so the text and images never sit on the
// public site in readable form.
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
// Images that show participant data: stored encrypted inside the page itself
// (not as separate files), so they work however the page is opened.
const LOCKED_IMAGES = [
    { src: 'observational_drawing/affinity_map_large.jpg', file: '_private/affinity_map_large.jpg', type: 'image/jpeg' },
];
const ITERATIONS = 600000;
const EMAIL = 'alisaliao45@gmail.com';

const b64 = buf => Buffer.from(buf).toString('base64');

async function askPassword() {
    if (process.env.PAGE_PASSWORD) return process.env.PAGE_PASSWORD;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const pw = await rl.question('Password for the page: ');
    rl.close();
    return pw;
}

async function deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
}

async function encrypt(key, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    return { iv, ct: new Uint8Array(ct) };
}

function cut(html, startMarker, endMarker) {
    const a = html.indexOf(startMarker);
    const b = html.indexOf(endMarker, a);
    if (a < 0 || b < 0) throw new Error(`Markers not found: ${startMarker} … ${endMarker}`);
    return [a, b];
}

// Passwords are compared ignoring case and surrounding spaces (same rule in the page).
const normalize = pw => pw.trim().toLowerCase();
const password = normalize(await askPassword());
if (!password) throw new Error('No password given.');

let html = await readFile(SOURCE, 'utf8');

// 1. The locked part of <main>: everything after the public title block.
const [lockStart, lockEnd] = cut(html, '        <!-- Hero: explorable affinity map -->', '    </main>');
let locked = html.slice(lockStart, lockEnd);
LOCKED_IMAGES.forEach((img, n) => {
    if (!locked.includes(`src="${img.src}"`)) throw new Error(`Image not found in page: ${img.src}`);
    locked = locked.replaceAll(`src="${img.src}"`, `data-locked-image="${n}" data-type="${img.type}"`);
});

// 2. The page's own inline scripts (section nav, map viewer) run after unlocking.
const [scriptsStart, scriptsEnd] = cut(html, '    <script src="script.js"></script>\n', '</body>');
const scriptsBlock = html.slice(scriptsStart, scriptsEnd);
const inlineScripts = [...scriptsBlock.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);

const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await deriveKey(password, salt);
const payload = await encrypt(key, new TextEncoder().encode(JSON.stringify({ html: locked, scripts: inlineScripts })));

let imageBlocks = '';
for (const [n, img] of LOCKED_IMAGES.entries()) {
    const { iv, ct } = await encrypt(key, await readFile(img.file));
    const joined = new Uint8Array(iv.length + ct.length);
    joined.set(iv); joined.set(ct, iv.length);
    imageBlocks += `    <script type="application/octet-stream" id="locked-image-${n}">${b64(joined)}</script>\n`;
}

const gate = `        <!-- Password gate: the rest of this page is encrypted (built by tools/lock_page.mjs) -->
        <div id="locked-content"></div>
        <div class="lock-overlay" id="lock-overlay">
            <form class="lock-dialog" id="lock-form" role="dialog" aria-modal="true" aria-labelledby="lock-message">
                <p class="lock-message" id="lock-message">This work is under password protection for participant privacy purposes. Enter the password here:</p>
                <div class="lock-field">
                    <input type="password" id="lock-password" class="lock-input" autocomplete="current-password" aria-label="Password" required>
                    <button type="submit" class="lock-button">Enter</button>
                </div>
                <p class="lock-error" id="lock-error" role="alert"></p>
                <p class="lock-note">If you don&rsquo;t have the password, please contact me for more information at <a href="mailto:${EMAIL}" class="inline-link">${EMAIL}</a></p>
            </form>
        </div>
`;

const unlockScript = `    <script>
        // Decrypts the page with the visitor's password (see tools/lock_page.mjs).
        (() => {
            const SALT = '${b64(salt)}';
            const IV = '${b64(payload.iv)}';
            const DATA = '${b64(payload.ct)}';
            const ITERATIONS = ${ITERATIONS};
            const STORE = 'unlock:observational_drawing';
            const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

            const overlay = document.getElementById('lock-overlay');
            const form = document.getElementById('lock-form');
            const input = document.getElementById('lock-password');
            const error = document.getElementById('lock-error');

            async function keyFrom(password) {
                const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
                return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: bytes(SALT), iterations: ITERATIONS, hash: 'SHA-256' },
                    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
            }

            const normalize = pw => pw.trim().toLowerCase();

            async function unlock(rawPassword) {
                const password = normalize(rawPassword);
                const key = await keyFrom(password);
                let plain;
                try {
                    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(IV) }, key, bytes(DATA));
                } catch (err) {
                    throw new Error('wrong-password');
                }
                const { html, scripts } = JSON.parse(new TextDecoder().decode(plain));

                const target = document.getElementById('locked-content');
                target.outerHTML = html;
                overlay.remove();
                document.documentElement.classList.remove('page-locked');
                try { sessionStorage.setItem(STORE, password); } catch (e) {}

                // Encrypted images, stored in the page: decrypt and show. A failure
                // here only affects that image, never the rest of the page.
                await Promise.all([...document.querySelectorAll('img[data-locked-image]')].map(async img => {
                    try {
                        const buf = bytes(document.getElementById('locked-image-' + img.dataset.lockedImage).textContent.trim());
                        const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
                        img.src = URL.createObjectURL(new Blob([data], { type: img.dataset.type }));
                    } catch (err) {
                        const note = document.createElement('p');
                        note.className = 'locked-image-error';
                        note.textContent = 'This image couldn\u2019t load. Please refresh the page.';
                        img.replaceWith(note);
                    }
                }));

                scripts.forEach(code => {
                    const s = document.createElement('script');
                    s.textContent = code;
                    document.body.appendChild(s);
                });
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
                        : 'Something went wrong opening this page. Please try again, or contact me.';
                    input.select();
                } finally {
                    form.classList.remove('is-checking');
                }
            });

            document.documentElement.classList.add('page-locked');
            let saved = null;
            try { saved = sessionStorage.getItem(STORE); } catch (e) {}
            if (saved) unlock(saved).catch(() => { try { sessionStorage.removeItem(STORE); } catch (e) {} input.focus(); });
            else input.focus();
        })();
    </script>
`;

let out = html.slice(0, lockStart) + gate + html.slice(lockEnd, scriptsStart)
    + '    <script src="script.js"></script>\n' + imageBlocks + unlockScript + html.slice(scriptsEnd);
await writeFile(OUTPUT, out);
console.log(`Wrote ${OUTPUT} and ${LOCKED_IMAGES.length} encrypted image(s).`);
