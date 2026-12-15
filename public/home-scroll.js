(function () {
    function initScrollShowcase() {
        const navBar = document.querySelector('.nav-bar');
        const stage = document.getElementById('sv-demo-stage');
        const frameWrap = document.getElementById('sv-demo-frame-wrap');
        const reveals = document.querySelectorAll('.sv-scroll-reveal');

        if ('IntersectionObserver' in window && reveals.length) {
            const io = new IntersectionObserver(
                (entries) => {
                    entries.forEach((entry) => {
                        if (entry.isIntersecting) {
                            entry.target.classList.add('is-visible');
                        }
                    });
                },
                { threshold: 0.1 }
            );
            reveals.forEach((el) => io.observe(el));
        } else {
            reveals.forEach((el) => el.classList.add('is-visible'));
        }

        let ticking = false;

        function updateOnScroll() {
            ticking = false;
            const sy = window.scrollY || window.pageYOffset || 0;

            if (navBar) {
                navBar.classList.toggle('is-scrolled-pill', sy > 36);
            }

            if (!stage || !frameWrap) return;

            // Smooth continuous 3D inclination pivot tied directly to scroll (0px -> 480px)
            // Starts visibly tilted back at y=0 and flattens smoothly as you scroll down
            const targetScroll = Math.max(360, Math.min(540, stage.offsetTop - 90));
            const p = Math.max(0, Math.min(1, sy / targetScroll));
            // Smooth cubic-bezier-like ease
            const eased = p * (2 - p);

            const rotX = (1 - eased) * 18;      // 18deg tilted back -> 0deg flat
            const scale = 0.90 + eased * 0.10;  // 0.90 -> 1.00
            const opacity = 0.62 + eased * 0.38;

            frameWrap.style.transform = `perspective(1800px) rotateX(${rotX.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
            frameWrap.style.opacity = opacity.toFixed(3);
            frameWrap.classList.toggle('is-locked', eased > 0.9);
        }

        function onScroll() {
            if (!ticking) {
                ticking = true;
                requestAnimationFrame(updateOnScroll);
            }
        }

        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll, { passive: true });
        updateOnScroll();

        // Zoom controls for navigating the undeformed 1:1 tool on any screen (desktop & mobile)
        const iframe = document.getElementById('sv-demo-iframe');
        document.querySelectorAll('.sv-zoom-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!iframe || !iframe.contentWindow) return;
                const action = btn.getAttribute('data-zoom');
                if (action === 'fit' || action === '100') {
                    iframe.contentWindow.postMessage({ type: 'svDemoZoom', mode: action }, '*');
                } else if (action === 'in') {
                    iframe.contentWindow.postMessage({ type: 'svDemoZoom', delta: 0.15 }, '*');
                } else if (action === 'out') {
                    iframe.contentWindow.postMessage({ type: 'svDemoZoom', delta: -0.15 }, '*');
                }
            });
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initScrollShowcase);
    } else {
        initScrollShowcase();
    }
})();
