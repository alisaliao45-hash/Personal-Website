// Page loader: fade out once the page has loaded and the scribble has
// had time to finish drawing. Only shown on the first page of a visit.
(() => {
    const loader = document.querySelector('.page-loader');
    if (!loader) return;
    if (document.documentElement.classList.contains('no-loader')) { loader.remove(); return; }
    const start = performance.now();
    const MIN_SHOW = 1700; // ms: long enough for the circle to fill in
    const finish = () => {
        const wait = Math.max(0, MIN_SHOW - (performance.now() - start));
        setTimeout(() => {
            loader.classList.add('is-done');
            try { sessionStorage.setItem('seenLoader', '1'); } catch (e) {}
            setTimeout(() => loader.remove(), 600);
        }, wait);
    };
    if (document.readyState === 'complete') finish();
    else window.addEventListener('load', finish);
})();

document.addEventListener('DOMContentLoaded', () => {
    const handGibbon = document.querySelector('.hand-gibbon');
    const hero = document.querySelector('.hero');
    const dragLayer = document.querySelector('.ink-drag-layer');
    const canvas = document.querySelector('.ink-canvas');
    const gibbonImg = document.querySelector('.gibbon');
    if (!handGibbon || !hero || !dragLayer || !canvas || !gibbonImg) return;

    const ctx = canvas.getContext('2d');

    // How far .ink-drag-layer extends above the hero's own top edge (must
    // match the CSS `top: -600px`). Gives room to drag the hand above the
    // hero - including over the navbar - before it hits the layer's own
    // clipping edge. The layer's bottom always lines up with the hero's
    // bottom, so that edge stays a hard cutoff.
    const LAYER_TOP_OFFSET = 600;

    // Where the pen nib starts: the end of the squiggle drawn into
    // gibbon.png, as a fraction of that image's width/height. The hand is
    // placed so its nib lands exactly here, at any window size.
    const SQUIGGLE_END_X_FRACTION = 0.051;
    const SQUIGGLE_END_Y_FRACTION = 0.442;

    // --- Pen tip calibration ---
    // These are fractions of the image's own width/height (0 to 1),
    // pinpointing where the pen nib is *within* hand_gibbon.png.
    // Adjust these two numbers until the trail lines up with the nib.
    const PEN_TIP_X_FRACTION = 0.91; // e.g. near the right edge
    const PEN_TIP_Y_FRACTION = 0.41; // e.g. near the top edge

    let isDragging = false;
    let offsetX = 0;
    let offsetY = 0;
    let lastPenX = null;
    let lastPenY = null;

    // Hand position, stored as a fraction of the gibbon image's own box,
    // so the hand stays anchored to the same spot on the gibbon regardless
    // of how the hero/gibbon get resized when the viewport changes.
    let handFracX = null;
    let handFracY = null;

    function captureHandFraction() {
        const gibbonRect = gibbonImg.getBoundingClientRect();
        const layerRect = dragLayer.getBoundingClientRect();
        if (!gibbonRect.width || !gibbonRect.height) return;
        // Use the hand's own (un-rotated, un-scaled) left/top rather than its
        // bounding box, which grows when the hand is rotated or scaled.
        handFracX = (layerRect.left + handGibbon.offsetLeft - gibbonRect.left) / gibbonRect.width;
        handFracY = (layerRect.top + handGibbon.offsetTop - gibbonRect.top) / gibbonRect.height;
    }

    function applyHandFraction() {
        if (handFracX === null || handFracY === null) return;
        const layerRect = dragLayer.getBoundingClientRect();
        const gibbonRect = gibbonImg.getBoundingClientRect();
        const newLeft = (gibbonRect.left - layerRect.left) + handFracX * gibbonRect.width;
        const newTop = (gibbonRect.top - layerRect.top) + handFracY * gibbonRect.height;
        handGibbon.style.left = newLeft + 'px';
        handGibbon.style.top = newTop + 'px';
    }

    // Keeps .ink-drag-layer's bottom edge pinned exactly to the hero's
    // bottom edge, however tall the hero happens to render.
    function sizeDragLayer() {
        const heroRect = hero.getBoundingClientRect();
        dragLayer.style.height = (heroRect.height + LAYER_TOP_OFFSET) + 'px';
    }

    function resizeCanvas() {
        // Preserve existing drawing across resize
        const prev = canvas.toDataURL();
        canvas.width = dragLayer.clientWidth;
        canvas.height = dragLayer.clientHeight;
        const img = new Image();
        img.onload = () => ctx.drawImage(img, 0, 0);
        img.src = prev;
    }

    function handleResize() {
        sizeDragLayer();
        resizeCanvas();
        applyHandFraction();
    }

    sizeDragLayer();
    resizeCanvas();
    window.addEventListener('resize', handleResize);

    // Place the hand so its pen nib sits on the end of the squiggle in the
    // gibbon image, then remember where that puts it relative to the gibbon.
    function initHandPosition() {
        if (!gibbonImg.complete || !handGibbon.complete) return;
        const layerRect = dragLayer.getBoundingClientRect();
        const gibbonRect = gibbonImg.getBoundingClientRect();
        const targetX = (gibbonRect.left - layerRect.left) + gibbonRect.width * SQUIGGLE_END_X_FRACTION;
        const targetY = (gibbonRect.top - layerRect.top) + gibbonRect.height * SQUIGGLE_END_Y_FRACTION;
        // The nib's offset from the hand's top-left doesn't depend on where
        // the hand is, so measure it once at 0,0 and shift by the difference.
        handGibbon.style.left = '0px';
        handGibbon.style.top = '0px';
        const { penX, penY } = getPenPosition();
        handGibbon.style.left = (targetX - penX) + 'px';
        handGibbon.style.top = (targetY - penY) + 'px';
        captureHandFraction();
        handGibbon.classList.add('is-placed');
    }

    // Wait for every resource on the page (not just the gibbon image) to
    // finish loading, then give layout two frames to settle (e.g. a
    // scrollbar appearing once the final page height is known can shift
    // .hero horizontally) before measuring where to place the hand.
    window.addEventListener('load', () => {
        requestAnimationFrame(() => requestAnimationFrame(initHandPosition));
    });

    // Finds the nib in the drag layer's coordinates, taking the hand's CSS
    // `rotate`, `scale` and `transform-origin` into account, so the ink
    // still comes out of the pen when the hand is tilted or grows on hover.
    function getPenPosition() {
        const w = handGibbon.offsetWidth;
        const h = handGibbon.offsetHeight;
        const left = handGibbon.offsetLeft;
        const top = handGibbon.offsetTop;
        const cs = getComputedStyle(handGibbon);

        const angle = cs.rotate && cs.rotate !== 'none' ? parseFloat(cs.rotate) * Math.PI / 180 : 0;
        const scale = cs.scale && cs.scale !== 'none' ? parseFloat(cs.scale) : 1;
        const origin = cs.transformOrigin.split(' ').map(parseFloat);
        const ox = left + (isNaN(origin[0]) ? w / 2 : origin[0]);
        const oy = top + (isNaN(origin[1]) ? h / 2 : origin[1]);

        const dx = (left + w * PEN_TIP_X_FRACTION - ox) * scale;
        const dy = (top + h * PEN_TIP_Y_FRACTION - oy) * scale;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        return {
            penX: ox + dx * cos - dy * sin,
            penY: oy + dx * sin + dy * cos,
        };
    }

    function drawInkSegment(x1, y1, x2, y2) {
        ctx.strokeStyle = 'rgba(115, 135, 183, 0.85)';
        ctx.lineWidth = 2 + Math.random() * 1; // slight thickness variation
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    }

    const startDrag = (clientX, clientY) => {
        isDragging = true; handGibbon.classList.add("is-dragging");
        const layerRect = dragLayer.getBoundingClientRect();
        offsetX = clientX - (layerRect.left + handGibbon.offsetLeft);
        offsetY = clientY - (layerRect.top + handGibbon.offsetTop);

        const { penX, penY } = getPenPosition();
        lastPenX = penX;
        lastPenY = penY;
    };

    const moveDrag = (clientX, clientY) => {
        if (!isDragging) return;
        const layerRect = dragLayer.getBoundingClientRect();
        // Fully unrestricted in every direction: .ink-drag-layer's own
        // `overflow: hidden` crops the hand (and its ink) once it's dragged
        // past the layer's edges, so it never visibly draws over content
        // outside that layer (e.g. the featured-work section below).
        const newLeft = clientX - layerRect.left - offsetX;
        const newTop = clientY - layerRect.top - offsetY;

        handGibbon.style.left = newLeft + 'px';
        handGibbon.style.top = newTop + 'px';

        const { penX, penY } = getPenPosition();
        if (lastPenX !== null) {
            drawInkSegment(lastPenX, lastPenY, penX, penY);
        }
        lastPenX = penX;
        lastPenY = penY;
    };

    const endDrag = () => {
        isDragging = false; handGibbon.classList.remove("is-dragging");
        lastPenX = null;
        lastPenY = null;
        captureHandFraction();
    };

    // Mouse events
    handGibbon.addEventListener('mousedown', (e) => {
        e.preventDefault();
        startDrag(e.clientX, e.clientY);
    });
    document.addEventListener('mousemove', (e) => moveDrag(e.clientX, e.clientY));
    document.addEventListener('mouseup', endDrag);

    // Touch events (mobile)
    handGibbon.addEventListener('touchstart', (e) => {
        const touch = e.touches[0];
        startDrag(touch.clientX, touch.clientY);
    });
    document.addEventListener('touchmove', (e) => {
        if (!isDragging) return;
        const touch = e.touches[0];
        moveDrag(touch.clientX, touch.clientY);
    });
    document.addEventListener('touchend', endDrag);

    // Double-click the hero section to clear the ink trail
    hero.addEventListener('dblclick', () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    });
});

// Custom cursor: a ring that follows the pointer and turns blue over links
// or the draggable hand illustrations and affinity map (see the .custom-cursor rules in
// styles.css).
document.addEventListener('DOMContentLoaded', () => {
    const HOVER_SELECTOR = 'a, button, [role="button"], label, summary, select, video, .hand-gibbon, .me-hand, .map-viewer';

    const cursor = document.createElement('div');
    cursor.className = 'custom-cursor';
    const ring = document.createElement('div');
    ring.className = 'custom-cursor-ring';
    cursor.appendChild(ring);
    document.body.appendChild(cursor);

    let rafId = null;
    let pendingX = 0;
    let pendingY = 0;

    function applyCursorPosition() {
        cursor.style.transform = `translate(${pendingX - 12}px, ${pendingY - 12}px)`;
        rafId = null;
    }

    document.addEventListener('mousemove', (e) => {
        pendingX = e.clientX;
        pendingY = e.clientY;
        cursor.classList.add('is-visible');
        if (rafId === null) {
            rafId = requestAnimationFrame(applyCursorPosition);
        }
        updateHover(e.target);
    });

    function updateHover(target) {
        const hoverTarget = target && target.closest && target.closest(HOVER_SELECTOR);
        cursor.classList.toggle('is-hover', !!hoverTarget);
    }

    // Scrolling moves the page under a still mouse without firing mousemove,
    // so re-check what's under the pointer, or the ring keeps a stale state.
    window.addEventListener('scroll', () => {
        if (!cursor.classList.contains('is-visible')) return;
        updateHover(document.elementFromPoint(pendingX, pendingY));
    }, { passive: true });

    // Coming back with the browser's Back button restores the page as it was
    // when a link was clicked, so the ring would still be in its filled state.
    window.addEventListener('pageshow', (e) => {
        if (e.persisted) cursor.classList.remove('is-hover');
    });

    document.addEventListener('mouseleave', () => {
        cursor.classList.remove('is-visible');
    });
});
