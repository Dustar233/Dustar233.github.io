(function () {
  'use strict';

  /* Sync --banner-h to #banner's actual rendered height & drive smooth scroll-based opacity fade */
  (function syncBannerHeightAndScrollFade() {
    const banner = document.getElementById('banner');
    if (!banner) return;
    let rafId = 0;

    function updateScrollFade() {
      rafId = 0;
      const h = banner.offsetHeight || 400;
      const y = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body ? document.body.scrollTop : 0,
        Math.max(0, -banner.getBoundingClientRect().top)
      );
      const fadeDist = Math.max(160, h * 0.48);
      const p = Math.min(1, Math.max(0, y / fadeDist));
      const eased = p * p * (3 - 2 * p); // smoothstep
      const factor = 1 - eased * 0.90;   // 1.00 at top -> 0.10 when scrolled down
      document.documentElement.style.setProperty('--banner-scroll-fade', factor.toFixed(3));
    }

    function updateHeight() {
      const h = banner.offsetHeight;
      if (h > 0) {
        document.documentElement.style.setProperty('--banner-h', h + 'px');
      }
      updateScrollFade();
    }

    function onScroll() {
      if (!rafId) rafId = requestAnimationFrame(updateScrollFade);
    }

    updateHeight();
    window.addEventListener('resize', updateHeight, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    if (document.body) {
      document.body.addEventListener('scroll', onScroll, { passive: true });
    }
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(updateHeight).observe(banner);
    }
  })();

  /* ------------------------------------------------------------------------
     0. Procedural Volumetric Underwater God Rays & Caustics WebGL Shader
        - Zero FBO extensions required (100% WebGL1/WebGL2 compatible)
        - Wave-refracted organic splitting/merging light shafts + surface caustics
        - Rich vivid Ice-Cyan (#67E8F9/#A4CEFE) + Lavender (#A78BFA/#C084FC) + Cobalt Blue (#3B82F6)
     ------------------------------------------------------------------------ */
  (function initVolumetricGodRays() {
    const canvas = document.getElementById('godrays-canvas');
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { alpha: true, depth: false, stencil: false, premultipliedAlpha: false }) ||
               canvas.getContext('experimental-webgl', { alpha: true, depth: false, stencil: false, premultipliedAlpha: false });
    if (!gl) return;

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const VS = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const FS = `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform vec2 uRes;
      uniform float uLight;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += amp * noise(p);
          p = rot * p * 2.04 + vec2(1.7, 9.2);
          amp *= 0.5;
        }
        return v;
      }

      // Multi-harmonic undulating water surface height y in [0.895, 0.935]
      float surfaceHeight(float x, float t) {
        float w1 = sin(x * 5.2 + t * 0.55) * 0.011;
        float w2 = sin(x * 11.4 - t * 0.82 + 1.3) * 0.0055;
        float w3 = sin(x * 23.0 + t * 1.25 + 2.7) * 0.0022;
        float n  = (noise(vec2(x * 6.5 + t * 0.25, t * 0.18)) - 0.5) * 0.006;
        return 0.916 + w1 + w2 + w3 + n;
      }

      // Organic volumetric light shaft intensity refracted from the undulating water surface
      float rayField(vec2 uv, float depth, float t, float angle, float freq, float speed) {
        float xProj = (uv.x - 0.42) / (1.0 + depth * 0.58) + 0.42;
        float skewed = xProj - depth * angle;

        // Couple ray brightness directly to the live wave height at the ray's surface entry point!
        float entryH = surfaceHeight(skewed, t);
        float crestFocus = smoothstep(0.902, 0.930, entryH);

        float warp = fbm(vec2(skewed * 2.8 + t * speed * 0.4, depth * 1.4 - t * 0.08));
        float n1 = sin(skewed * freq + warp * 4.2 + t * speed) * 0.5 + 0.5;
        float n2 = noise(vec2(skewed * freq * 0.65 - t * speed * 0.55, depth * 0.45 + warp * 1.3));
        float n3 = noise(vec2(skewed * freq * 1.65 + t * speed * 0.35, depth * 0.35 - t * 0.06));

        float beam = pow(n1 * 0.55 + n2 * 0.45, 2.15) * (0.45 + 0.85 * pow(n3, 1.35));
        return beam * (0.58 + 0.72 * crestFocus);
      }

      void main() {
        vec2 uv = vUv;
        float t = uTime;

        // Live refracted water surface line & local slope
        float surfY  = surfaceHeight(uv.x, t);
        float surfY2 = surfaceHeight(uv.x + 0.004, t);
        float slope  = (surfY2 - surfY) / 0.004;

        // Depth below the undulating water surface (> 0 underwater, < 0 above surface)
        float signedDist = surfY - uv.y;
        float depth = max(0.0, signedDist);
        float underwaterMask = smoothstep(-0.012, 0.014, signedDist);

        // 1. Refracted Water Surface Meniscus: shimmering optical glint + secondary subsurface ripple
        float meniscusDist = abs(signedDist);
        float glintMod = 0.55 + 0.45 * sin(uv.x * 18.0 + t * 0.9 + slope * 14.0);
        float surfaceLine = exp(-meniscusDist * 190.0) * (0.65 + 0.75 * abs(slope) * 16.0) * glintMod;
        float surfaceHalo = exp(-meniscusDist * 34.0) * 0.38;

        // Delicate secondary refracted wave ribbon slightly behind/above the primary surface
        float surfBack = surfaceHeight(uv.x * 1.15 + 0.22, t * 0.75 + 2.4) + 0.012;
        float backLine = exp(-abs(surfBack - uv.y) * 150.0) * 0.32;

        // 2. 3 overlapping volumetric ray layers originating directly from the wave surface
        float rPrimary = rayField(uv, depth, t, 0.24, 15.0, 0.28);
        float rFine    = rayField(uv, depth, t + 11.3, 0.20, 27.0, 0.36);
        float rBroad   = rayField(uv, depth, t + 24.7, 0.28, 7.5,  0.18);

        float attenFine  = exp(-depth * 2.35);
        float attenBroad = exp(-depth * 1.45);
        float shafts = ((rPrimary * 0.74 + rFine * 0.50) * attenFine + rBroad * 0.54 * attenBroad) * underwaterMask;

        // 3. Shimmering caustic lace right underneath the refracted surface
        float causticWarp = fbm(vec2(uv.x * 7.0 + t * 0.22, depth * 6.0 - t * 0.30));
        float caustics = pow(1.0 - abs(sin((uv.x * 22.0 + causticWarp * 5.0) - t * 0.55)), 4.0);
        caustics *= exp(-depth * 8.0) * underwaterMask * 0.46;

        // 4. Deep volumetric underwater ambient scattering
        float ambient = fbm(vec2(uv.x * 2.6 + t * 0.06, depth * 2.2 - t * 0.05)) * exp(-depth * 1.65) * underwaterMask;

        // Rich vivid palette: Dark (bioluminescent ocean) vs Light (sunlit shallow pool caustics)
        vec3 colCyan     = mix(vec3(0.38, 0.86, 1.00), vec3(0.04, 0.68, 0.90), uLight);
        vec3 colIceBlue  = mix(vec3(0.70, 0.86, 1.00), vec3(0.14, 0.58, 0.92), uLight);
        vec3 colLavender = mix(vec3(0.72, 0.48, 1.00), vec3(0.38, 0.36, 0.88), uLight);
        vec3 colDeepBlue = mix(vec3(0.16, 0.44, 0.98), vec3(0.14, 0.46, 0.88), uLight);

        float colorWave = fbm(vec2(uv.x * 2.1 - t * 0.05, depth * 1.5 + t * 0.04));
        vec3 shaftColor = mix(colCyan, colLavender, smoothstep(0.28, 0.72, colorWave) * mix(1.0, 0.62, uLight));
        shaftColor = mix(shaftColor, colDeepBlue, smoothstep(0.32, 0.92, depth) * 0.58);

        vec3 surfaceColor = mix(colIceBlue, colLavender, smoothstep(0.35, 0.75, colorWave) * mix(0.60, 0.35, uLight));
        vec3 ambientColor = mix(colDeepBlue, colCyan, smoothstep(0.22, 0.78, uv.x + 0.15 * sin(t * 0.12)));

        // Dark mode: additive light intensity; Light mode: airy sunlit pool-water tint density
        float darkEnergy =
          shafts * 1.48 +
          caustics +
          ambient * 0.60 +
          surfaceLine * 1.15 + surfaceHalo * 0.75 + backLine * 0.65;

        vec3 colorDark =
          shaftColor * (shafts * 1.48) +
          colIceBlue * caustics +
          mix(colDeepBlue, colLavender, smoothstep(0.22, 0.78, uv.x + 0.15 * sin(t * 0.12))) * (ambient * 0.60) +
          surfaceColor * (surfaceLine * 1.15 + surfaceHalo * 0.75 + backLine * 0.65);

        // Light mode: keep pigments saturated & crystal-clear while modulating alpha cleanly
        float lightWeight =
          shafts * 0.82 +
          caustics * 0.78 +
          ambient * 0.30 +
          surfaceLine * 0.88 + surfaceHalo * 0.42 + backLine * 0.42;

        vec3 colorLight =
          (shaftColor * (shafts * 0.82) +
           colCyan * (caustics * 0.78) +
           ambientColor * (ambient * 0.30) +
           surfaceColor * (surfaceLine * 0.88 + surfaceHalo * 0.42 + backLine * 0.42)) / max(lightWeight, 0.001);

        // Horizontal edge softening for volumetric shafts (keep surface wave spanning full width)
        float sideFade = smoothstep(0.0, 0.14, uv.x) * smoothstep(1.0, 0.86, uv.x);
        float edgeMask = mix(0.55 + 0.45 * sideFade, 1.0, clamp(surfaceLine + surfaceHalo, 0.0, 1.0));

        colorDark *= edgeMask;
        vec3 mappedDark = colorDark / (1.0 + colorDark * 0.42);
        float lumDark = max(mappedDark.r, max(mappedDark.g, mappedDark.b));
        float alphaDark = clamp(pow(lumDark, 0.80), 0.0, 0.96);

        // Soft watercolor/pool-caustic alpha curve in light mode (crisp surface + airy rays)
        float alphaLight = clamp(pow(lightWeight * edgeMask, 0.88) * 0.54, 0.0, 0.56);

        vec3 finalRgb = mix(mappedDark, colorLight, uLight);
        float finalAlpha = mix(alphaDark, alphaLight, uLight);

        gl_FragColor = vec4(finalRgb, finalAlpha);
      }
    `;

    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
      return s;
    }

    const vs = compile(gl.VERTEX_SHADER, VS);
    const fs = compile(gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const uTime  = gl.getUniformLocation(prog, 'uTime');
    const uRes   = gl.getUniformLocation(prog, 'uRes');
    const uLight = gl.getUniformLocation(prog, 'uLight');

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 1.25) * 0.75;
      canvas.width  = Math.max(320, Math.round(rect.width * scale));
      canvas.height = Math.max(240, Math.round(rect.height * scale));
    }
    resize();
    window.addEventListener('resize', resize);

    let start = performance.now();
    function render(now) {
      if (!document.hidden) {
        const t = (now - start) * 0.001;
        const isLight = document.documentElement.getAttribute('theme') === 'light' ? 1.0 : 0.0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(prog);
        gl.uniform1f(uTime, t);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uLight, isLight);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (!reducedMotion) {
        window.requestAnimationFrame(render);
      }
    }

    if (reducedMotion) {
      render(start + 4000);
    } else {
      window.requestAnimationFrame(render);
    }
  })();

  /* ------------------------------------------------------------------------
     1. Reliable Back-to-Top Button (fixes Vivia scroll container & click)
     ------------------------------------------------------------------------ */
  const backBtn = document.getElementById('back-to-top-btn');
  function getScrollTop() {
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  }
  if (backBtn) {
    backBtn.removeAttribute('onclick');
    backBtn.addEventListener('click', function (e) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
      document.body.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /* ------------------------------------------------------------------------
     2. Mobile / Tablet Dropdown Close on Outside Click & Escape
     ------------------------------------------------------------------------ */
  const navBtn = document.getElementById('nav-menu-btn');
  const navDropdown = document.getElementById('nav-dropdown');
  if (navBtn && navDropdown) {
    function syncNavBtnState() {
      const isOpen = !navDropdown.classList.contains('hidden');
      navBtn.classList.toggle('is-open', isOpen);
      navBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
    syncNavBtnState();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncNavBtnState).observe(navDropdown, {
        attributes: true,
        attributeFilter: ['class']
      });
    }
    document.addEventListener('click', function (e) {
      if (!navDropdown.classList.contains('hidden')) {
        if (!navDropdown.contains(e.target) && !navBtn.contains(e.target)) {
          navDropdown.classList.add('hidden');
        }
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        navDropdown.classList.add('hidden');
      }
    });
  }

  /* ------------------------------------------------------------------------
     3. Ensure External Links in Profile / Footer Open Safely in New Tab
     ------------------------------------------------------------------------ */
  document.querySelectorAll('.info-card .link-btn, #footer a').forEach(function (a) {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  /* ------------------------------------------------------------------------
     4. Detect Full Article / Page View for Reading Enhancements
     ------------------------------------------------------------------------ */
  const fullArticle = document.querySelector('.article-inner:not(:has(.right-panel))');
  function bindScroll(fn) {
    window.addEventListener('scroll', fn, { passive: true });
    document.body.addEventListener('scroll', fn, { passive: true });
  }
  if (!fullArticle) {
    bindScroll(function () {
      if (backBtn) backBtn.classList.toggle('hide', getScrollTop() <= 320);
    });
    return;
  }

  const entry = fullArticle.querySelector('.article-entry');
  const isRegularPost = Boolean(
    document.querySelector('#nav:not(.is_home)') &&
    document.querySelector('#content-body > .article-type-post')
  );

  /* 4a. Reading Progress Bar + Back-to-Top Sync */
  const progress = document.createElement('div');
  progress.id = 'dt-reading-progress';
  document.body.appendChild(progress);

  function onScroll() {
    const top = getScrollTop();
    if (backBtn) backBtn.classList.toggle('hide', top <= 320);
    const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const max = scrollHeight - window.innerHeight;
    if (max > 0) {
      progress.style.width = Math.min(100, Math.max(0, (top / max) * 100)) + '%';
    }
  }
  bindScroll(onScroll);
  onScroll();

  /* 4b. Append Estimated Reading Time to Byline Meta Bar */
  const metaBar = fullArticle.querySelector('.meta-info-bar');
  if (metaBar && entry) {
    const text = (entry.innerText || '').trim();
    const cn = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[a-zA-Z0-9_]+/g) || []).length;
    const mins = Math.max(1, Math.round((cn + en) / 300));
    const readEl = document.createElement('div');
    readEl.className = 'need-seperator meta-info';
    readEl.textContent = '预计阅读 ' + mins + ' 分钟';
    metaBar.appendChild(readEl);
  }

  /* 4c. GitBook / Wiki Folder-Tree Sidebar & Breadcrumb in Reading Zone */
  function normalizePath(p) {
    try {
      return decodeURIComponent(String(p || ''))
        .replace(/index\.html$/i, '')
        .replace(/\/+$/, '') || '/';
    } catch (_) {
      return String(p || '').replace(/\/+$/, '') || '/';
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Inverted-theme-color line-art folder SVG (supports closed & open flap states)
  function folderIconSvg() {
    return (
      '<svg class="wiki-folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path class="folder-closed-body" d="M3 6.5A2 2 0 0 1 5 4.5h4.2l2.1 2.3H19a2 2 0 0 1 2 2v8.7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5Z"/>' +
        '<g class="folder-open-flap">' +
          '<path d="M3 17.5V6.5A2 2 0 0 1 5 4.5h4.2l2.1 2.3H19a2 2 0 0 1 2 2v1.7"/>' +
          '<path d="M3 17.5a2 2 0 0 0 2 2h13.4a2 2 0 0 0 1.9-1.4l1.6-5.6a1.3 1.3 0 0 0-1.25-1.65H6.3a2 2 0 0 0-1.9 1.4L3 17.5Z"/>' +
        '</g>' +
      '</svg>'
    );
  }

  function chevronSvg() {
    return (
      '<svg class="wiki-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="9 6 15 12 9 18"></polyline>' +
      '</svg>'
    );
  }

  function countFolderPosts(folder) {
    let total = (folder.posts || []).length;
    (folder.children || []).forEach(function (child) {
      total += countFolderPosts(child);
    });
    return total;
  }

  if (isRegularPost && Array.isArray(window.__VIVIA_WIKI_TREE__)) {
    const sidebar = document.getElementById('sidebar');
    const currentPath = normalizePath(window.location.pathname);
    const totalWikiPosts = window.__VIVIA_WIKI_TREE__.reduce(function (sum, f) {
      return sum + countFolderPosts(f);
    }, 0);
    const openAllByDefault = totalWikiPosts <= 25;
    let matchedTrail = null;

    function buildFolderHtml(folder, trail) {
      const nextTrail = trail.concat([{ name: folder.name, url: folder.url }]);
      let containsCurrent = false;

      const childFoldersHtml = (folder.children || []).map(function (child) {
        const res = buildFolderHtml(child, nextTrail);
        if (res.hasCurrent) containsCurrent = true;
        return res.html;
      }).join('');

      const postsHtml = (folder.posts || []).map(function (post) {
        const isCurrent = normalizePath(post.url) === currentPath || normalizePath(post.path) === currentPath;
        if (isCurrent) {
          containsCurrent = true;
          matchedTrail = nextTrail;
        }
        return (
          '<li class="wiki-post-item">' +
            '<a class="wiki-post-link' + (isCurrent ? ' is-current' : '') + '" href="' + escapeHtml(post.url) + '" title="' + escapeHtml(post.title) + '">' +
              escapeHtml(post.title) +
            '</a>' +
          '</li>'
        );
      }).join('');

      const totalCount = countFolderPosts(folder);
      const isOpen = containsCurrent || openAllByDefault;

      const html =
        '<li class="wiki-folder-node' + (isOpen ? ' is-open' : '') + '">' +
          '<button type="button" class="wiki-folder-row" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
            chevronSvg() +
            folderIconSvg() +
            '<span class="wiki-folder-name">' + escapeHtml(folder.name) + '</span>' +
            '<span class="wiki-folder-count">' + totalCount + '</span>' +
          '</button>' +
          '<div class="wiki-folder-children">' +
            (childFoldersHtml ? '<ul class="wiki-folder-list">' + childFoldersHtml + '</ul>' : '') +
            (postsHtml ? '<ul class="wiki-post-sublist">' + postsHtml + '</ul>' : '') +
          '</div>' +
        '</li>';

      return { html: html, hasCurrent: containsCurrent };
    }

    if (sidebar) {
      const treeHtml = window.__VIVIA_WIKI_TREE__.map(function (folder) {
        return buildFolderHtml(folder, []).html;
      }).join('');

      const wikiWrap = document.createElement('div');
      wikiWrap.className = 'widget-wrap wiki-sidebar-wrap';
      wikiWrap.innerHTML =
        '<div class="widget wiki-sidebar-card">' +
          '<div class="wiki-sidebar-header">' +
            '<h3 class="widget-title">知识目录</h3>' +
            '<button type="button" class="wiki-toggle-all-btn" data-action="' + (openAllByDefault ? 'collapse' : 'expand') + '">' +
              (openAllByDefault ? '全部折叠' : '全部展开') +
            '</button>' +
          '</div>' +
          '<div class="wiki-tree-scroll">' +
            '<ul class="wiki-folder-list">' + treeHtml + '</ul>' +
          '</div>' +
        '</div>';

      sidebar.insertBefore(wikiWrap, sidebar.firstChild);

      // Folder expand/collapse click bindings
      wikiWrap.querySelectorAll('.wiki-folder-row').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const node = btn.closest('.wiki-folder-node');
          if (!node) return;
          const open = node.classList.toggle('is-open');
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
      });

      // Expand / Collapse All toggle
      const toggleAllBtn = wikiWrap.querySelector('.wiki-toggle-all-btn');
      if (toggleAllBtn) {
        toggleAllBtn.addEventListener('click', function () {
          const nodes = wikiWrap.querySelectorAll('.wiki-folder-node');
          const collapsing = toggleAllBtn.getAttribute('data-action') === 'collapse';
          nodes.forEach(function (n) {
            n.classList.toggle('is-open', !collapsing);
            const row = n.querySelector(':scope > .wiki-folder-row');
            if (row) row.setAttribute('aria-expanded', !collapsing ? 'true' : 'false');
          });
          toggleAllBtn.setAttribute('data-action', collapsing ? 'expand' : 'collapse');
          toggleAllBtn.textContent = collapsing ? '全部展开' : '全部折叠';
        });
      }

      // Scroll current article into view inside sidebar tree
      const activeLink = wikiWrap.querySelector('.wiki-post-link.is-current');
      if (activeLink) {
        activeLink.scrollIntoView({ block: 'nearest' });
      }
    }

    // Inject GitBook / Wiki Category Breadcrumb at top of Article Header
    const articleHeader = fullArticle.querySelector('.article-header');
    if (articleHeader && matchedTrail && matchedTrail.length) {
      const bc = document.createElement('nav');
      bc.className = 'wiki-breadcrumb';
      bc.setAttribute('aria-label', '分类路径');
      bc.innerHTML = matchedTrail.map(function (seg) {
        if (seg.url) {
          return '<a href="' + escapeHtml(seg.url) + '">' + folderIconSvg() + '<span>' + escapeHtml(seg.name) + '</span></a>';
        }
        return '<span>' + folderIconSvg() + ' ' + escapeHtml(seg.name) + '</span>';
      }).join('<span class="wiki-bc-sep">/</span>');
      articleHeader.insertBefore(bc, articleHeader.firstChild);
    }
  }

  if (!entry) return;

  /* 4d. Distill Code Block Header + Language Label + One-Click Copy Button */
  entry.querySelectorAll('figure.highlight').forEach(function (fig) {
    if (fig.querySelector('.dt-code-header')) return;
    const langClass = Array.from(fig.classList).find(function (c) { return c !== 'highlight'; });
    const lang = (langClass || 'code').replace('c++', 'C++').toUpperCase();
    const table = fig.querySelector('table');
    const codePre = fig.querySelector('.code pre') || fig.querySelector('pre');
    if (!codePre) return;

    const header = document.createElement('div');
    header.className = 'dt-code-header';
    header.innerHTML =
      '<span class="dt-code-lang">' + lang + '</span>' +
      '<button type="button" class="dt-copy-btn">复制代码</button>';

    if (table) {
      const wrap = document.createElement('div');
      wrap.className = 'dt-code-scroll';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    }
    fig.insertBefore(header, fig.firstChild);

    const copyBtn = header.querySelector('.dt-copy-btn');
    copyBtn.addEventListener('click', function () {
      const raw = codePre.innerText;
      navigator.clipboard.writeText(raw).then(function () {
        copyBtn.textContent = '已复制 ✓';
        copyBtn.classList.add('copied');
        setTimeout(function () {
          copyBtn.textContent = '复制代码';
          copyBtn.classList.remove('copied');
        }, 1600);
      });
    });
  });

  /* 4e. Sidebar TOC on Standalone Pages (e.g. /about if it ever has headings) */
  const stickySidebar = isRegularPost ? null : document.querySelector('#sidebar .sticky');
  const headings = Array.from(entry.querySelectorAll('h1, h2, h3')).filter(function (h) {
    return !h.closest('details');
  });

  if (stickySidebar && headings.length >= 2) {
    headings.forEach(function (h, idx) {
      if (!h.id) h.id = 'section-' + (idx + 1);
    });

    const tocWrap = document.createElement('div');
    tocWrap.className = 'widget-wrap dt-toc-widget';
    const itemsHtml = headings.map(function (h) {
      const depth = h.tagName === 'H3' ? 'depth-3' : 'depth-2';
      const label = (h.textContent || '').trim().replace(/</g, '&lt;');
      return '<li class="dt-toc-item ' + depth + '"><a href="#' + encodeURIComponent(h.id) + '">' + label + '</a></li>';
    }).join('');

    tocWrap.innerHTML =
      '<div class="widget">' +
        '<h3 class="widget-title">本文目录</h3>' +
        '<ul class="dt-toc-list">' + itemsHtml + '</ul>' +
      '</div>';

    stickySidebar.insertBefore(tocWrap, stickySidebar.firstChild);

    const tocLinks = Array.from(tocWrap.querySelectorAll('.dt-toc-item a'));
    function updateActiveToc() {
      const y = getScrollTop() + 120;
      let activeIdx = 0;
      for (let i = 0; i < headings.length; i++) {
        const rectTop = headings[i].getBoundingClientRect().top + getScrollTop();
        if (rectTop <= y) activeIdx = i;
        else break;
      }
      tocLinks.forEach(function (a, idx) {
        a.classList.toggle('active', idx === activeIdx);
      });
    }
    bindScroll(updateActiveToc);
    updateActiveToc();
  }
})();
