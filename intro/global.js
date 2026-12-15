// Lightbox, cat gallery, Site menu, theme switch.

const AUTOPLAY_MS = 3500;

let lightbox, lightboxImg, lightboxCaption;
let lightboxOpen = false;

function openLightbox(src, caption) {
    lightboxImg.src = src;
    lightboxImg.alt = caption || '';
    lightboxCaption.textContent = caption || '';
    lightboxCaption.hidden = !caption;
    lightbox.hidden = false;
    lightboxOpen = true;
    document.body.style.overflow = 'hidden';
}

function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.src = '';
    lightboxOpen = false;
    document.body.style.overflow = '';
}

function setupLightbox() {
    lightbox = document.getElementById('lightbox');
    lightboxImg = document.getElementById('lightbox-img');
    lightboxCaption = document.getElementById('lightbox-caption');

    lightbox.addEventListener('click', (e) => {
        if (e.target !== lightboxImg) closeLightbox();
    });

    document.querySelectorAll('.pub .fig').forEach((fig) => {
        fig.addEventListener('click', (e) => {
            e.preventDefault();
            const title = fig.closest('.pub').querySelector('.title');
            openLightbox(fig.getAttribute('href'), title ? title.textContent.trim() : '');
        });
    });
}

// Hover opens the menu via CSS; click/tap toggles it for touch screens.
function setupSiteMenu() {
    const menu = document.querySelector('.site-menu');
    if (!menu) return;
    const toggle = menu.querySelector('.site-toggle');
    const setOpen = (open) => {
        menu.classList.toggle('open', open);
        toggle.setAttribute('aria-expanded', String(open));
        if (!open && menu.contains(document.activeElement)) document.activeElement.blur();
    };
    toggle.addEventListener('click', () => setOpen(!menu.classList.contains('open')));
    document.addEventListener('click', (e) => {
        if (!menu.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setOpen(false);
    });
}

function setupTheme() {
    const root = document.documentElement;
    const buttons = document.querySelectorAll('[data-theme-set]');
    const current = () => root.getAttribute('data-theme') || 'auto';
    const render = () => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === current())));
    buttons.forEach((b) => b.addEventListener('click', () => {
        const t = b.dataset.themeSet;
        try {
            if (t === 'auto') localStorage.removeItem('theme');
            else localStorage.setItem('theme', t);
        } catch (e) {}
        if (t === 'auto') root.removeAttribute('data-theme');
        else root.setAttribute('data-theme', t);
        render();
    }));
    render();
}

function setupGallery() {
    const strip = document.querySelector('.cat-gallery');
    if (!strip) return;
    const prev = document.querySelector('.gallery-btn.prev');
    const next = document.querySelector('.gallery-btn.next');

    const step = () => Math.max(strip.clientWidth * 0.8, 200);
    const atEnd = () => strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;

    prev.addEventListener('click', () => {
        if (strip.scrollLeft <= 4) strip.scrollTo({ left: strip.scrollWidth });
        else strip.scrollBy({ left: -step() });
    });
    next.addEventListener('click', () => {
        if (atEnd()) strip.scrollTo({ left: 0 });
        else strip.scrollBy({ left: step() });
    });

    // Mouse drag to scroll; touch uses native scrolling.
    let drag = null;
    let dragged = false;
    strip.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        drag = { x: e.clientX, left: strip.scrollLeft };
        dragged = false;
    });
    window.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x;
        if (!dragged && Math.abs(dx) > 5) {
            dragged = true;
            strip.classList.add('dragging');
        }
        if (dragged) strip.scrollLeft = drag.left - dx;
    });
    const endDrag = () => {
        if (!drag) return;
        drag = null;
        strip.classList.remove('dragging');
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    strip.addEventListener('dragstart', (e) => e.preventDefault());
    strip.addEventListener('click', (e) => {
        if (dragged) {
            e.preventDefault();
            e.stopPropagation();
            dragged = false;
        }
    }, true);

    strip.querySelectorAll('a.cat').forEach((a) => {
        a.addEventListener('click', (e) => {
            e.preventDefault();
            openLightbox(a.getAttribute('href'), '');
        });
    });

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    let paused = false;
    const gallery = strip.parentElement;
    gallery.addEventListener('mouseenter', () => { paused = true; });
    gallery.addEventListener('mouseleave', () => { paused = false; });
    strip.addEventListener('touchstart', () => { paused = true; }, { passive: true });

    setInterval(() => {
        if (paused || drag || lightboxOpen || document.hidden || !strip.children.length) return;
        const width = strip.children[0].getBoundingClientRect().width + 10;
        if (atEnd()) strip.scrollTo({ left: 0 });
        else strip.scrollBy({ left: width });
    }, AUTOPLAY_MS);
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && lightboxOpen) closeLightbox();
});

document.addEventListener('DOMContentLoaded', () => {
    setupLightbox();
    setupSiteMenu();
    setupTheme();
    setupGallery();
});
