// Lightbox for paper figures and cat photos, cat gallery, Site menu.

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
            const title = fig.closest('.pub').querySelector('.pub-title');
            openLightbox(fig.getAttribute('href'), title ? title.textContent.trim() : '');
        });
    });
}

function setupSiteMenu() {
    const menu = document.querySelector('.site-menu');
    if (!menu) return;
    document.addEventListener('click', (e) => {
        if (menu.open && !menu.contains(e.target)) menu.open = false;
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menu.open) menu.open = false;
    });
}

function setupGallery() {
    const strip = document.querySelector('.cat-gallery');
    if (!strip) return;
    const prev = document.querySelector('.gallery-nav.prev');
    const next = document.querySelector('.gallery-nav.next');

    const step = () => Math.max(strip.clientWidth * 0.8, 200);
    const atEnd = () => strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;

    prev.addEventListener('click', () => strip.scrollBy({ left: -step() }));
    next.addEventListener('click', () => {
        if (atEnd()) strip.scrollTo({ left: 0 });
        else strip.scrollBy({ left: step() });
    });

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
        if (paused || lightboxOpen || document.hidden || !strip.children.length) return;
        const first = strip.children[0];
        const width = first.getBoundingClientRect().width + 12;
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
    setupGallery();
});
